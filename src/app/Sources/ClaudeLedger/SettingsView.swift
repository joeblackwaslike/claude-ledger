import AppKit
import Combine
import ServiceManagement
import SwiftUI

/// The main-app login item, injectable so tests never touch `SMAppService`.
struct LoginProvider {
    var status: () -> SMAppService.Status
    var register: () throws -> Void
    var unregister: () throws -> Void

    static let live = LoginProvider(
        status: { SMAppService.mainApp.status },
        register: { try SMAppService.mainApp.register() },
        unregister: { try SMAppService.mainApp.unregister() }
    )
}

/// The settings-change journal as rows the Settings window can list and undo, newest first.
@MainActor
final class UndoModel: ObservableObject {
    struct Row: Identifiable, Equatable {
        let id: UUID
        let title: String
        let file: String
        let time: Date
        let needsLook: Bool
        let canUndo: Bool
    }

    @Published private(set) var rows: [Row] = []
    @Published private(set) var notice: String?
    @Published private(set) var errors: [UUID: String] = [:]

    private let journal: ChangeJournal
    private let writer: SettingsWriter
    private let didChange: () -> Void
    private var subscription: AnyCancellable?

    init(journal: ChangeJournal, writer: SettingsWriter, didChange: @escaping () -> Void = {}) {
        self.journal = journal
        self.writer = writer
        self.didChange = didChange
        reload()
        subscription = journal.changes.sink { [weak self] in
            MainActor.assumeIsolated { self?.reload() }
        }
    }

    static func live() -> UndoModel {
        UndoModel(journal: ChangeStore.journal, writer: ChangeStore.writer, didChange: { DashboardWindowController.shared.notifyTipsChanged() })
    }

    func reload() {
        if journal.loadFailure != nil {
            notice = "Undo history can't be read. Changes still have backups in \(writer.backupFolderName)."
        } else if journal.recoveredFromCorruption {
            notice = "Undo history was damaged and has been reset; earlier changes still have backups."
        } else {
            notice = nil
        }
        rows = journal.entries.reversed().map {
            Row(
                id: $0.id, title: Self.title(of: $0.change), file: $0.file, time: $0.time,
                needsLook: $0.state == .needsLook, canUndo: $0.state == .done && $0.inverse != nil
            )
        }
    }

    func undo(_ id: UUID) {
        do {
            let result = try writer.undo(id: id)
            errors[id] = result.journalStale ? SettingsWriterError.staleJournalMessage : nil
            didChange()
        } catch {
            errors[id] = (error as? SettingsWriterError)?.userMessage ?? "Couldn't undo that change."
            logger.error("settings undo failed")
        }
        reload()
    }

    func clear(_ id: UUID) {
        do {
            try journal.clearNeedsLook(id: id)
            errors[id] = nil
        } catch {
            errors[id] = "Couldn't clear that entry."
            logger.error("settings journal clear failed")
        }
        reload()
    }

    static func title(of change: SettingsChange) -> String {
        switch change {
        case .set(let path, let value): "Set \(path.joined(separator: ".")) to \(value.compact)"
        case .append(let path, let value): "Added \(JSONValue.quote(value)) to \(path.joined(separator: "."))"
        case .removeHook(let event, _): "Removed a \(event) hook"
        case .restoreHook(let event, _, _): "Restored a \(event) hook"
        case .unset(let path), .unsetPruning(let path, _): "Cleared \(path.joined(separator: "."))"
        case .removeEntry(let path, let value): "Removed \(JSONValue.quote(value)) from \(path.joined(separator: "."))"
        }
    }
}

struct UndoSection: View {
    @ObservedObject var undo: UndoModel

    var body: some View {
        Section("Undo settings changes") {
            if let notice = undo.notice {
                Text(notice).font(.caption).foregroundStyle(Theme.warn)
            }
            if undo.rows.isEmpty {
                if undo.notice == nil { Text("Nothing applied yet.").foregroundStyle(.secondary) }
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(undo.rows) { row in
                            VStack(alignment: .leading, spacing: 2) {
                                HStack {
                                    Text(row.title)
                                    Spacer()
                                    Button("Undo") { undo.undo(row.id) }.disabled(!row.canUndo)
                                }
                                Text("\(row.file) \u{00B7} \(row.time.formatted(date: .abbreviated, time: .shortened))")
                                    .font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                                if row.needsLook {
                                    HStack {
                                        Text("Needs a look: the file didn't match what was expected after a crash or outside edit.")
                                            .font(.caption).foregroundStyle(Theme.warn)
                                        Spacer()
                                        Button("Clear") { undo.clear(row.id) }
                                    }
                                }
                                if let error = undo.errors[row.id] {
                                    Text(error).font(.caption).foregroundStyle(Theme.warn)
                                }
                            }
                        }
                    }
                }
                .frame(maxHeight: 220)
            }
        }
    }
}

@MainActor
final class SettingsModel: ObservableObject {
    @Published private(set) var startAtLogin: Bool
    @Published private(set) var loginError: String?

    @Published private(set) var notifications: Authorization?

    let undo: UndoModel?
    private let login: LoginProvider
    private let poster: NotificationPosting

    init(login: LoginProvider = .live, poster: NotificationPosting = SystemNotificationPoster(), undo: UndoModel? = nil) {
        self.login = login
        self.poster = poster
        self.undo = undo
        startAtLogin = login.status() == .enabled
    }

    /// Registers or unregisters the main app login item; called only from the user's toggle.
    func setStartAtLogin(_ enabled: Bool) {
        do {
            if enabled { try login.register() } else { try login.unregister() }
            loginError = nil
        } catch {
            loginError = error.localizedDescription
            logger.error("login item change failed: \(String(describing: error), privacy: .public)")
        }
        startAtLogin = login.status() == .enabled
    }

    func refreshNotifications() async {
        notifications = await poster.authorization()
    }

    func reload() {
        startAtLogin = login.status() == .enabled
        undo?.reload()
    }
}

struct SettingsView: View {
    @ObservedObject var model: Model
    @ObservedObject private var popover: PopoverModel
    @ObservedObject private var settings: SettingsModel
    @AppStorage("showHistograms") private var showHistograms = true

    init(model: Model, settings: SettingsModel) {
        self.model = model
        _settings = ObservedObject(wrappedValue: settings)
        _popover = ObservedObject(wrappedValue: model.popover)
    }

    private var dataFolder: URL {
        URL(fileURLWithPath: ServiceClient.defaultSocketPath).deletingLastPathComponent()
    }

    private var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"
    }

    var body: some View {
        Form {
            Section("General") {
                Toggle("Start at login", isOn: Binding(
                    get: { settings.startAtLogin },
                    set: { settings.setStartAtLogin($0) }
                ))
                if let error = settings.loginError {
                    Text(error).foregroundStyle(Theme.warn)
                }
                Text(serviceLine)
                ServiceActionsView(model: model)
                Toggle("Show histograms", isOn: $showHistograms)
            }
            Section("Alerts") {
                HStack {
                    Text(Format.alertsText(popover.payload, now: Date()))
                    Spacer()
                    if popover.payload?.pausedUntil != nil {
                        Button("Resume") { Task { await model.pause(.resume) } }
                    }
                }
                HStack {
                    if let state = settings.notifications {
                        Text("Notifications: \(state.settingsText)")
                    }
                    Spacer()
                    if settings.notifications == .denied {
                        Button("Open Notification Settings") { NSWorkspace.shared.open(NotificationSettings.url) }
                    }
                }
            }
            if let undo = settings.undo { UndoSection(undo: undo) }
            Section("About") {
                LabeledContent("Version", value: version)
                LabeledContent("Data folder") {
                    HStack {
                        Text(dataFolder.path).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                        Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([dataFolder]) }
                    }
                }
                Button("Privacy policy") { Privacy.open() }
            }
        }
        .formStyle(.grouped)
        .frame(width: 460)
        .onAppear { settings.reload() }
        .task { await settings.refreshNotifications() }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { _ in
            Task { await settings.refreshNotifications() }
        }
    }

    private var serviceLine: String {
        switch model.serviceState {
        case .running: "Service running"
        case .requiresApproval: "Service needs approval in Login Items"
        case .notRegistered: "Service not registered"
        case .unreachable: "Service not responding"
        }
    }
}

/// Owns the single Settings window so it is created on first use and never at launch.
@MainActor
final class SettingsWindowController {
    static let shared = SettingsWindowController()

    private(set) var window: NSWindow?
    private(set) lazy var settings = SettingsModel(undo: makeUndo())
    private let makeUndo: @MainActor () -> UndoModel?

    init(makeUndo: @escaping @MainActor () -> UndoModel? = { UndoModel.live() }) {
        self.makeUndo = makeUndo
    }

    /// Shows the Settings window, creating it on first call and reusing it afterwards, with the login status re-read each time.
    func show(model: Model) {
        let window = window ?? Self.makeWindow(model: model, settings: settings)
        self.window = window
        settings.reload()
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    /// Builds the Settings window around a hosted `SettingsView`; internal so tests can check its size.
    static func makeWindow(model: Model, settings: SettingsModel) -> NSWindow {
        let hosting = NSHostingController(rootView: SettingsView(model: model, settings: settings))
        let window = NSWindow(contentViewController: hosting)
        window.title = "Claude Ledger Settings"
        window.styleMask = [.titled, .closable]
        window.setContentSize(hosting.view.fittingSize)
        window.isReleasedWhenClosed = false
        window.center()
        return window
    }
}

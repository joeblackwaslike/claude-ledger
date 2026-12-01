import AppKit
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

@MainActor
final class SettingsModel: ObservableObject {
    @Published private(set) var startAtLogin: Bool
    @Published private(set) var loginError: String?

    private let login: LoginProvider

    init(login: LoginProvider = .live) {
        self.login = login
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

    func reload() {
        startAtLogin = login.status() == .enabled
    }
}

struct SettingsView: View {
    @ObservedObject var model: Model
    @ObservedObject private var popover: PopoverModel
    @StateObject private var settings = SettingsModel()
    @AppStorage("showHistograms") private var showHistograms = true

    init(model: Model) {
        self.model = model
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
                    Text(Format.pauseText(popover.payload?.pausedUntil, now: Date()))
                    Spacer()
                    if popover.payload?.pausedUntil != nil {
                        Button("Resume") { Task { await model.pause(.resume) } }
                    }
                }
            }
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

    /// Shows the Settings window, creating it on first call and reusing it afterwards.
    func show(model: Model) {
        let window = window ?? makeWindow(model: model)
        self.window = window
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    private func makeWindow(model: Model) -> NSWindow {
        let window = NSWindow(contentViewController: NSHostingController(rootView: SettingsView(model: model)))
        window.title = "Claude Ledger Settings"
        window.styleMask = [.titled, .closable]
        window.isReleasedWhenClosed = false
        window.center()
        return window
    }
}

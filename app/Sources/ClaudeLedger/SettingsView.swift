import AppKit
import ServiceManagement
import SwiftUI

extension Format {
    /// The Alerts pause line: `Alerts on`, `Paused until 3:15 PM` (with the weekday once past today) or `Paused until turned back on`.
    static func pauseText(_ pausedUntil: String?, now: Date, timeZone: TimeZone = .current) -> String {
        guard let pausedUntil else { return "Alerts on" }
        if pausedUntil == "forever" { return "Paused until turned back on" }
        guard let until = parseISO(pausedUntil) else { return "Alerts on" }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = calendar.isDate(until, inSameDayAs: now) ? "h:mm a" : "EEE h:mm a"
        return "Paused until \(formatter.string(from: until))"
    }
}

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
    static let windowID = "settings"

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

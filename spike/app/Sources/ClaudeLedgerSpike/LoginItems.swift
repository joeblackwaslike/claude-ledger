import ServiceManagement

enum LoginItems {
    static let agentPlist = "com.joeblackwaslike.ClaudeLedger.service.plist"

    static func text(_ s: SMAppService.Status) -> String {
        switch s {
        case .notRegistered: "notRegistered"
        case .enabled: "enabled"
        case .requiresApproval: "requiresApproval"
        case .notFound: "notFound"
        @unknown default: "unknown"
        }
    }

    static func register() -> [String] {
        let agent = SMAppService.agent(plistName: agentPlist)
        return [("agent", agent), ("mainApp", SMAppService.mainApp)].map { name, svc in
            do { try svc.register(); return "\(name): \(text(svc.status))" }
            catch { return "\(name): \(text(svc.status)) (error: \(error.localizedDescription))" }
        }
    }

    static func unregister() {
        try? SMAppService.agent(plistName: agentPlist).unregister()
        try? SMAppService.mainApp.unregister()
    }

    static var needsApproval: Bool {
        SMAppService.agent(plistName: agentPlist).status == .requiresApproval
            || SMAppService.mainApp.status == .requiresApproval
    }

    static func openSettings() { SMAppService.openSystemSettingsLoginItems() }
}

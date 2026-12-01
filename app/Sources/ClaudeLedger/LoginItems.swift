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

    static var agentStatus: SMAppService.Status {
        SMAppService.agent(plistName: agentPlist).status
    }

    static func serviceState(reachable: Bool) -> ServiceState {
        let status = agentStatus
        return ServiceState.resolve(
            reachable: reachable,
            requiresApproval: status == .requiresApproval,
            enabled: status == .enabled
        )
    }

    static func openSettings() { SMAppService.openSystemSettingsLoginItems() }
}

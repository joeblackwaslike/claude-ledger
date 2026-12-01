import ServiceManagement

enum LoginItems {
    static let releaseBundleID = "com.joeblackwaslike.ClaudeLedger"

    static var bundleID: String { Bundle.main.bundleIdentifier ?? releaseBundleID }

    static var agentPlist: String { servicePlistName(bundleID: bundleID) }

    /// The LaunchAgent plist file name that ships in a bundle with the given identifier.
    static func servicePlistName(bundleID: String) -> String { "\(bundleID).service.plist" }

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

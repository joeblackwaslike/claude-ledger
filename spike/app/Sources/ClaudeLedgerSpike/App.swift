import SwiftUI

@MainActor
final class Model: ObservableObject {
    @Published var title = "…"
    @Published var registerStatus: [String] = []
    let client = ServiceClient()
    let signIn = SignIn()

    func refresh() async {
        do {
            let data = try await client.get("/quota")
            title = Self.title(from: data)
        } catch {
            title = "—"
        }
        log.notice("title=\(self.title, privacy: .public)")
    }

    nonisolated static func title(from data: Data) -> String {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let state = obj["state"] as? String else { return "—" }
        switch state {
        case "ok":
            if let w = obj["weekly"] as? [String: Any], let p = w["usedPct"] as? Double { return "wk \(Int(p.rounded()))%" }
            if let f = obj["fiveHour"] as? [String: Any], let p = f["usedPct"] as? Double { return "5h \(Int(p.rounded()))%" }
            return "—"
        case "no-credentials", "expired": return "Sign in"
        default: return "—"
        }
    }

    func register() {
        registerStatus = LoginItems.register()
        registerStatus.forEach { log.notice("smappservice \($0, privacy: .public)") }
    }
}

@main
struct ClaudeLedgerApp: App {
    @StateObject private var model: Model
    var body: some Scene {
        MenuBarExtra {
            Button("Register service") { model.register() }
            ForEach(model.registerStatus, id: \.self) { Text($0) }
            if LoginItems.needsApproval {
                Text("Approve in Login Items")
                Button("Open Login Items settings") { LoginItems.openSettings() }
            }
            Divider()
            Button("Open dashboard") { DashboardWindow.show() }
            Button("Sign in") { model.signIn.start() }
            SignInView(signIn: model.signIn)
            Divider()
            Button("Quit") { NSApp.terminate(nil) }
        } label: {
            Text(model.title)
        }
        .menuBarExtraStyle(.menu)
    }

    init() {
        let m = Model()
        _model = StateObject(wrappedValue: m)
        Task { @MainActor in
            let args = CommandLine.arguments
            while true {
                await m.refresh()
                if Debug.enabled, args.contains("--selftest") { Self.selfTest(m, args); return }
                try? await Task.sleep(nanoseconds: 30_000_000_000)
            }
        }
    }

    @MainActor
    private static func selfTest(_ m: Model, _ args: [String]) {
        DashboardWindow.show()
        if args.contains("--register") {
            m.register()
            LoginItems.unregister()
            log.notice("selftest: unregistered")
        }
    }
}

struct SignInView: View {
    @ObservedObject var signIn: SignIn
    @State private var code = ""

    var body: some View {
        if !signIn.output.isEmpty { Text(String(signIn.output.suffix(300))) }
        if signIn.needsCode {
            TextField("Paste code", text: $code)
            Button("Submit code") { signIn.submit(code: code) }
        }
    }
}

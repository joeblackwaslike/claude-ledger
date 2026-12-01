import AppKit
import SwiftUI

struct MenuContent: View {
    @ObservedObject var model: Model

    private var translocated: Bool {
        isTranslocated(bundlePath: Bundle.main.bundlePath)
    }

    private var needsSignIn: Bool {
        guard let state = model.quota?.state else { return false }
        return state == "no-credentials" || state == "expired"
    }

    var body: some View {
        Text(Format.stateLine(model.quota, now: Date()))
        if let status = model.status {
            if let percent = status.week.percent {
                Text("Week: \(Format.meter(percentUsed: percent, resetsAt: status.week.resetsAt))")
            }
            if let five = status.fiveHour {
                Text("5-hour: \(Format.meter(percentUsed: five.percent, resetsAt: five.resetsAt))")
            }
            Text("Today: \(Format.today(status.today))")
            if let projected = status.projection.percentAtReset6h {
                Text("At this pace: \(Int(projected.rounded()))% at reset")
            }
        }
        Divider()
        if needsSignIn {
            Button("Sign in") { model.signIn.start() }
        }
        SignInView(signIn: model.signIn)
        serviceSection
        Button("Privacy policy") { Self.openPrivacy() }
        Button("Quit") { NSApp.terminate(nil) }
    }

    @ViewBuilder
    private var serviceSection: some View {
        if translocated {
            Button("Move to Applications…") {
                NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
            }
            Text("Drag Claude Ledger to Applications, then open it from there.")
        } else {
            switch model.serviceState {
            case .running:
                EmptyView()
            case .requiresApproval:
                Button("Approve in Login Items") { LoginItems.openSettings() }
            case .notRegistered, .unreachable:
                Button("Register service") { model.register() }
            }
        }
    }

    private static func openPrivacy() {
        guard let url = Bundle.main.url(forResource: "PRIVACY", withExtension: "md") else {
            log.error("PRIVACY.md missing from bundle")
            return
        }
        NSWorkspace.shared.open(url)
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

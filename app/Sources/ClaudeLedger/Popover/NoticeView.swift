import AppKit
import SwiftUI

/// The phase 1 setup actions (sign in, approve the service, move the app) as a banner above the meters.
struct NoticeView: View {
    @ObservedObject var model: Model
    @ObservedObject private var signIn: SignIn

    init(model: Model) {
        self.model = model
        _signIn = ObservedObject(wrappedValue: model.signIn)
    }

    private var translocated: Bool {
        isTranslocated(bundlePath: Bundle.main.bundlePath)
    }

    private var needsSignIn: Bool {
        guard let state = model.quota?.state else { return false }
        return state == "no-credentials" || state == "expired"
    }

    var isVisible: Bool {
        needsSignIn || signIn.needsCode || !signIn.output.isEmpty || translocated || model.serviceState != .running
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            if needsSignIn {
                Text(Format.stateLine(model.quota, now: Date())).foregroundStyle(Theme.warn)
                Button("Sign in") { model.signIn.start() }
            }
            SignInView(signIn: signIn) { Task { await model.promptForCode() } }
            ServiceActionsView(model: model)
        }
        .font(Theme.sm)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The Move, Approve and Register actions for the service, shared by the popover banner and Settings.
struct ServiceActionsView: View {
    @ObservedObject var model: Model

    private var translocated: Bool {
        isTranslocated(bundlePath: Bundle.main.bundlePath)
    }

    var body: some View {
        if translocated {
            Button("Move to Applications…") {
                NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
            }
            Text("Drag Claude Ledger to Applications, then open it from there.").foregroundStyle(Theme.ink2)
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
}

struct SignInView: View {
    @ObservedObject var signIn: SignIn
    let onEnterCode: () -> Void

    var body: some View {
        if !signIn.output.isEmpty { Text(String(signIn.output.suffix(300))).foregroundStyle(Theme.ink2) }
        if signIn.needsCode {
            Button("Enter code…") { onEnterCode() }
        }
    }
}

enum Privacy {
    static func open() {
        guard let url = Bundle.main.url(forResource: "PRIVACY", withExtension: "md") else {
            logger.error("PRIVACY.md missing from bundle")
            return
        }
        NSWorkspace.shared.open(url)
    }
}

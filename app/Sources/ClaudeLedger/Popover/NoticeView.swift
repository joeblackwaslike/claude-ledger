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
        needsSignIn || signIn.inProgress || signIn.failed || translocated || model.serviceState != .running
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            if needsSignIn && !signIn.inProgress && !signIn.failed {
                Text(Format.stateLine(model.quota, now: Date())).foregroundStyle(Theme.warn)
                Button("Sign in") { model.signIn.start() }
            }
            SignInView(signIn: signIn)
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

/// Sign-in progress: a waiting line with an optional code field while the login runs, a retry if it fails.
/// Raw login output is never shown, since it can carry the authorize URL.
struct SignInView: View {
    @ObservedObject var signIn: SignIn
    @State private var code = ""

    var body: some View {
        Group { content }.onChange(of: signIn.inProgress) { _ in code = "" }
    }

    @ViewBuilder private var content: some View {
        if signIn.inProgress {
            Text("Finish signing in in your browser. This closes by itself when you're done.").foregroundStyle(Theme.ink2)
            HStack {
                SecureField("Browser showed a code? Paste it here", text: $code)
                    .onSubmit(send)
                Button("Submit", action: send).disabled(code.isEmpty)
                Button("Cancel") { signIn.cancel() }
            }
        } else if signIn.failed {
            Text("Sign-in didn't finish. Try again, or run claude auth login in Terminal.").foregroundStyle(Theme.warn)
            Button("Try again") { signIn.start() }
        }
    }

    private func send() {
        signIn.submit(code: code.trimmingCharacters(in: .whitespacesAndNewlines))
        code = ""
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

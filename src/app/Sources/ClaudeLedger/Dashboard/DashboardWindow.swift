import AppKit
import WebKit

/// Owns the single dashboard window: a `WKWebView` on `ledger://app/index.html`, created on first `show()` and reused after.
@MainActor
final class DashboardWindowController {
    static let shared = DashboardWindowController()

    private(set) var window: NSWindow?
    private let makeWindow: @MainActor () -> NSWindow

    init(makeWindow: @escaping @MainActor () -> NSWindow = {
        DashboardWindowController.makeWindow(webRoot: DashboardWindowController.bundledWebRoot, apply: ApplyController.live())
    }) {
        self.makeWindow = makeWindow
    }

    /// Shows the dashboard window, creating it on first call. Reopening a hidden window reloads its page so the data is current; the view state returns from the URL hash.
    func show() {
        let window = window ?? makeWindow()
        if self.window != nil, !window.isVisible { (window.contentView as? WKWebView)?.reload() }
        self.window = window
        NSApplication.shared.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    /// Tells the page its tips changed so it re-reads them; does nothing while the window was never opened.
    func notifyTipsChanged() {
        (window?.contentView as? WKWebView)?.evaluateJavaScript(ApplyController.refreshScript, completionHandler: nil)
    }

    static var bundledWebRoot: URL {
        (Bundle.main.resourceURL ?? URL(fileURLWithPath: ".")).appendingPathComponent("web")
    }

    /// Builds the dashboard window around a web view serving `webRoot`; shows a notice instead when `index.html` is missing. The frame is saved and restored under `autosaveName`.
    static func makeWindow(
        webRoot: URL, autosaveName: String = "Dashboard", userContent: WKUserContentController? = nil, apply: ApplyController? = nil
    ) -> NSWindow {
        let config = WKWebViewConfiguration()
        let userContent = userContent ?? WKUserContentController()
        config.userContentController = userContent
        if let apply { userContent.add(apply, name: ApplyController.handlerName) }
        config.setURLSchemeHandler(LedgerSchemeHandler(webRoot: webRoot), forURLScheme: "ledger")
        let web = DashboardWebView(frame: .zero, configuration: config)
        apply?.webView = web
        if FileManager.default.fileExists(atPath: webRoot.appendingPathComponent("index.html").path) {
            web.load(URLRequest(url: URL(string: "ledger://app/index.html")!))
        } else {
            web.loadHTMLString("<p style=\"font:13px -apple-system;padding:24px\">Dashboard files are missing from this build.</p>", baseURL: nil)
        }
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false
        )
        window.title = "Claude Ledger"
        window.contentView = web
        window.contentMinSize = NSSize(width: 760, height: 520)
        window.isReleasedWhenClosed = false
        if !window.setFrameUsingName(autosaveName) { window.center() }
        window.setFrameAutosaveName(autosaveName)
        return window
    }
}

/// A web view that refuses to leave the `ledger` scheme: links and redirects to http(s) are cancelled, except a clicked link to the Claude Code docs, which opens in the default browser.
final class DashboardWebView: WKWebView, WKNavigationDelegate, WKUIDelegate {
    /// Opens a URL outside the app; replaced in tests so no browser launches.
    var openExternal: (URL) -> Void = { _ = NSWorkspace.shared.open($0) }

    override init(frame: CGRect, configuration: WKWebViewConfiguration) {
        super.init(frame: frame, configuration: configuration)
        navigationDelegate = self
        uiDelegate = self
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    /// Whether the dashboard may load `url`: the `ledger` scheme, or `about:` for the built-in notice page.
    static func allowsNavigation(to url: URL?) -> Bool {
        guard let scheme = url?.scheme else { return false }
        return scheme == "ledger" || scheme == "about"
    }

    /// Whether `url` is an https page on exactly `code.claude.com`, the only host the dashboard hands to the browser.
    static func isClaudeCodeDocs(_ url: URL?) -> Bool {
        guard let url, url.scheme == "https", url.host == "code.claude.com", url.port == nil else { return false }
        return url.user == nil && url.password == nil
    }

    private func openIfClickedDocsLink(_ action: WKNavigationAction) {
        guard action.navigationType == .linkActivated, let url = action.request.url, Self.isClaudeCodeDocs(url) else { return }
        openExternal(url)
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if Self.allowsNavigation(to: navigationAction.request.url) { return decisionHandler(.allow) }
        openIfClickedDocsLink(navigationAction)
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        openIfClickedDocsLink(navigationAction)
        return nil
    }
}

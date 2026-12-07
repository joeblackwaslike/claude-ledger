import AppKit
import WebKit
import XCTest
@testable import ClaudeLedger

final class DashboardTests: XCTestCase {
    private let root = URL(fileURLWithPath: "/tmp/cl-web-root/web")

    private func resolve(_ text: String) -> LedgerRoute {
        LedgerRoute.resolve(URL(string: text)!, webRoot: root)
    }

    func testRoutesApiPrefixToSocket() {
        XCTAssertEqual(resolve("ledger://app/api/startup?x=1"), .socket("/startup"))
        XCTAssertEqual(resolve("ledger://app/api/startup/breakdown"), .socket("/startup/breakdown"))
    }

    func testRoutesFilesUnderWebRoot() {
        XCTAssertEqual(resolve("ledger://app/"), .file(root.appendingPathComponent("index.html")))
        XCTAssertEqual(resolve("ledger://app/app.js"), .file(root.appendingPathComponent("app.js")))
    }

    func testRejectsTraversalAndOtherHosts() {
        XCTAssertEqual(resolve("ledger://app/../etc/passwd"), .notFound)
        XCTAssertEqual(resolve("ledger://app/%2e%2e/x"), .notFound)
        XCTAssertEqual(resolve("ledger://app/a/..%2f..%2fx"), .notFound)
        XCTAssertEqual(resolve("ledger://other/index.html"), .notFound)
        XCTAssertEqual(resolve("http://app/"), .notFound)
        XCTAssertEqual(resolve("ledger://app/api/../x"), .notFound)
        XCTAssertEqual(resolve("ledger://app/api/%2e%2e/x"), .notFound)
        XCTAssertEqual(resolve("ledger://app/api/%0d%0aX"), .notFound)
    }

    func testApiPathStaysEncodedSoItIsSentAsValidated() {
        XCTAssertEqual(resolve("ledger://app/api/startup%3Fx"), .socket("/startup%3Fx"))
        XCTAssertEqual(resolve("ledger://app/api/%252e%252e/x"), .socket("/%252e%252e/x"))
    }

    func testRejectsASymlinkThatLeavesTheWebRoot() throws {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("cl-route-\(UUID().uuidString.prefix(8))")
        let web = base.appendingPathComponent("web")
        try FileManager.default.createDirectory(at: web, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: base) }
        try Data("secret".utf8).write(to: base.appendingPathComponent("secret.txt"))
        try Data("ok".utf8).write(to: web.appendingPathComponent("app.js"))
        try FileManager.default.createSymbolicLink(at: web.appendingPathComponent("leak.txt"), withDestinationURL: base.appendingPathComponent("secret.txt"))
        try FileManager.default.createSymbolicLink(at: web.appendingPathComponent("alias.js"), withDestinationURL: web.appendingPathComponent("app.js"))
        let link = base.appendingPathComponent("web-link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: web)

        XCTAssertEqual(LedgerRoute.resolve(URL(string: "ledger://app/leak.txt")!, webRoot: web), .notFound)
        XCTAssertNotEqual(LedgerRoute.resolve(URL(string: "ledger://app/alias.js")!, webRoot: web), .notFound)
        XCTAssertNotEqual(LedgerRoute.resolve(URL(string: "ledger://app/app.js")!, webRoot: link), .notFound)
    }

    func testNavigationStaysOnLedgerScheme() {
        XCTAssertTrue(DashboardWebView.allowsNavigation(to: URL(string: "ledger://app/index.html")))
        XCTAssertTrue(DashboardWebView.allowsNavigation(to: URL(string: "about:blank")))
        XCTAssertFalse(DashboardWebView.allowsNavigation(to: URL(string: "https://example.com/")))
        XCTAssertFalse(DashboardWebView.allowsNavigation(to: URL(string: "http://app/")))
        XCTAssertFalse(DashboardWebView.allowsNavigation(to: nil))
    }

    func testParseReplyRejectsMalformedStatusLine() {
        XCTAssertThrowsError(try ServiceClient.parseReply(Data("garbage\r\n\r\nbody".utf8)))
    }

    func testSendReturnsNonSuccessStatus() async throws {
        for status in [202, 503] {
            let server = try SlowServer(delay: 0, body: #"{"s":\#(status)}"#, status: status)
            let reply = try await ServiceClient(socketPath: server.path).send("GET", "/startup", body: nil)
            XCTAssertEqual(reply.status, status)
            XCTAssertEqual(reply.contentType, "application/json")
            XCTAssertEqual(String(decoding: reply.body, as: UTF8.self), #"{"s":\#(status)}"#)
        }
    }

    func testSendFailsWhenSocketIsMissing() async {
        let client = ServiceClient(socketPath: "/tmp/cl-none-\(UUID().uuidString.prefix(6)).sock")
        do {
            _ = try await client.send("GET", "/startup", body: nil)
            XCTFail("expected throw")
        } catch {}
    }

    private var frameNames: [String] = []

    override func tearDown() {
        frameNames.forEach { NSWindow.removeFrame(usingName: $0) }
        frameNames = []
        super.tearDown()
    }

    private func uniqueFrameName() -> String {
        let name = "ClaudeLedgerTest-\(UUID().uuidString.prefix(8))"
        frameNames.append(name)
        return name
    }

    @MainActor
    func testDashboardWindowDefaultSizeAndMinimum() {
        _ = NSApplication.shared
        let window = DashboardWindowController.makeWindow(webRoot: root, autosaveName: uniqueFrameName())
        XCTAssertEqual(window.contentRect(forFrameRect: window.frame).size, NSSize(width: 1280, height: 820))
        XCTAssertEqual(window.contentMinSize, NSSize(width: 760, height: 520))
        XCTAssertEqual(window.title, "Claude Ledger")
    }

    private final class StubAction: WKNavigationAction {
        let target: URLRequest
        let type: WKNavigationType
        init(_ url: String, type: WKNavigationType = .other) {
            target = URLRequest(url: URL(string: url)!)
            self.type = type
        }
        override var request: URLRequest { target }
        override var navigationType: WKNavigationType { type }
    }

    @MainActor
    func testWindowContentIsADashboardWebViewThatDecidesNavigation() {
        _ = NSApplication.shared
        let window = DashboardWindowController.makeWindow(webRoot: root, autosaveName: uniqueFrameName())
        let web = try? XCTUnwrap(window.contentView as? DashboardWebView)
        XCTAssertNotNil(web)
        XCTAssertTrue(web?.navigationDelegate === web)
        var decisions: [WKNavigationActionPolicy] = []
        for url in ["ledger://app/index.html", "https://example.com/"] {
            web?.webView(web!, decidePolicyFor: StubAction(url)) { decisions.append($0) }
        }
        XCTAssertEqual(decisions, [.allow, .cancel])
    }

    @MainActor
    private func dashboardWeb() throws -> (web: DashboardWebView, opened: () -> [URL]) {
        _ = NSApplication.shared
        let window = DashboardWindowController.makeWindow(webRoot: root, autosaveName: uniqueFrameName())
        let web = try XCTUnwrap(window.contentView as? DashboardWebView)
        var opened: [URL] = []
        web.openExternal = { opened.append($0) }
        return (web, { opened })
    }

    @MainActor
    private func decide(_ web: DashboardWebView, _ action: StubAction) -> WKNavigationActionPolicy {
        var decision: WKNavigationActionPolicy?
        web.webView(web, decidePolicyFor: action) { decision = $0 }
        return decision ?? .allow
    }

    @MainActor
    func testClickedDocsLinkOpensInTheBrowserAndStaysOutOfTheWebView() throws {
        let (web, opened) = try dashboardWeb()
        let url = "https://code.claude.com/docs/en/settings"
        XCTAssertEqual(decide(web, StubAction(url, type: .linkActivated)), .cancel)
        XCTAssertEqual(opened(), [URL(string: url)!])
    }

    @MainActor
    func testOtherHostsAreCancelledAndNeverOpened() throws {
        let (web, opened) = try dashboardWeb()
        for url in [
            "https://evil.example", "https://code.claude.com.evil.example/docs", "https://evilcode.claude.com/",
            "http://code.claude.com/docs", "https://code.claude.com:8443/docs",
        ] {
            XCTAssertEqual(decide(web, StubAction(url, type: .linkActivated)), .cancel, url)
        }
        XCTAssertEqual(opened(), [])
    }

    @MainActor
    func testADocsNavigationTheUserDidNotClickIsCancelledNotOpened() throws {
        let (web, opened) = try dashboardWeb()
        XCTAssertEqual(decide(web, StubAction("https://code.claude.com/docs", type: .other)), .cancel)
        XCTAssertEqual(opened(), [])
    }

    @MainActor
    func testLedgerNavigationIsStillAllowed() throws {
        let (web, opened) = try dashboardWeb()
        XCTAssertEqual(decide(web, StubAction("ledger://app", type: .linkActivated)), .allow)
        XCTAssertEqual(opened(), [])
    }

    @MainActor
    func testTargetBlankDocsLinkOpensInTheBrowserWithoutANewWebView() throws {
        let (web, opened) = try dashboardWeb()
        XCTAssertTrue(web.uiDelegate === web)
        let docs = StubAction("https://code.claude.com/docs/en/settings", type: .linkActivated)
        let made = web.webView(web, createWebViewWith: WKWebViewConfiguration(), for: docs, windowFeatures: WKWindowFeatures())
        XCTAssertNil(made)
        let other = StubAction("https://evil.example", type: .linkActivated)
        XCTAssertNil(web.webView(web, createWebViewWith: WKWebViewConfiguration(), for: other, windowFeatures: WKWindowFeatures()))
        XCTAssertEqual(opened(), [URL(string: "https://code.claude.com/docs/en/settings")!])
    }

    private final class RecordingContent: WKUserContentController {
        var added: [(handler: WKScriptMessageHandler, name: String)] = []

        override func add(_ scriptMessageHandler: WKScriptMessageHandler, name: String) {
            added.append((scriptMessageHandler, name))
            super.add(scriptMessageHandler, name: name)
        }
    }

    @MainActor
    func testDashboardRegistersLedgerApplyHandler() throws {
        _ = NSApplication.shared
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("ql-dash-\(UUID().uuidString.prefix(8))")
        defer { try? FileManager.default.removeItem(at: temp) }
        let writer = SettingsWriter(backupDir: temp.appendingPathComponent("b"), journal: ChangeJournal(url: temp.appendingPathComponent("j.json")))
        let apply = ApplyController(client: ServiceClient(socketPath: "/tmp/cl-none.sock"), writer: writer, configDir: temp, confirm: { _ in false })
        let content = RecordingContent()
        let window = DashboardWindowController.makeWindow(webRoot: root, autosaveName: uniqueFrameName(), userContent: content, apply: apply)
        XCTAssertEqual(content.added.map(\.name), ["ledgerApply"])
        XCTAssertTrue(content.added.first?.handler === apply)
        let web = try XCTUnwrap(window.contentView as? WKWebView)
        XCTAssertTrue(apply.webView === web)
        XCTAssertTrue(web.configuration.userContentController === content)
    }

    private final class ScriptRecordingWebView: WKWebView {
        var scripts: [String] = []

        override func evaluateJavaScript(
            _ javaScriptString: String, completionHandler: (@MainActor @Sendable (Any?, (any Error)?) -> Void)? = nil
        ) {
            scripts.append(javaScriptString)
        }
    }

    @MainActor
    func testNotifyTipsChangedRunsTheRefreshHookOnTheDashboardWebView() throws {
        _ = NSApplication.shared
        let web = ScriptRecordingWebView(frame: .zero, configuration: WKWebViewConfiguration())
        let window = NSWindow(contentRect: .zero, styleMask: [.titled], backing: .buffered, defer: true)
        window.contentView = web
        window.isReleasedWhenClosed = false
        let controller = DashboardWindowController(makeWindow: { window })
        controller.notifyTipsChanged()
        XCTAssertEqual(web.scripts, [])
        controller.show()
        controller.notifyTipsChanged()
        XCTAssertEqual(web.scripts, ["window.ledgerTipsChanged?.()"])
        window.close()
    }

    @MainActor
    func testDashboardWithoutAnApplyControllerRegistersNothing() {
        _ = NSApplication.shared
        let content = RecordingContent()
        _ = DashboardWindowController.makeWindow(webRoot: root, autosaveName: uniqueFrameName(), userContent: content)
        XCTAssertTrue(content.added.isEmpty)
    }

    @MainActor
    func testDashboardWindowRestoresItsSavedFrame() {
        _ = NSApplication.shared
        let name = uniqueFrameName()
        let first = DashboardWindowController.makeWindow(webRoot: root, autosaveName: name)
        first.setFrame(NSRect(x: 40, y: 40, width: 1000, height: 700), display: false)
        first.saveFrame(usingName: name)
        let second = DashboardWindowController.makeWindow(webRoot: root, autosaveName: name)
        XCTAssertEqual(second.frame.size, first.frame.size)
    }

    @MainActor
    func testShowReusesTheWindow() {
        _ = NSApplication.shared
        let name = uniqueFrameName()
        var built = 0
        let controller = DashboardWindowController(makeWindow: {
            built += 1
            return DashboardWindowController.makeWindow(webRoot: self.root, autosaveName: name)
        })
        controller.show()
        let first = controller.window
        controller.show()
        XCTAssertNotNil(first)
        XCTAssertTrue(controller.window === first)
        XCTAssertEqual(built, 1)
        first?.orderOut(nil)
    }

    @MainActor
    func testReopeningAHiddenWindowReloadsThePage() {
        _ = NSApplication.shared
        let web = ReloadCountingWebView(frame: .zero, configuration: WKWebViewConfiguration())
        let window = NSWindow(contentRect: .zero, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = web
        let controller = DashboardWindowController(makeWindow: { window })
        controller.show()
        XCTAssertEqual(web.reloads, 0)
        window.orderOut(nil)
        controller.show()
        XCTAssertEqual(web.reloads, 1)
        controller.show()
        XCTAssertEqual(web.reloads, 1)
        window.orderOut(nil)
    }
}

private final class ReloadCountingWebView: WKWebView {
    var reloads = 0

    @discardableResult
    override func reload() -> WKNavigation? {
        reloads += 1
        return nil
    }
}

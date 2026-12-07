import WebKit
import XCTest
@testable import ClaudeLedger

private final class RecordingWebView: WKWebView {
    var scripts: [String] = []

    override func evaluateJavaScript(
        _ javaScriptString: String, completionHandler: (@MainActor @Sendable (Any?, (any Error)?) -> Void)? = nil
    ) {
        scripts.append(javaScriptString)
    }
}

private final class FinishFailingJournal: ChangeJournal {
    override func finish(id: UUID) throws {
        throw SettingsWriterError.ioFailure(operation: "finish", errno: 0)
    }
}

@MainActor
final class ApplyControllerTests: XCTestCase {
    private var root: URL!
    private var configDir: URL!
    private var settings: URL!
    private var server: SlowServer?

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("ql-apply-\(UUID().uuidString.prefix(8))")
        configDir = root.appendingPathComponent(".claude")
        settings = configDir.appendingPathComponent("settings.json")
        try FileManager.default.createDirectory(at: configDir, withIntermediateDirectories: true)
        try Data("{\n  \"model\": \"x\"\n}\n".utf8).write(to: settings)
    }

    override func tearDown() {
        server = nil
        try? FileManager.default.removeItem(at: root)
    }

    private var message: [String: Any] {
        ["tipId": "include-git-instructions", "session": "s1", "agent": NSNull(), "scope": "user"]
    }

    private func planJSON(target: String? = nil) throws -> String {
        let hash = SettingsWriter.sha256Hex(try Data(contentsOf: settings))
        return """
        {"tipId":"include-git-instructions","scope":"user","target":"\(target ?? settings.path)",
         "change":{"op":"set","keyPath":["includeGitInstructions"],"value":false},
         "fileHash":"\(hash)","before":null,"after":false,"saving":300}
        """
    }

    private func controller(
        plan: String, writer shared: SettingsWriter? = nil, confirm: @escaping (ValidatedPlan) async -> SheetDecision
    ) throws -> ApplyController {
        let slow = try SlowServer(delay: 0, body: plan)
        server = slow
        let journal = ChangeJournal(url: root.appendingPathComponent("changes.json"))
        let writer = shared ?? SettingsWriter(backupDir: root.appendingPathComponent("backups"), journal: journal)
        return ApplyController(client: ServiceClient(socketPath: slow.path), writer: writer, configDir: configDir, confirm: confirm)
    }

    private func send(_ controller: ApplyController, _ body: Any? = nil) async {
        await controller.receive(body: body ?? message, scheme: "ledger", isMainFrame: true)
    }

    private func text() throws -> String { String(decoding: try Data(contentsOf: settings), as: UTF8.self) }

    func testIgnoresMessageWithExtraKeys() async throws {
        var asked = 0
        let apply = try controller(plan: try planJSON()) { _ in asked += 1; return true }
        var extra = message
        extra["path"] = "/etc/passwd"
        await send(apply, extra)
        var missing = message
        missing["scope"] = nil
        await send(apply, missing)
        await send(apply, "tipId")
        XCTAssertEqual(server?.requests, 0)
        XCTAssertEqual(asked, 0)
    }

    func testIgnoresAMessageWithoutAgentOrWithAnUnsafeTipId() async throws {
        let apply = try controller(plan: try planJSON()) { _ in true }
        var noAgent = message
        noAgent["agent"] = nil
        await send(apply, noAgent)
        for tip in ["Bad Tip!", "../x", "", "-lead", String(repeating: "a", count: 257), "tip\nx"] {
            var body = message
            body["tipId"] = tip
            await send(apply, body)
        }
        XCTAssertEqual(server?.requests, 0)
        var upper = message
        upper["tipId"] = "deny-tool-WebFetch"
        XCTAssertNotNil(ApplyRequest(body: upper))
        upper["tipId"] = "skill-off-" + String(repeating: "a", count: 128)
        XCTAssertNotNil(ApplyRequest(body: upper))
        upper["tipId"] = String(repeating: "a", count: 256)
        XCTAssertNotNil(ApplyRequest(body: upper))
    }

    func testIgnoresOtherOriginsAndSubframes() async throws {
        let apply = try controller(plan: try planJSON()) { _ in true }
        await apply.receive(body: message, scheme: "https", isMainFrame: true)
        await apply.receive(body: message, scheme: "ledger", isMainFrame: false)
        XCTAssertEqual(server?.requests, 0)
    }

    func testRequestsThePlanWithEncodedQuery() async throws {
        let apply = try controller(plan: try planJSON()) { _ in false }
        var body = message
        body["session"] = "a b&c=d"
        body["agent"] = "sub/1"
        await send(apply, body)
        let head = try XCTUnwrap(server?.received.first)
        XCTAssertTrue(head.hasPrefix("GET /startup/tips/plan?session=a%20b%26c%3Dd&agent=sub%2F1&tip=include-git-instructions&scope=user "), head)
    }

    func testDoesNotWriteWhenCancelled() async throws {
        let before = try text()
        var seen: ValidatedPlan?
        let apply = try controller(plan: try planJSON()) { plan in seen = plan; return false }
        await send(apply)
        XCTAssertEqual(try text(), before)
        XCTAssertEqual(seen?.tipId, "include-git-instructions")
    }

    func testRefusesAPlanTheAllowlistRejectsWithoutAsking() async throws {
        var asked = false
        let apply = try controller(plan: try planJSON(target: "/etc/hosts")) { _ in asked = true; return true }
        let before = try text()
        await send(apply)
        XCTAssertFalse(asked)
        XCTAssertEqual(try text(), before)
    }

    func testWritesAndNotifiesPageWhenApplied() async throws {
        let apply = try controller(plan: try planJSON()) { _ in true }
        let web = RecordingWebView(frame: .zero, configuration: WKWebViewConfiguration())
        apply.webView = web
        await send(apply)
        XCTAssertTrue(try text().contains("\"includeGitInstructions\": false"))
        XCTAssertEqual(web.scripts, ["window.ledgerTipsChanged?.()"])
    }

    func testTheLiveUndoListGainsTheNewChangeWithoutReloading() async throws {
        let journal = ChangeJournal(url: root.appendingPathComponent("shared.json"))
        let writer = SettingsWriter(backupDir: root.appendingPathComponent("backups"), journal: journal)
        let model = UndoModel(journal: journal, writer: writer)
        XCTAssertTrue(model.rows.isEmpty)
        let apply = try controller(plan: try planJSON(), writer: writer) { _ in true }
        await send(apply)
        XCTAssertEqual(model.rows.map(\.title), ["Set includeGitInstructions to false"])
        model.undo(model.rows[0].id)
        XCTAssertEqual(model.rows.map(\.title), ["Cleared includeGitInstructions"])
    }

    func testRefusesWhenTheSymlinkIsRetargetedAfterThePreview() async throws {
        let fm = FileManager.default
        let bytes = Data("{\n  \"model\": \"x\"\n}\n".utf8)
        let a = root.appendingPathComponent("a.json"), b = root.appendingPathComponent("b.json")
        try bytes.write(to: a)
        try bytes.write(to: b)
        try fm.removeItem(at: settings)
        try fm.createSymbolicLink(at: settings, withDestinationURL: a)
        var shown: String?
        let apply = try controller(plan: try planJSON()) { plan in
            shown = plan.sheetText
            try? fm.removeItem(at: self.settings)
            try? fm.createSymbolicLink(at: self.settings, withDestinationURL: b)
            return true
        }
        var messages: [String] = []
        apply.showMessage = { messages.append($0) }
        await send(apply)
        XCTAssertTrue(try XCTUnwrap(shown).contains(a.resolvingSymlinksInPath().path))
        XCTAssertEqual(try Data(contentsOf: a), bytes)
        XCTAssertEqual(try Data(contentsOf: b), bytes)
        XCTAssertEqual(messages, [SettingsWriterError.hashMismatch.userMessage])
    }

    func testWritesTheFileThatWasShownWhenTheSymlinkIsStable() async throws {
        let fm = FileManager.default
        let a = root.appendingPathComponent("a.json")
        try fm.moveItem(at: settings, to: a)
        try fm.createSymbolicLink(at: settings, withDestinationURL: a)
        let apply = try controller(plan: try planJSON()) { _ in true }
        await send(apply)
        XCTAssertTrue(try String(contentsOf: a, encoding: .utf8).contains("\"includeGitInstructions\": false"))
        XCTAssertEqual(try fm.destinationOfSymbolicLink(atPath: settings.path), a.path)
    }

    func testAnUnreadableFileShowsAReadErrorNotAnEmptyPreviewOrAChangedMessage() async throws {
        let plan = try planJSON()
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: settings.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: settings.path) }
        var asked = false
        let apply = try controller(plan: plan) { _ in asked = true; return true }
        var messages: [String] = []
        apply.showMessage = { messages.append($0) }
        await send(apply)
        XCTAssertFalse(asked)
        XCTAssertEqual(messages, ["Couldn't read the settings file. Check that Claude Ledger is allowed to read it."])
        XCTAssertFalse(messages.joined().contains(root.path))
    }

    func testTellsTheUserWhenTheChangeWasMadeButTheUndoListMayBeStale() async throws {
        let stale = FinishFailingJournal(url: root.appendingPathComponent("stale.json"))
        let writer = SettingsWriter(backupDir: root.appendingPathComponent("backups"), journal: stale, log: { _ in })
        let apply = try controller(plan: try planJSON(), writer: writer) { _ in true }
        var messages: [String] = []
        apply.showMessage = { messages.append($0) }
        await send(apply)
        XCTAssertTrue(try text().contains("\"includeGitInstructions\": false"))
        XCTAssertEqual(messages, [SettingsWriterError.staleJournalMessage])
    }

    func testACancelledConfirmStillRefreshesThePage() async throws {
        let apply = try controller(plan: try planJSON()) { _ in false }
        let web = RecordingWebView(frame: .zero, configuration: WKWebViewConfiguration())
        apply.webView = web
        await send(apply)
        XCTAssertEqual(web.scripts, ["window.ledgerTipsChanged?.()"])
    }

    func testAPlanFetchFailureStillRefreshesThePage() async throws {
        let apply = try controller(plan: "not json") { _ in true }
        let web = RecordingWebView(frame: .zero, configuration: WKWebViewConfiguration())
        apply.webView = web
        apply.showMessage = { _ in }
        await send(apply)
        XCTAssertEqual(web.scripts, ["window.ledgerTipsChanged?.()"])
    }

    func testAMessageThatIsNotAnApplyRequestDoesNotRefresh() async throws {
        let apply = try controller(plan: try planJSON()) { _ in true }
        let web = RecordingWebView(frame: .zero, configuration: WKWebViewConfiguration())
        apply.webView = web
        await send(apply, "tipId")
        XCTAssertEqual(web.scripts, [])
    }

    func testReportsAlreadySetWithoutWriting() async throws {
        try Data("{\n  \"includeGitInstructions\": false\n}\n".utf8).write(to: settings)
        let apply = try controller(plan: try planJSON()) { _ in true }
        var messages: [String] = []
        apply.showMessage = { messages.append($0) }
        let before = try text()
        await send(apply)
        XCTAssertEqual(try text(), before)
        XCTAssertEqual(messages, ["Already set"])
    }

    private func plan(before: String, after: String, hash: String? = nil) throws -> String {
        let fileHash = try hash ?? SettingsWriter.sha256Hex(Data(contentsOf: settings))
        return """
        {"tipId":"include-git-instructions","scope":"user","target":"\(settings.path)",
         "change":{"op":"set","keyPath":["includeGitInstructions"],"value":false},
         "fileHash":"\(fileHash)","before":\(before),"after":\(after),"saving":300}
        """
    }

    func testSheetShowsBeforeAndAfterComputedFromTheFileNotThePlan() async throws {
        try Data("{\n  \"includeGitInstructions\": true\n}\n".utf8).write(to: settings)
        var seen: ValidatedPlan?
        let apply = try controller(plan: try plan(before: "\"LIE\"", after: "\"ALSO LIE\"")) { plan in seen = plan; return false }
        await send(apply)
        XCTAssertEqual(seen?.before, .bool(true))
        XCTAssertEqual(seen?.after, .bool(false))
        let text = try XCTUnwrap(seen?.sheetText)
        XCTAssertTrue(text.contains("Before: true"), text)
        XCTAssertTrue(text.contains("After: false"), text)
        XCTAssertFalse(text.contains("LIE"))
    }

    func testSheetShowsNotSetWhenTheFileLacksTheKey() async throws {
        var seen: ValidatedPlan?
        let apply = try controller(plan: try plan(before: "\"LIE\"", after: "null")) { plan in seen = plan; return false }
        await send(apply)
        XCTAssertNil(seen?.before)
        XCTAssertTrue(try XCTUnwrap(seen?.sheetText).contains("Before: not set"))
    }

    func testRefusesWithoutAskingWhenTheFileNoLongerMatchesThePlanHash() async throws {
        var asked = false
        let apply = try controller(plan: try plan(before: "null", after: "false", hash: String(repeating: "0", count: 64))) { _ in asked = true; return true }
        var messages: [String] = []
        apply.showMessage = { messages.append($0) }
        await send(apply)
        XCTAssertFalse(asked)
        XCTAssertEqual(messages, [SettingsWriterError.hashMismatch.userMessage])
    }

    func testRefusesAPlanForAnotherTipWithoutAskingOrWriting() async throws {
        var asked = false
        let other = try planJSON().replacingOccurrences(of: "\"tipId\":\"include-git-instructions\"", with: "\"tipId\":\"auto-memory\"")
        let apply = try controller(plan: other) { _ in asked = true; return true }
        let before = try text()
        await send(apply)
        XCTAssertFalse(asked)
        XCTAssertEqual(try text(), before)
    }

    func testRefusesAPlanForAnotherScopeWithoutAskingOrWriting() async throws {
        var asked = false
        let local = root.appendingPathComponent("proj/.claude/settings.local.json")
        let hash = SettingsWriter.sha256Hex(try Data(contentsOf: settings))
        let plan = """
        {"tipId":"include-git-instructions","scope":"local","target":"\(local.path)",
         "change":{"op":"set","keyPath":["includeGitInstructions"],"value":false},
         "fileHash":"\(hash)","before":null,"after":false,"saving":300}
        """
        let apply = try controller(plan: plan) { _ in asked = true; return true }
        let before = try text()
        await send(apply)
        XCTAssertFalse(asked)
        XCTAssertEqual(try text(), before)
        XCTAssertFalse(FileManager.default.fileExists(atPath: local.path))
    }

    func testIgnoresSecondMessageWhileSheetOpen() async throws {
        var release: CheckedContinuation<SheetDecision, Never>?
        var asked = 0
        let apply = try controller(plan: try planJSON()) { _ in
            asked += 1
            return await withCheckedContinuation { release = $0 }
        }
        let first = Task { await send(apply) }
        let deadline = Date().addingTimeInterval(5)
        while release == nil {
            if Date() > deadline { return XCTFail("the confirm sheet never opened") }
            await Task.yield()
        }
        await send(apply)
        XCTAssertEqual(server?.requests, 1)
        XCTAssertEqual(asked, 1)
        release?.resume(returning: false)
        await first.value
    }
}

@MainActor
final class ApplyScopeChoiceTests: XCTestCase {
    private var root: URL!
    private var configDir: URL!
    private var userFile: URL!
    private var localFile: URL!
    private var server: SlowServer?

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("ql-scope-\(UUID().uuidString.prefix(8))")
        configDir = root.appendingPathComponent("home/.claude")
        localFile = root.appendingPathComponent("proj/.claude/settings.local.json")
        userFile = configDir.appendingPathComponent("settings.json")
        for file in [userFile!, localFile!] {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("{\n  \"model\": \"x\"\n}\n".utf8).write(to: file)
        }
    }

    override func tearDown() {
        server = nil
        try? FileManager.default.removeItem(at: root)
    }

    private func plan(scope: String, file: URL, scopes: String = #"["user","local"]"#) throws -> String {
        let hash = SettingsWriter.sha256Hex(try Data(contentsOf: file))
        return """
        {"tipId":"include-git-instructions","scope":"\(scope)","scopes":\(scopes),"target":"\(file.path)",
         "change":{"op":"set","keyPath":["includeGitInstructions"],"value":false},
         "fileHash":"\(hash)","before":null,"after":false,"saving":300}
        """
    }

    private func controller(scopes: String = #"["user","local"]"#, confirm: @escaping (ValidatedPlan) async -> SheetDecision) throws -> ApplyController {
        let user = try plan(scope: "user", file: userFile, scopes: scopes)
        let local = try plan(scope: "local", file: localFile, scopes: scopes)
        let slow = try SlowServer(delay: 0, body: user, route: { $0.contains("scope=local") ? local : user })
        server = slow
        let journal = ChangeJournal(url: root.appendingPathComponent("changes.json"))
        let writer = SettingsWriter(backupDir: root.appendingPathComponent("backups"), journal: journal)
        return ApplyController(client: ServiceClient(socketPath: slow.path), writer: writer, configDir: configDir, confirm: confirm)
    }

    private let body: [String: Any] = ["tipId": "include-git-instructions", "session": "s", "agent": NSNull(), "scope": "user"]

    private func contents(_ file: URL) throws -> String { try String(contentsOf: file, encoding: .utf8) }

    func testChoosingLocalFetchesASecondPlanAndWritesOnlyAfterTheSecondConfirm() async throws {
        var seen: [ValidatedPlan] = []
        let apply = try controller { plan in
            seen.append(plan)
            return seen.count == 1 ? SheetDecision(apply: true, scope: "local") : true
        }
        await apply.receive(body: body, scheme: "ledger", isMainFrame: true)
        XCTAssertEqual(seen.map(\.scope), ["user", "local"])
        XCTAssertEqual(seen[0].scopes, ["user", "local"])
        XCTAssertEqual(seen[1].scopes, ["local"])
        XCTAssertEqual(server?.requests, 2)
        XCTAssertTrue(try XCTUnwrap(server?.received.last).contains("scope=local"))
        XCTAssertTrue(try contents(localFile).contains("includeGitInstructions"))
        XCTAssertFalse(try contents(userFile).contains("includeGitInstructions"))
    }

    func testCancelOnTheSecondSheetWritesNothing() async throws {
        var asked = 0
        let apply = try controller { _ in
            asked += 1
            return asked == 1 ? SheetDecision(apply: true, scope: "local") : false
        }
        await apply.receive(body: body, scheme: "ledger", isMainFrame: true)
        XCTAssertEqual(asked, 2)
        XCTAssertFalse(try contents(localFile).contains("includeGitInstructions"))
        XCTAssertFalse(try contents(userFile).contains("includeGitInstructions"))
    }

    func testChoosingAScopeTheTipCannotUseWritesNothing() async throws {
        let apply = try controller(scopes: #"["user"]"#) { _ in SheetDecision(apply: true, scope: "local") }
        await apply.receive(body: body, scheme: "ledger", isMainFrame: true)
        XCTAssertEqual(server?.requests, 1)
        XCTAssertFalse(try contents(localFile).contains("includeGitInstructions"))
        XCTAssertFalse(try contents(userFile).contains("includeGitInstructions"))
    }

    func testPopupShownOnlyWhenBothScopesAreAllowed() throws {
        func validated(_ scopes: [String]) -> ValidatedPlan {
            ValidatedPlan(
                tipId: "t", scope: "user", target: userFile, change: .set(keyPath: ["includeGitInstructions"], value: .bool(false)),
                fileHash: nil, before: nil, after: nil, saving: nil, warning: nil, gitignored: nil, allowSymlink: true, scopes: scopes
            )
        }
        XCTAssertNil(ApplySheet.makeAlert(validated(["user"])).scopePopup)
        XCTAssertNil(ApplySheet.makeAlert(validated(["local"])).scopePopup)
        let popup = try XCTUnwrap(ApplySheet.makeAlert(validated(["user", "local"])).scopePopup)
        XCTAssertEqual(popup.itemTitles, ["Your user settings", "This project only"])
        XCTAssertEqual(popup.indexOfSelectedItem, 0)
    }
}

final class ApplySheetTextTests: XCTestCase {
    private func validated(
        _ change: SettingsChange, scope: String = "user", target: String = "/tmp/ql-sheet/.claude/settings.json",
        warning: String? = nil, sessionCwd: String? = nil
    ) -> ValidatedPlan {
        ValidatedPlan(
            tipId: "t", scope: scope, target: URL(fileURLWithPath: target), change: change, fileHash: nil,
            before: nil, after: nil, saving: nil, warning: warning, gitignored: nil, allowSymlink: false,
            scopes: [scope], sessionCwd: sessionCwd
        )
    }

    private let local = "/tmp/ql-sheet/proj/.claude/settings.local.json"

    func testHookCommandIsQuotedSoControlCharactersAreVisible() {
        let text = validated(.removeHook(event: "SessionStart", command: "echo a\nrm -rf x\u{1b}[2J")).sheetText
        XCTAssertTrue(text.contains(#""echo a\nrm -rf x\u001b[2J""#), text)
        XCTAssertFalse(text.contains("\u{1b}"))
    }

    func testAppendedValueSitsOnItsOwnLineEvenWhenTheListIsLong() {
        let long = JSONValue.array((0..<60).map { .string("Tool\($0)") })
        var plan = validated(.append(keyPath: ["permissions", "deny"], value: "WebFetch"))
        plan.before = long
        plan.after = .array(((0..<60).map { .string("Tool\($0)") }) + [.string("WebFetch")])
        let text = plan.sheetText
        XCTAssertTrue(text.components(separatedBy: "\n").contains("Adds: WebFetch"), text)
        XCTAssertGreaterThan(long.compact.count, 300)
    }

    func testAppendedValueWithControlCharactersIsQuoted() {
        let text = validated(.append(keyPath: ["disabledMcpjsonServers"], value: "a\nb")).sheetText
        XCTAssertTrue(text.contains(#"Adds: "a\nb""#), text)
    }

    func testLongHookCommandAndWarningAreCappedAt300Characters() {
        let long = String(repeating: "x", count: 900)
        let text = validated(.removeHook(event: "SessionStart", command: long), warning: long).sheetText
        XCTAssertFalse(text.contains(String(repeating: "x", count: 304)))
        XCTAssertEqual(text.components(separatedBy: "\n").filter { $0.hasSuffix("...") }.count, 2)
        XCTAssertTrue(text.components(separatedBy: "\n").allSatisfy { $0.count <= 304 })
    }

    func testNamesTheOtherFolderWhenALocalTargetIsOutsideTheSessionFolder() {
        let change = SettingsChange.set(keyPath: ["includeGitInstructions"], value: .bool(false))
        let text = validated(change, scope: "local", target: local, sessionCwd: "/tmp/elsewhere/wt").sheetText
        XCTAssertTrue(text.contains("This file is in another folder (/tmp/ql-sheet/proj), not the one this session runs in."), text)
    }

    func testSaysNothingWhenTheSessionFolderIsTheProjectRootOrBelowIt() {
        let change = SettingsChange.set(keyPath: ["includeGitInstructions"], value: .bool(false))
        for cwd in ["/tmp/ql-sheet/proj", "/tmp/ql-sheet/proj/src/deep"] {
            XCTAssertFalse(validated(change, scope: "local", target: local, sessionCwd: cwd).sheetText.contains("another folder"), cwd)
        }
        XCTAssertTrue(validated(change, scope: "local", target: local, sessionCwd: "/tmp/ql-sheet/proj-two").sheetText.contains("another folder"))
        XCTAssertFalse(validated(change, scope: "user").sheetText.contains("another folder"))
    }

    func testDecodesSessionCwdFromThePlan() throws {
        let json = #"{"tipId":"t","scope":"user","target":"/x","change":{"op":"set","keyPath":["a"],"value":1},"fileHash":null,"before":null,"after":null,"saving":null,"sessionCwd":"/w/t"}"#
        XCTAssertEqual(try JSONDecoder().decode(ServicePlan.self, from: Data(json.utf8)).sessionCwd, "/w/t")
    }
}

final class TipKindTests: XCTestCase {
    func testKeepsOnlyTheFixedPartOfAnId() {
        XCTAssertEqual(tipKind("deny-tool-WebFetch"), "deny-tool")
        XCTAssertEqual(tipKind("skill-off-my-secret-skill"), "skill-off")
        XCTAssertEqual(tipKind("skill-name-only-x"), "skill-name-only")
        XCTAssertEqual(tipKind("plugin-off-acme@market"), "plugin-off")
        XCTAssertEqual(tipKind("mcpjson-off-internal-db"), "mcpjson-off")
        XCTAssertEqual(tipKind("hook-remove-sessionstart-startup-hook-1"), "hook-remove")
        XCTAssertEqual(tipKind("hook-plugin-off-sessionstart-x"), "hook-plugin-off")
        XCTAssertEqual(tipKind("claude-md-exclude-users-joe-secret-agents-md"), "claude-md-exclude")
    }

    func testFixedIdsPassThroughAndAnythingElseIsUnknown() {
        XCTAssertEqual(tipKind("env-disable-web-fetch"), "env-disable-web-fetch")
        XCTAssertEqual(tipKind("include-git-instructions"), "include-git-instructions")
        XCTAssertEqual(tipKind("hooks-disable-all"), "hooks-disable-all")
        XCTAssertEqual(tipKind("something-with-/Users/joe/project"), "unknown")
    }

    func testNoVariablePartEverReachesTheKind() {
        for prefix in ["deny-tool-", "skill-off-", "plugin-off-", "mcpjson-off-", "hook-remove-", "claude-md-exclude-"] {
            XCTAssertFalse(tipKind(prefix + "PROJECT-NAME").contains("PROJECT"), prefix)
        }
    }
}

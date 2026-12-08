import XCTest
@testable import ClaudeLedger

final class PlanAllowlistTests: XCTestCase {
    private let configDir = URL(fileURLWithPath: "/tmp/ql-config/.claude", isDirectory: true)
    private var userFile: String { configDir.appendingPathComponent("settings.json").path }

    private func plan(
        _ change: SettingsChange, target: String? = nil, scope: String = "user"
    ) -> ServicePlan {
        ServicePlan(
            tipId: "tip", scope: scope, target: target ?? userFile, change: change, fileHash: nil,
            before: nil, after: nil, saving: nil, warning: nil, gitignored: nil
        )
    }

    private func accepts(_ change: SettingsChange, file: StaticString = #filePath, line: UInt = #line) {
        if case .failure(let reason) = PlanAllowlist.validate(plan(change), configDir: configDir) {
            XCTFail("rejected \(change): \(reason)", file: file, line: line)
        }
    }

    private func rejects(_ change: SettingsChange, file: StaticString = #filePath, line: UInt = #line) {
        if case .success = PlanAllowlist.validate(plan(change), configDir: configDir) {
            XCTFail("accepted \(change)", file: file, line: line)
        }
    }

    func testRejectsTargetOutsideAllowedFiles() {
        let change = SettingsChange.set(keyPath: ["includeGitInstructions"], value: .bool(false))
        for target in [
            "/etc/settings.json", "/tmp/ql-config/.claude/other.json", "/tmp/ql-config/.claude/../.claude/settings.json",
            "/tmp/proj/.claude/../x/.claude/settings.local.json", "/tmp/proj/.claude/settings.json",
            "relative/.claude/settings.local.json", "/tmp/proj/settings.local.json",
        ] {
            XCTAssertEqual(
                PlanAllowlist.validate(plan(change, target: target), configDir: configDir),
                .failure(.target), target
            )
        }
    }

    func testAcceptsProjectLocalFileAndOnlyThatFileSkipsSymlinkResolution() throws {
        let change = SettingsChange.set(keyPath: ["includeGitInstructions"], value: .bool(false))
        let local = try PlanAllowlist.validate(plan(change, target: "/tmp/proj/.claude/settings.local.json", scope: "local"), configDir: configDir).get()
        XCTAssertFalse(local.allowSymlink)
        let user = try PlanAllowlist.validate(plan(change), configDir: configDir).get()
        XCTAssertTrue(user.allowSymlink)
        XCTAssertEqual(user.target.path, userFile)
    }

    func testRejectsScopeThatDisagreesWithTarget() {
        let change = SettingsChange.set(keyPath: ["includeGitInstructions"], value: .bool(false))
        XCTAssertEqual(PlanAllowlist.validate(plan(change, scope: "local"), configDir: configDir), .failure(.target))
        XCTAssertEqual(
            PlanAllowlist.validate(plan(change, target: "/tmp/proj/.claude/settings.local.json", scope: "user"), configDir: configDir),
            .failure(.target)
        )
    }

    func testRejectsDenyOfBash() {
        for tool in ["Bash", "Read", "Edit", "Write", "Unknown", "mcp__x__y", ""] {
            rejects(.append(keyPath: ["permissions", "deny"], value: tool))
        }
    }

    func testRejectsUnknownEnvName() {
        rejects(.set(keyPath: ["env", "PATH"], value: .string("1")))
        rejects(.set(keyPath: ["env", "CLAUDE_CODE_DISABLE_CRON"], value: .string("0")))
        rejects(.set(keyPath: ["env", "CLAUDE_CODE_DISABLE_CRON"], value: .bool(true)))
        rejects(.set(keyPath: ["env"], value: .string("1")))
    }

    func testRejectsPluginIdWithSlash() {
        rejects(.set(keyPath: ["enabledPlugins", "../x@y"], value: .bool(false)))
        rejects(.set(keyPath: ["enabledPlugins", "a/b@c"], value: .bool(false)))
        rejects(.set(keyPath: ["enabledPlugins", "noat"], value: .bool(false)))
        rejects(.set(keyPath: ["enabledPlugins", "a@b"], value: .bool(true)))
    }

    func testRejectsOutOfRangeAndMalformedValues() {
        rejects(.set(keyPath: ["includeGitInstructions"], value: .bool(true)))
        rejects(.set(keyPath: ["skillListingBudgetFraction"], value: .number("0")))
        rejects(.set(keyPath: ["skillListingBudgetFraction"], value: .number("1.5")))
        rejects(.set(keyPath: ["skillListingMaxDescChars"], value: .number("-1")))
        rejects(.set(keyPath: ["skillListingMaxDescChars"], value: .number("1.5")))
        rejects(.set(keyPath: ["skillOverrides", "x"], value: .string("on")))
        rejects(.set(keyPath: ["skillOverrides", "bad name"], value: .string("off")))
        rejects(.set(keyPath: ["autoMemoryEnabled"], value: .bool(true)))
        rejects(.append(keyPath: ["claudeMdExcludes"], value: "relative/CLAUDE.md"))
        rejects(.append(keyPath: ["claudeMdExcludes"], value: "/a/../b/CLAUDE.md"))
        rejects(.append(keyPath: ["disabledMcpjsonServers"], value: ""))
        rejects(.removeHook(event: "PreToolUse", command: "x"))
        rejects(.removeHook(event: "SessionStart", command: ""))
        rejects(.set(keyPath: ["disableAllHooks"], value: .bool(true)))
        rejects(.unset(keyPath: ["env"]))
    }

    func testAcceptsEachCatalogShape() {
        accepts(.append(keyPath: ["permissions", "deny"], value: "WebFetch"))
        accepts(.append(keyPath: ["permissions", "deny"], value: "Agent"))
        accepts(.set(keyPath: ["env", "CLAUDE_CODE_DISABLE_WEB_FETCH"], value: .string("1")))
        accepts(.set(keyPath: ["env", "CLAUDE_CODE_ATTRIBUTION_HEADER"], value: .string("0")))
        accepts(.set(keyPath: ["env", "CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS"], value: .string("1")))
        accepts(.set(keyPath: ["includeGitInstructions"], value: .bool(false)))
        accepts(.set(keyPath: ["skillListingBudgetFraction"], value: .number("0.005")))
        accepts(.set(keyPath: ["skillListingMaxDescChars"], value: .number("512")))
        accepts(.set(keyPath: ["skillOverrides", "my-skill:sub_1"], value: .string("off")))
        accepts(.set(keyPath: ["skillOverrides", "name"], value: .string("name-only")))
        accepts(.set(keyPath: ["skillOverrides", "foo.bar@v2"], value: .string("off")))
        accepts(.set(keyPath: ["enabledPlugins", "ponytail@agent-marketplace"], value: .bool(false)))
        accepts(.append(keyPath: ["disabledMcpjsonServers"], value: "github"))
        accepts(.append(keyPath: ["claudeMdExcludes"], value: "/Users/x/proj/CLAUDE.md"))
        accepts(.set(keyPath: ["autoMemoryEnabled"], value: .bool(false)))
        accepts(.set(keyPath: ["disableClaudeAiConnectors"], value: .bool(true)))
        rejects(.set(keyPath: ["disableClaudeAiConnectors"], value: .bool(false)))
        accepts(.removeHook(event: "SessionStart", command: "bd prime"))
        accepts(.removeHook(event: "SubagentStart", command: "bd prime"))
    }

    func testDecodesServicePlanJSON() throws {
        let json = #"""
        {"tipId":"t","scope":"local","target":"/p/.claude/settings.local.json",
         "change":{"op":"set","keyPath":["skillListingBudgetFraction"],"value":0.005},
         "fileHash":null,"before":null,"after":0.005,"saving":120,"gitignored":false}
        """#
        let plan = try JSONDecoder().decode(ServicePlan.self, from: Data(json.utf8))
        XCTAssertEqual(plan.change, .set(keyPath: ["skillListingBudgetFraction"], value: .number("0.005")))
        XCTAssertEqual(plan.after, .number("0.005"))
        XCTAssertNil(plan.fileHash)
        XCTAssertEqual(plan.gitignored, false)
        let hook = #"{"tipId":"t","scope":"user","target":"/x","change":{"op":"removeHook","event":"SessionStart","command":"c"},"fileHash":"ab","before":{"event":"SessionStart","command":"c"},"after":null,"saving":null}"#
        XCTAssertEqual(try JSONDecoder().decode(ServicePlan.self, from: Data(hook.utf8)).change, .removeHook(event: "SessionStart", command: "c"))
        let bad = #"{"tipId":"t","scope":"user","target":"/x","change":{"op":"unset","keyPath":["a"]},"fileHash":null,"before":null,"after":null,"saving":null}"#
        XCTAssertThrowsError(try JSONDecoder().decode(ServicePlan.self, from: Data(bad.utf8)))
    }

    func testDeniableToolsMatchTheServiceList() throws {
        let fixture = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("service/src/startup/deniable-tools.json")
        let names = try JSONDecoder().decode([String].self, from: Data(contentsOf: fixture))
        XCTAssertEqual(names.count, Set(names).count)
        XCTAssertEqual(Set(names), PlanAllowlist.deniableTools)
    }

    private func catalogFixture() throws -> [[String: Any]] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("service/src/startup/apply-catalog.fixture.json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
    }

    func testEveryChangeTheServiceCanOfferPassesTheAllowlist() throws {
        let entries = try catalogFixture()
        XCTAssertGreaterThan(entries.count, 30)
        for entry in entries {
            let tipId = try XCTUnwrap(entry["tipId"] as? String)
            for scope in try XCTUnwrap(entry["scopes"] as? [String]) {
                let target = scope == "user" ? userFile : "/tmp/proj/.claude/settings.local.json"
                let body: [String: Any] = [
                    "tipId": tipId, "scope": scope, "target": target, "change": try XCTUnwrap(entry["change"]),
                    "fileHash": NSNull(), "before": NSNull(), "after": NSNull(), "saving": NSNull(),
                ]
                let plan = try JSONDecoder().decode(ServicePlan.self, from: JSONSerialization.data(withJSONObject: body))
                if case .failure(let reason) = PlanAllowlist.validate(plan, configDir: configDir) {
                    XCTFail("\(tipId) (\(scope)) refused: \(reason)")
                }
            }
        }
    }

    func testEveryAllowlistedEnvVariableIsOfferedByTheService() throws {
        let offered = try catalogFixture().compactMap { entry -> String? in
            guard let change = entry["change"] as? [String: Any], let path = change["keyPath"] as? [String], path.first == "env" else { return nil }
            return path.last
        }
        XCTAssertEqual(Set(offered), Set(PlanAllowlist.envValues.keys))
    }
}

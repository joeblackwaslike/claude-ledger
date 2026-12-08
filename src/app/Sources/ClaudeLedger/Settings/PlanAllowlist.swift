import Foundation

/// A change plan as the service sends it. Untrusted until `PlanAllowlist.validate` accepts it.
struct ServicePlan: Equatable {
    var tipId: String
    var scope: String
    var scopes: [String] = []
    var target: String
    var change: SettingsChange
    var fileHash: String?
    var before: JSONValue?
    var after: JSONValue?
    var saving: Double?
    var warning: String?
    var gitignored: Bool?
    var sessionCwd: String?
}

extension ServicePlan: Decodable {
    private enum Keys: String, CodingKey {
        case tipId, scope, scopes, target, change, fileHash, before, after, saving, warning, gitignored, sessionCwd
    }

    private enum ChangeKeys: String, CodingKey {
        case op, keyPath, value, event, command
    }

    init(from decoder: Decoder) throws {
        let keys = try decoder.container(keyedBy: Keys.self)
        tipId = try keys.decode(String.self, forKey: .tipId)
        scope = try keys.decode(String.self, forKey: .scope)
        scopes = try keys.decodeIfPresent([String].self, forKey: .scopes) ?? []
        target = try keys.decode(String.self, forKey: .target)
        fileHash = try keys.decodeIfPresent(String.self, forKey: .fileHash)
        before = try keys.decodeIfPresent(ServiceJSON.self, forKey: .before)?.value
        after = try keys.decodeIfPresent(ServiceJSON.self, forKey: .after)?.value
        saving = try keys.decodeIfPresent(Double.self, forKey: .saving)
        warning = try keys.decodeIfPresent(String.self, forKey: .warning)
        gitignored = try keys.decodeIfPresent(Bool.self, forKey: .gitignored)
        sessionCwd = try keys.decodeIfPresent(String.self, forKey: .sessionCwd)
        let change = try keys.nestedContainer(keyedBy: ChangeKeys.self, forKey: .change)
        switch try change.decode(String.self, forKey: .op) {
        case "set":
            self.change = .set(keyPath: try change.decode([String].self, forKey: .keyPath), value: try change.decode(ServiceJSON.self, forKey: .value).value)
        case "append":
            self.change = .append(keyPath: try change.decode([String].self, forKey: .keyPath), value: try change.decode(String.self, forKey: .value))
        case "removeHook":
            self.change = .removeHook(event: try change.decode(String.self, forKey: .event), command: try change.decode(String.self, forKey: .command))
        default:
            throw DecodingError.dataCorruptedError(forKey: .op, in: change, debugDescription: "unknown op")
        }
    }
}

private struct ServiceJSON: Decodable {
    let value: JSONValue

    private struct Key: CodingKey {
        let stringValue: String
        var intValue: Int? { nil }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }

    init(from decoder: Decoder) throws {
        if let object = try? decoder.container(keyedBy: Key.self) {
            value = .object(try object.allKeys.map { JSONMember(key: $0.stringValue, value: try object.decode(ServiceJSON.self, forKey: $0).value) })
            return
        }
        if var list = try? decoder.unkeyedContainer() {
            var items: [JSONValue] = []
            while !list.isAtEnd { items.append(try list.decode(ServiceJSON.self).value) }
            value = .array(items)
            return
        }
        let single = try decoder.singleValueContainer()
        if single.decodeNil() {
            value = .null
        } else if let flag = try? single.decode(Bool.self) {
            value = .bool(flag)
        } else if let whole = try? single.decode(Int.self) {
            value = .number(String(whole))
        } else if let fraction = try? single.decode(Double.self) {
            value = .number(String(fraction))
        } else {
            value = .string(try single.decode(String.self))
        }
    }
}

/// A plan that passed the allowlist; `target` is the file to hand the writer.
struct ValidatedPlan: Equatable {
    let tipId: String
    let scope: String
    let target: URL
    let change: SettingsChange
    let fileHash: String?
    var before: JSONValue?
    var after: JSONValue?
    let saving: Double?
    let warning: String?
    let gitignored: Bool?
    let allowSymlink: Bool
    var scopes: [String] = []
    var sessionCwd: String?
    var pinnedFile: URL?
}

enum PlanRejection: Error, Equatable {
    case target
    case change
}

enum PlanAllowlist {
    static let deniableTools: Set<String> = [
        "Agent", "Artifact", "AskUserQuestion", "CronCreate", "CronDelete", "CronList", "EnterPlanMode", "EnterWorktree",
        "ExitPlanMode", "ExitWorktree", "Glob", "Grep", "ListMcpResourcesTool", "LSP", "Monitor", "NotebookEdit",
        "ReadMcpResourceTool", "SendMessage", "Skill", "TaskCreate", "TaskGet", "TaskList", "TaskOutput", "TaskStop",
        "TaskUpdate", "TodoWrite", "ToolSearch", "WebFetch", "WebSearch", "Workflow",
    ]

    static let envValues: [String: String] = [
        "CLAUDE_CODE_DISABLE_WEB_FETCH": "1",
        "CLAUDE_CODE_DISABLE_CRON": "1",
        "CLAUDE_CODE_DISABLE_WORKFLOWS": "1",
        "CLAUDE_CODE_DISABLE_ARTIFACT": "1",
        "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS": "1",
        "CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT": "1",
        "CLAUDE_CODE_ATTRIBUTION_HEADER": "0",
        "CLAUDE_CODE_DISABLE_CFC_PROMPT": "1",
        "CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS": "1",
    ]

    static let hookEvents: Set<String> = ["SessionStart", "SubagentStart"]

    private static let skillName = "^[A-Za-z0-9:._@-]{1,128}\\z"
    private static let pluginId = "^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+\\z"

    private static func matches(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: .regularExpression) != nil
    }

    static func validate(_ plan: ServicePlan, configDir: URL) -> Result<ValidatedPlan, PlanRejection> {
        guard let target = target(of: plan, configDir: configDir) else { return .failure(.target) }
        guard allows(plan.change) else { return .failure(.change) }
        return .success(ValidatedPlan(
            tipId: plan.tipId, scope: plan.scope, target: target.url, change: plan.change, fileHash: plan.fileHash,
            before: plan.before, after: plan.after, saving: plan.saving, warning: plan.warning, gitignored: plan.gitignored,
            allowSymlink: target.isUserFile, scopes: plan.scopes.filter { $0 == "user" || $0 == "local" },
            sessionCwd: plan.sessionCwd
        ))
    }

    private static func target(of plan: ServicePlan, configDir: URL) -> (url: URL, isUserFile: Bool)? {
        let userFile = configDir.appendingPathComponent("settings.json")
        switch plan.scope {
        case "user":
            guard plan.target == userFile.path || plan.target == userFile.resolvingSymlinksInPath().path else { return nil }
            return (userFile, true)
        case "local":
            let url = URL(fileURLWithPath: plan.target)
            guard plan.target.hasPrefix("/"), url.standardizedFileURL.path == plan.target,
                  plan.target.hasSuffix("/.claude/settings.local.json")
            else { return nil }
            return (url, false)
        default:
            return nil
        }
    }

    private static func allows(_ change: SettingsChange) -> Bool {
        switch change {
        case .set(let path, let value): return allowsSet(path, value)
        case .append(let path, let value): return allowsAppend(path, value)
        case .removeHook(let event, let command): return hookEvents.contains(event) && !command.isEmpty
        default: return false
        }
    }

    private static func allowsSet(_ path: [String], _ value: JSONValue) -> Bool {
        switch (path.count, path.first) {
        case (2, "env"):
            guard case .string(let text) = value else { return false }
            return envValues[path[1]] == text
        case (1, "includeGitInstructions"), (1, "autoMemoryEnabled"):
            return value == .bool(false)
        case (1, "disableClaudeAiConnectors"):
            return value == .bool(true)
        case (1, "skillListingBudgetFraction"):
            guard case .number(let text) = value, let fraction = Double(text) else { return false }
            return fraction > 0 && fraction <= 1
        case (1, "skillListingMaxDescChars"):
            guard case .number(let text) = value, let count = Int(text) else { return false }
            return count >= 0
        case (2, "skillOverrides"):
            guard matches(path[1], skillName), case .string(let mode) = value else { return false }
            return mode == "off" || mode == "name-only"
        case (2, "enabledPlugins"):
            return matches(path[1], pluginId) && value == .bool(false)
        default:
            return false
        }
    }

    private static func allowsAppend(_ path: [String], _ value: String) -> Bool {
        switch path {
        case ["permissions", "deny"]:
            return deniableTools.contains(value)
        case ["disabledMcpjsonServers"]:
            return !value.isEmpty && value.count <= 256
        case ["claudeMdExcludes"]:
            let url = URL(fileURLWithPath: value)
            return value.hasPrefix("/") && url.standardizedFileURL.path == value && !value.contains("\n")
        default:
            return false
        }
    }
}

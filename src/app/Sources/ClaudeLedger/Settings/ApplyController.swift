import AppKit
import WebKit

/// The one message the dashboard may post: which tip to apply, in which session, to which scope.
struct ApplyRequest: Equatable {
    let tipId: String
    let session: String
    let agent: String?
    let scope: String

    func with(scope: String) -> ApplyRequest {
        ApplyRequest(tipId: tipId, session: session, agent: agent, scope: scope)
    }

    private init(tipId: String, session: String, agent: String?, scope: String) {
        self.tipId = tipId
        self.session = session
        self.agent = agent
        self.scope = scope
    }

    private static let tipIdPattern = "^[A-Za-z0-9][A-Za-z0-9@._:-]{0,255}\\z"
    private static let allowedKeys: Set<String> = ["tipId", "session", "agent", "scope"]

    init?(body: Any) {
        guard let fields = body as? [String: Any], Set(fields.keys) == Self.allowedKeys,
              let tipId = fields["tipId"] as? String, tipId.range(of: Self.tipIdPattern, options: .regularExpression) != nil,
              let session = fields["session"] as? String,
              let scope = fields["scope"] as? String, scope == "user" || scope == "local"
        else { return nil }
        let agent = fields["agent"]
        guard agent is NSNull || agent is String else { return nil }
        self.tipId = tipId
        self.session = session
        self.agent = agent as? String
        self.scope = scope
    }

    var planPath: String {
        var items = ["session=\(Self.encode(session))"]
        if let agent { items.append("agent=\(Self.encode(agent))") }
        items.append("tip=\(Self.encode(tipId))")
        items.append("scope=\(scope)")
        return "/startup/tips/plan?" + items.joined(separator: "&")
    }

    private static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    private static func encode(_ text: String) -> String {
        text.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
    }
}

private let prefixedTipKinds = [
    "deny-tool", "skill-off", "skill-name-only", "plugin-off", "mcpjson-off", "hook-remove", "hook-plugin-off", "claude-md-exclude",
]

private let fixedTipIds: Set<String> = [
    "env-disable-web-fetch", "env-disable-cron", "env-disable-workflows", "env-disable-artifact", "env-disable-background-tasks",
    "simple-system-prompt", "attribution-header", "disable-cfc-prompt", "include-git-instructions", "skill-listing-budget",
    "skill-listing-desc-chars", "explore-plan-agents", "claude-ai-connectors", "mcp-description-length", "auto-memory", "hooks-disable-all",
]

/// The fixed part of a tip id, safe to log: ids embed skill, plugin and server names and path slugs after their prefix.
func tipKind(_ id: String) -> String {
    if fixedTipIds.contains(id) { return id }
    return prefixedTipKinds.first { id.hasPrefix($0 + "-") } ?? "unknown"
}

@MainActor
enum ChangeStore {
    static let supportDir = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/Claude Ledger", isDirectory: true)
    static let configDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".claude", isDirectory: true)
    static let journal = ChangeJournal(url: supportDir.appendingPathComponent("settings-changes.json"))
    static let writer = SettingsWriter(backupDir: supportDir.appendingPathComponent("settings-backups", isDirectory: true), journal: journal)

    static func reconcileAtLaunch() {
        if journal.recoveredFromCorruption { logger.error("settings change journal was corrupt and was set aside") }
        if journal.loadFailure != nil { logger.error("settings change journal is unreadable") }
        do {
            let flagged = try journal.reconcile()
            if !flagged.isEmpty { logger.error("\(flagged.count) settings changes need a look") }
        } catch {
            logger.error("settings change journal reconcile failed")
        }
    }
}

/// What the user chose in the confirm sheet: whether to apply, and which scope the popup ended on (nil when the sheet had no choice).
struct SheetDecision: ExpressibleByBooleanLiteral {
    let apply: Bool
    var scope: String?

    init(apply: Bool, scope: String? = nil) {
        self.apply = apply
        self.scope = scope
    }

    init(booleanLiteral value: Bool) {
        self.init(apply: value)
    }
}

/// Receives the dashboard's Apply message, fetches and validates the plan itself, confirms with the user, writes, and tells the page.
@MainActor
final class ApplyController: NSObject, WKScriptMessageHandler {
    static let handlerName = "ledgerApply"
    static let refreshScript = "window.ledgerTipsChanged?.()"

    weak var webView: WKWebView?
    var confirm: (ValidatedPlan) async -> SheetDecision
    var showMessage: (String) -> Void = { _ in }

    private let client: ServiceClient
    private let writer: SettingsWriter
    private let configDir: URL
    private var busy = false

    init(client: ServiceClient, writer: SettingsWriter, configDir: URL, confirm: @escaping (ValidatedPlan) async -> SheetDecision) {
        self.client = client
        self.writer = writer
        self.configDir = configDir
        self.confirm = confirm
    }

    static func live() -> ApplyController {
        let controller = ApplyController(client: ServiceClient(), writer: ChangeStore.writer, configDir: ChangeStore.configDir, confirm: { _ in false })
        controller.confirm = { [weak controller] plan in await ApplySheet.confirm(plan, on: controller?.webView?.window) }
        controller.showMessage = { [weak controller] text in ApplySheet.notify(text, on: controller?.webView?.window) }
        return controller
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let body = message.body
        let scheme = message.frameInfo.securityOrigin.protocol
        let isMainFrame = message.frameInfo.isMainFrame
        Task { await receive(body: body, scheme: scheme, isMainFrame: isMainFrame) }
    }

    func receive(body: Any, scheme: String, isMainFrame: Bool) async {
        guard scheme == "ledger", isMainFrame, !busy, let request = ApplyRequest(body: body) else { return }
        busy = true
        defer {
            busy = false
            refreshPage()
        }
        await run(request)
    }

    private func plan(for request: ApplyRequest) async -> ValidatedPlan? {
        let plan: ServicePlan
        do {
            plan = try JSONDecoder().decode(ServicePlan.self, from: try await client.get(request.planPath))
        } catch {
            logger.error("plan unavailable for tip kind \(tipKind(request.tipId), privacy: .public)")
            showMessage("Couldn't get the change plan from the service.")
            return nil
        }
        guard plan.tipId == request.tipId, plan.scope == request.scope,
              case .success(let valid) = PlanAllowlist.validate(plan, configDir: configDir)
        else {
            logger.error("plan refused for tip kind \(tipKind(request.tipId), privacy: .public)")
            showMessage("Claude Ledger doesn't apply this change.")
            return nil
        }
        do {
            return try valid.previewedFromFile()
        } catch {
            showMessage((error as? SettingsWriterError)?.userMessage ?? "Couldn't read the settings file.")
            return nil
        }
    }

    private func run(_ request: ApplyRequest) async {
        guard var valid = await plan(for: request) else { return }
        let decision = await confirm(valid)
        guard decision.apply else { return }
        if let chosen = decision.scope, chosen != valid.scope {
            guard valid.scopes.contains(chosen), var other = await plan(for: request.with(scope: chosen)) else { return }
            other.scopes = [chosen]
            guard await confirm(other).apply else { return }
            valid = other
        }
        do {
            try valid.requireStillPinned()
            let result = try writer.apply(valid.change, target: valid.pinnedFile ?? valid.target, expectedHash: valid.fileHash, allowSymlink: valid.allowSymlink)
            if result.journalStale { showMessage(SettingsWriterError.staleJournalMessage) }
        } catch SettingsWriterError.noChange {
            showMessage("Already set")
        } catch {
            logger.error("apply failed for tip kind \(tipKind(request.tipId), privacy: .public)")
            showMessage((error as? SettingsWriterError)?.userMessage ?? "Couldn't apply that change.")
            return
        }
    }

    private func refreshPage() {
        webView?.evaluateJavaScript(Self.refreshScript, completionHandler: nil)
    }
}

extension SettingsWriterError {
    static let staleJournalMessage = "The change was made, but the undo list may be out of date."

    var userMessage: String {
        switch self {
        case .symlinkRefused: "That settings file or its folder is a symlink, so it was left alone."
        case .hashMismatch: "The settings file changed since the plan was made. Nothing was written."
        case .invalidJSON: "The settings file isn't valid JSON, so it was left alone."
        case .noChange: "Already set"
        case .noInverse: "This change can't be undone."
        case .undoRefused(let current, let recorded):
            "Can't undo: the setting is now \(current.compact), but Claude Ledger set it to \(recorded.compact). Change it by hand if you still want it back."
        case .danglingSymlink: "The settings file is a symlink that points nowhere."
        case .undoUnavailable: "This change can't be undone any more."
        case .journalUnavailable: "The change record couldn't be read, so nothing was written."
        case .ioFailure(let operation, _):
            operation == "read" ? "Couldn't read the settings file. Check that Claude Ledger is allowed to read it." : "Couldn't write the settings file."
        }
    }
}

extension Optional where Wrapped == JSONValue {
    var compact: String { map { $0.compact } ?? "not set" }
}

extension JSONValue {
    var compact: String {
        let text: String
        switch self {
        case .null: text = "not set"
        case .bool(let flag): text = flag ? "true" : "false"
        case .number(let number): text = number
        case .string(let string): text = JSONValue.quote(string)
        case .array(let items): text = "[" + items.map(\.compact).joined(separator: ", ") + "]"
        case .object(let members): text = "{" + members.map { "\($0.key): \($0.value.compact)" }.joined(separator: ", ") + "}"
        }
        return text.capped()
    }
}

extension String {
    var hasControlCharacters: Bool {
        unicodeScalars.contains { $0.properties.generalCategory == .control }
    }

    func capped(at limit: Int = 300) -> String {
        count > limit ? String(prefix(limit)) + "..." : self
    }
}

extension ValidatedPlan {
    private var resolvedFile: URL {
        allowSymlink ? target.resolvingSymlinksInPath() : target
    }

    func requireStillPinned() throws {
        if let pinnedFile, pinnedFile != resolvedFile { throw SettingsWriterError.hashMismatch }
    }

    /// Replaces the service's before and after with values worked out here from the file's current bytes, which must still match the plan's hash.
    func previewedFromFile() throws -> ValidatedPlan {
        let file = resolvedFile
        let data = try SettingsWriter.readFile(atPath: file.path)
        guard data.map(SettingsWriter.sha256Hex) == fileHash else { throw SettingsWriterError.hashMismatch }
        let full = data.map { String(decoding: $0, as: UTF8.self) } ?? ""
        let text = full.hasPrefix("\u{FEFF}") ? String(full.unicodeScalars.dropFirst()) : full
        var copy = self
        copy.pinnedFile = file
        copy.before = nil
        copy.after = nil
        let path: [String]
        switch change {
        case .set(let keyPath, _), .append(let keyPath, _): path = keyPath
        default: return copy
        }
        do {
            if data != nil { copy.before = try JSONSplice.value(at: path, in: text) }
            copy.after = try JSONSplice.value(at: path, in: JSONSplice.apply(change, to: text))
        } catch {
            throw SettingsWriterError.invalidJSON
        }
        return copy
    }

    static let effectLine = "Takes effect in new sessions. If you just approved a permission in this project, check it's still there."
    static let gitLine = "This file isn't ignored by git; add it to .gitignore so it isn't committed."

    private static let localFileTail = "/.claude/settings.local.json"

    var otherFolder: String? {
        guard scope == "local", let cwd = sessionCwd, target.path.hasSuffix(Self.localFileTail) else { return nil }
        let projectRoot = String(target.path.dropLast(Self.localFileTail.count))
        if cwd == projectRoot || cwd.hasPrefix(projectRoot.hasSuffix("/") ? projectRoot : projectRoot + "/") { return nil }
        return "This file is in another folder (\(projectRoot)), not the one this session runs in."
    }

    var sheetText: String {
        var lines = ["File: \((pinnedFile ?? resolvedFile).path)"]
        switch change {
        case .removeHook(let event, let command):
            lines += ["Remove the \(event) hook:", JSONValue.quote(command).capped()]
        case .set(let path, let value):
            lines += ["Setting: \(path.joined(separator: "."))", "Before: \(before.compact)", "After: \((after ?? value).compact)"]
        case .append(let path, let value):
            lines += ["Setting: \(path.joined(separator: "."))", "Adds: \(value.hasControlCharacters ? JSONValue.quote(value) : value)"]
            lines += ["Before: \(before.compact)", "After: \(after.compact)"]
        default:
            break
        }
        if let saving, saving > 0, let tokens = Int(exactly: saving.rounded()) { lines.append("Saves about \(tokens) tokens at startup.") }
        if let otherFolder { lines.append(otherFolder) }
        if let warning { lines.append(warning.capped()) }
        lines.append(Self.effectLine)
        if gitignored == false { lines.append(Self.gitLine) }
        return lines.joined(separator: "\n")
    }
}

@MainActor
enum ApplySheet {
    static func makeAlert(_ plan: ValidatedPlan) -> (alert: NSAlert, scopePopup: NSPopUpButton?) {
        let alert = NSAlert()
        alert.messageText = "Apply this change?"
        alert.informativeText = plan.sheetText
        var popup: NSPopUpButton?
        if plan.scopes.contains("user"), plan.scopes.contains("local") {
            let choice = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 260, height: 26), pullsDown: false)
            choice.addItems(withTitles: ["Your user settings", "This project only"])
            choice.selectItem(at: plan.scope == "local" ? 1 : 0)
            alert.accessoryView = choice
            popup = choice
        }
        alert.addButton(withTitle: "Apply")
        alert.addButton(withTitle: "Cancel")
        return (alert, popup)
    }

    static func confirm(_ plan: ValidatedPlan, on window: NSWindow?) async -> SheetDecision {
        let (alert, popup) = makeAlert(plan)
        let applied: Bool
        if let window {
            applied = await withCheckedContinuation { continuation in
                alert.beginSheetModal(for: window) { continuation.resume(returning: $0 == .alertFirstButtonReturn) }
            }
        } else {
            applied = alert.runModal() == .alertFirstButtonReturn
        }
        return SheetDecision(apply: applied, scope: popup.map { $0.indexOfSelectedItem == 1 ? "local" : "user" })
    }

    static func notify(_ text: String, on window: NSWindow?) {
        let alert = NSAlert()
        alert.messageText = text
        alert.addButton(withTitle: "OK")
        if let window { Task { _ = await alert.beginSheetModal(for: window) } } else { alert.runModal() }
    }
}

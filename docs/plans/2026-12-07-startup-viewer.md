# Startup Text Viewer and Trim Tips Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the text of every counted startup piece on the Startup page, and next to each row the Claude Code settings that remove it, with their state and a one-click Apply (native confirm, backup, undo) done by the Swift app.

**Architecture:** The Bun service gets three read-only endpoints: `/startup/output` (piece text rebuilt from the transcript on request), `/startup/tips` (tips plus their state from the settings files), and `/startup/tips/plan` (the exact change for one tip). The web page renders text and tips and posts `{tipId, session, agent, scope}` to a `WKScriptMessageHandler`. The Swift app fetches the plan itself, validates it against a compiled allowlist, confirms in a native sheet, and writes with a text-preserving JSON editor, a backup and a crash-safe undo journal.

**Tech Stack:** Bun + TypeScript (service, `bun test`), plain TS web page with happy-dom tests, Swift 6 tools / Swift 5 mode, XCTest, AppKit + WebKit.

**Spec:** `docs/specs/2026-12-07-startup-text-and-trim-design.md`

## Global Constraints

- The service never writes the user's config. All writes happen in the signed Swift app. The `ledger://` scheme handler keeps forwarding only `GET`.
- Block text is never written to `ledger.db`, the log, or any cache. Responses carrying text use `cache-control: no-store` (the existing `reply` helper sets it).
- Log lines carry no paths, project names, session ids, block text or hook commands. A refused plan is logged by tip id only.
- Settings files are read for an allowlist of keys only; inside `env`, only the variable names tips refer to. Everything else is dropped as soon as the file is parsed.
- Tests and agents never read or write the real `~/.claude`. Every function touching settings takes its config dir (and managed-settings path) as a parameter; tests use `mkdtempSync(join(tmpdir(), "ql-..."))`.
- Fixtures are synthesized. Never copy real transcript text.
- Pieces held back from counting (prompt or subagent task, environment section, git status, earlier messages) never appear in `/startup/output`.
- Tips are labeled "checked against Claude Code 2.1.337" (`verifiedVersion: "2.1.337"`).
- No tip for Bash, Read, Edit or Write. `disableAllHooks` and shared project `settings.json` changes never get an Apply button.
- Writable targets: the user settings file (`<configDir>/settings.json`, symlink resolved) and `<project root>/.claude/settings.local.json` (refused if the `.claude` folder or the file is a symlink).
- Project root: first `worktree <path>` line of `git -C <cwd> worktree list --porcelain`; on failure or outside a repo, the cwd.
- Backups: `~/Library/Application Support/Claude Ledger/settings-backups/` (dir `0700`, files `0600`), keep last 20 per settings file. Undo record: `~/Library/Application Support/Claude Ledger/settings-changes.json` (`0600`), last 100 entries, done entries compacted (no file images).
- No inline comments, banner comments, or commented-out code. Do not disable lint rules. Conventional Commits.
- Checks: `pnpm check` and `pnpm test` from the repo root; `swift build --package-path src/app` and `swift test --package-path src/app`.
- Agents never run: sfltool, sudo, launchctl, Keychain-modifying `security`, SMAppService register/unregister, `claude auth login/logout`, gh, git push; never read the OAuth token or real transcripts under `~/.claude/projects`; never run the installed app or install/sign scripts.

## Review Focus

1. A session whose transcript was deleted or rotated: `/startup/output` returns 200 `{reason: "transcript-missing"}` and the page says "This session's log is no longer on disk." (Task 1.)
2. A settings file that is not valid JSON, or is empty: the reader reports `invalid` for that file and tips still render; the writer refuses. (Tasks 3, 7.)
3. A settings file Claude Code rewrote between the sheet opening and Apply: hash mismatch, nothing written, sheet says to retry. (Task 7.)
4. A hook whose output appears twice with the same text (same hook in two settings files): the tip lists both files and says the row only goes away when every copy is removed. (Tasks 2, 4.)
5. A subagent breakdown (`agent` param set): output, tips and plan all use the subagent transcript, and `SubagentStart` hooks match. (Tasks 1, 2, 4.)

---

### Task 1: `/startup/output` endpoint

**Files:**
- Create: `src/service/src/startup/output.ts`
- Modify: `src/service/src/api.ts` (routes table near L329-333; add a body function next to `breakdownBody` L264)
- Test: `src/service/test/startup-output.test.ts`

**Interfaces:**
- Consumes: `readHead`, `rebuildFirstRequest` (`request.ts`), `extractPieces`, `asLoadedFor` (`pieces.ts`), `classifyEntries`, `splitListing`, `listingGroups` (`listing.ts`), `loadProfile` (`profile.ts`), the transcript lookup `BreakdownJobs.plan` already uses (`startup_profiles.file`).
- Produces:
  - `type OutputPiece = { group: Group; label: string; hash: string | null; text: string; stale: boolean }`
  - `type OutputResult = { pieces: OutputPiece[] } | { reason: "transcript-missing" | "no-request" | "unknown-session" }`
  - `startupOutput(ledger: Ledger, sessionId: string, agentId: string | null, home: string): Promise<OutputResult>`
  - Route `GET /startup/output?session=<id>[&agent=<id>]` → 200 with `OutputResult`, 400 `{error: "session is required"}` without `session`.

Pieces come back in send order: system blocks, tools, then message pieces. Tool definitions are `JSON.stringify(payload, null, 2)`. Listing pieces are additionally emitted per source as `{group: "Listings", label: <the same label the breakdown's listing rows use>, hash: null, text: ListingGroup.text}` right after their listing piece so every breakdown row has text. `stale` is true when a piece's hash is not in the stored profile. Text is never kept after the response.

- [ ] **Step 1: Write the failing tests** in `startup-output.test.ts`, reusing the ingest helpers pattern from `startup-breakdown.test.ts:45-72` with fixture `test/fixtures/startup/session.jsonl`:
  - `returns every counted piece in send order`: groups of returned pieces (excluding per-source listing rows) equal the stored profile's piece groups in order, and each `hash` equals the stored hash.
  - `never returns held-back sections`: a synthesized fixture copy whose prompt, environment and git status contain `MARKER_PROMPT_7f3`, `MARKER_ENV_7f3`, `MARKER_GIT_7f3`; `JSON.stringify(result)` contains none of them.
  - `pretty-prints tool definitions`: a tool piece's text contains `"\n  "`.
  - `reports a missing transcript`: delete the file after profiling → `{reason: "transcript-missing"}`.
  - `marks pieces whose hash changed as stale`: edit one system block in the transcript after profiling → that piece has `stale: true`.
  - `serves a subagent's own pieces` with `subagent.jsonl` and its agent id.
  - In `api.test.ts` (use `rig` at L437): `GET /startup/output` without session → 400; with session → 200 and `cache-control: no-store`.
- [ ] **Step 2: Run** `pnpm test -- startup-output api` from the repo root. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `startupOutput` and the route.
- [ ] **Step 4: Run** `pnpm test && pnpm check`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(service): serve startup piece text on request`

### Task 2: Hook sources from transcript records

**Files:**
- Create: `src/service/src/startup/hooks.ts`
- Test: `src/service/test/startup-hooks.test.ts`, fixture `test/fixtures/startup/hooks.jsonl` (synthesized)

**Interfaces:**
- Produces:
  - `type HookRecord = { event: string; hookName: string; command: string; content: string }`
  - `readHookRecords(file: string, subagent: boolean): Promise<HookRecord[]>`: attachment records (`type: "attachment"`, `attachment.type` in `hook_success`, `hook_additional_context`) whose `hookEvent` is `SessionStart` (or `SubagentStart` when `subagent`), from the head of the file (`HEAD_MAX_BYTES`), in file order. Records with no `command` get `command: ""`.
  - `matchHooks(pieces: OutputPiece[], records: HookRecord[]): Map<string, HookRecord>`: keyed by piece label, for pieces with `group === "Hook output"`. Match on `content.trim() === piece text.trim()`; for equal contents, pair in order. Unmatched pieces are absent from the map.
  - `pluginOf(command: string, home: string): string | null`: when the command contains `<home>/.claude/plugins/cache/<marketplace>/<plugin>/`, returns `"<plugin>@<marketplace>"`.

The hook command never reaches a log line or `ledger.db`.

- [ ] **Step 1: Write failing tests**: `reads SessionStart hook records in order`, `ignores other events and non-hook attachments`, `uses SubagentStart for subagents`, `matches hook pieces by content`, `pairs equal contents in order`, `leaves a piece unmatched when no record has its text`, `finds the plugin from its cache path`, `returns null for a command outside the plugin cache`.
- [ ] **Step 2: Run** `pnpm test -- startup-hooks`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm test && pnpm check`. Expected: pass.
- [ ] **Step 5: Commit** `feat(service): trace hook output to its command`

### Task 3: Settings reader

**Files:**
- Create: `src/service/src/startup/settings.ts`
- Test: `src/service/test/startup-settings.test.ts`

**Interfaces:**
- Produces:
  - `type Scope = "managed" | "local" | "project" | "user"` (precedence order, highest first)
  - `type SettingsFile = { scope: Scope; path: string; state: "ok" | "missing" | "invalid"; symlink: boolean; values: Record<string, unknown> }` where `values` holds only allowlisted key paths flattened with `.` (`"permissions.deny"`, `"env.CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT"`, `"skillOverrides.<name>"`, `"enabledPlugins.<id>"`) plus `"hooks"` reduced to `{event, matcher, command}[]`.
  - `TIP_KEYS: readonly string[]` (exact keys and `prefix.*` patterns; owned here, extended only by Task 4's table).
  - `projectRoot(cwd: string): Promise<string>` (rule in Global Constraints; runs `git` with `Bun.spawn`, 2 s timeout).
  - `readSettings(paths: { configDir: string; root: string; managedPath: string }): Promise<SettingsFile[]>` (order: managed, local, project, user).
  - `effective(files: SettingsFile[], key: string): { value: unknown; scope: Scope } | null` (scalar: highest-precedence file that sets it).
  - `hasEntry(files: SettingsFile[], key: string, entry: string): Scope[]` (arrays merge: every scope containing the entry).
  - `sha256Hex(bytes: Uint8Array): string` for plan hashes.

- [ ] **Step 1: Write failing tests** (temp dirs only):
  - `keeps only allowlisted keys`: a user file with `env: {ANTHROPIC_API_KEY: "sk-SECRET_9q", CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: "1"}` and `apiKeyHelper: "x"` → `JSON.stringify(files)` lacks `sk-SECRET_9q` and `apiKeyHelper`, has the simple-prompt var.
  - `applies precedence managed > local > project > user` for a scalar set in user and local.
  - `merges arrays across files` for `permissions.deny`.
  - `reports invalid JSON without throwing` and `reports a missing file`.
  - `flags a symlinked settings file`.
  - `reduces hooks to event, matcher and command`.
  - `resolves the main checkout from a worktree and a subfolder`: `git init` a temp repo, commit, `git worktree add`, call from `<wt>/sub` → main checkout path. `falls back to cwd outside a repo`.
- [ ] **Step 2: Run** `pnpm test -- startup-settings`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm test && pnpm check`. Expected: pass.
- [ ] **Step 5: Commit** `feat(service): read Claude Code settings for allowlisted keys`

### Task 4: Tip catalog, `/startup/tips` and `/startup/tips/plan`

**Files:**
- Create: `src/service/src/startup/tips.ts`, `src/service/src/startup/plan.ts`
- Modify: `src/service/src/api.ts` (routes), `src/service/src/main.ts` (pass `configDir`, `managedPath` = `/Library/Application Support/ClaudeCode/managed-settings.json` into `apiHandler` deps)
- Test: `src/service/test/startup-tips.test.ts`, `src/service/test/startup-plan.test.ts`

**Interfaces:**
- Consumes: Tasks 1-3.
- Produces:
  - `type TipChange = { op: "set"; keyPath: string[]; value: unknown } | { op: "append"; keyPath: string[]; value: string } | { op: "removeHook"; event: string; command: string } | { op: "info" }`
  - `type Tip = { id: string; title: string; removes: string; warning?: string; docUrl: string; verifiedVersion: "2.1.337"; scopes: ("user" | "local")[] }` plus a matcher the builder chooses (Spec "Left to the builder").
  - `type TipView = Tip & { rows: string[]; state: "not-set" | "set" | "overridden" | "set-after-session" | "admin"; saving: number | null; apply: boolean; locations?: { scope: Scope; applicable: boolean }[] }` (`rows` are output labels).
  - `tipsFor(input: { pieces: OutputPiece[]; hooks: Map<string, HookRecord>; files: SettingsFile[]; tokens: Map<string, number>; home: string; sessionStart: string }): TipView[]`
  - `type Plan = { tipId: string; scope: "user" | "local"; target: string; change: Exclude<TipChange, { op: "info" }>; fileHash: string | null; before: unknown; after: unknown; saving: number | null; warning?: string; gitignored?: boolean }`
  - `planFor(input: Parameters<typeof tipsFor>[0] & { tipId: string; scope: "user" | "local"; configDir: string; root: string }): Promise<Plan | { error: string; status: 400 | 404 }>`.
  - `tokens` comes from `BreakdownJobs.get` when its result is `done` (piece hash → tokens); otherwise an empty map, and every `saving` is `null`. The tips route never starts a count job.
  - Routes: `GET /startup/tips?session=&agent=` → `{tips: TipView[]}`; `GET /startup/tips/plan?session=&agent=&tip=&scope=user|local` → `Plan` or 400/404 `{error}`.

The catalog is the spec's table (section 3) verbatim, one entry per row, ids kebab-case (`deny-tool-<Name>`, `env-disable-web-fetch`, `include-git-instructions`, `simple-system-prompt`, `attribution-header`, `disable-cfc-prompt`, `skill-listing-budget`, `skill-listing-desc-chars`, `skill-off-<name>`, `skill-name-only-<name>`, `plugin-off-<id>`, `explore-plan-agents`, `mcpjson-off-<server>`, `claude-ai-connectors`, `mcp-description-length`, `claude-md-exclude`, `auto-memory`, `hook-remove`, `hook-plugin-off`, `hooks-disable-all`). `claude-md-exclude` ships as `op: "info"` unless the builder confirms the accepted path form in `agent-skills:working-with-claude-code` memory docs; record which in the task report. Savings: sum of matched rows' tokens for whole-row tips; `null` for partial (system prompt pieces, per-skill). Overlapping tips are not summed. State rules: spec section 7 "State for arrays and scalars" and "Old sessions"; `admin` when only managed sets it. `apply` is false for `info`, `disableAllHooks`, a hook found only in project `settings.json`, symlinked project targets, and `invalid` target files. `gitignored` is set when the local target doesn't exist and `git check-ignore -q` exits non-zero.

- [ ] **Step 1: Write failing tests** (`startup-tips.test.ts`): `offers no tip for Bash, Read, Edit or Write`; `marks a deny already present as set`; `marks a scalar overridden by a higher file`; `marks set-after-session when the row exists but the tip is set`; `offers plugin-off for a plugin hook`; `offers hook-remove with both locations when the same command is in user and local`; `has no Apply for a hook only in project settings.json`; `has no Apply for disableAllHooks`; `sums whole-row savings and gives null for per-skill`; every tip has `verifiedVersion === "2.1.337"` and an `https://code.claude.com/docs/` URL.
- [ ] **Step 2: Write failing tests** (`startup-plan.test.ts`): plan for `deny-tool-WebFetch` user scope has `target` = `<configDir>/settings.json`, `change = {op:"append", keyPath:["permissions","deny"], value:"WebFetch"}`, `fileHash` = sha256 of the file bytes; `fileHash` null when the file is missing; local scope target is `<main checkout>/.claude/settings.local.json` for a worktree session; plan for an `info` tip → 400; unknown tip → 404; `gitignored: false` reported for a new local file in an un-ignoring repo. API: `/startup/tips` and `/startup/tips/plan` 400 without `session`.
- [ ] **Step 3: Run** `pnpm test -- startup-tips startup-plan`. Expected: FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** `pnpm test && pnpm check`. Expected: pass.
- [ ] **Step 6: Commit** `feat(service): trim tips with settings state and change plans`

### Task 5: Web viewer for piece text

**Files:**
- Create: `src/service/web/src/output-view.ts`
- Modify: `src/service/web/src/breakdown-view.ts` (rows in `groupCard` L77-86 and `listingsCard` L46-75; `mountPane` L149), `src/service/web/src/api.ts` (types), page CSS
- Test: `src/service/test/web-output-view.test.ts` (happy-dom setup as in `web-dom.test.ts:39-54`)

**Interfaces:**
- Consumes: `GET api/startup/output` via `getJson` (`web/src/api.ts:26`).
- Produces: `mountOutput(host: HTMLElement, session: string, agent: string | null): { toggleRow(label: string): void; showAll(): void }`; one fetch per selected session/agent, cached until the selection changes; not fetched until the user opens a row or "Show all text".

Each breakdown row gets a disclosure button (`aria-expanded`). Opening it shows the piece text under the row in a `<pre>` filled with `textContent`. "Show all text" opens one scrolling view: for each piece, a header with group, label and token count, then the full untruncated text. A `stale` piece shows "This text changed since the session was profiled." A `reason: "transcript-missing"` response shows "This session's log is no longer on disk." Styling follows the existing page (`hallmark` rules).

- [ ] **Step 1: Write failing tests**: `inserts text as text, not HTML` (a piece text `<img src=x onerror=alert(1)>` yields no `img` element and identical `textContent`); `fetches once per session across rows`; `does not fetch until a row opens`; `shows the missing-log message`; `show all lists pieces in send order with headers`; `marks stale pieces`.
- [ ] **Step 2: Run** `pnpm test -- web-output-view`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm test && pnpm check && pnpm --filter quota-ledger build:web`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): show each startup piece's text`

### Task 6: Web tips and Apply hand-off

**Files:**
- Create: `src/service/web/src/tips-view.ts`
- Modify: `src/service/web/src/breakdown-view.ts`, `src/service/web/src/api.ts`
- Test: `src/service/test/web-tips-view.test.ts`

**Interfaces:**
- Consumes: `GET api/startup/tips`.
- Produces: `mountTips(host: HTMLElement, session: string, agent: string | null): { refresh(): Promise<void> }`; `window.ledgerTipsChanged = () => refresh()` is set while mounted (the app calls it after Apply or Undo).

Each row lists its tips: title, what it removes, saving ("saves N tokens in this session", or "part of this row" when `null`), warning, state text ("Not set", "Already set", "Overridden by <scope> settings", "Set after this session started; new sessions won't have this row.", "Set by your admin"), the docs link, and "checked against Claude Code 2.1.337". When `apply` is true, an Apply button posts `{tipId, session, agent, scope}` with `window.webkit?.messageHandlers?.ledgerApply?.postMessage(...)` (scope: `"user"` unless the tip only offers `"local"`). Without the handler (browser dev page), the button is hidden. The page sends no paths or values.

- [ ] **Step 1: Write failing tests**: `renders state text for each state`; `posts only tipId, session, agent and scope on Apply` (stub `window.webkit.messageHandlers.ledgerApply.postMessage`, assert the exact object keys); `hides Apply without the native handler`; `hides Apply when apply is false`; `refreshes when ledgerTipsChanged is called`; `shows "part of this row" for a null saving`.
- [ ] **Step 2: Run** `pnpm test -- web-tips-view`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm test && pnpm check && pnpm --filter quota-ledger build:web`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): list trim tips with their state`

### Task 7: Swift settings writer (pure file operations)

**Files:**
- Create: `src/app/Sources/ClaudeLedger/Settings/JSONSplice.swift`, `src/app/Sources/ClaudeLedger/Settings/SettingsWriter.swift`, `src/app/Sources/ClaudeLedger/Settings/ChangeJournal.swift`
- Test: `src/app/Tests/ClaudeLedgerTests/JSONSpliceTests.swift`, `SettingsWriterTests.swift`, `ChangeJournalTests.swift`

**Interfaces:**
- Produces:
  - `enum SettingsChange: Codable, Equatable { case set(keyPath: [String], value: JSONValue); case append(keyPath: [String], value: String); case removeHook(event: String, command: String) }` and `indirect enum JSONValue: Codable, Equatable` (null, bool, number, string, array, object with ordered keys).
  - `enum JSONSplice { static func apply(_ change: SettingsChange, to text: String) throws -> String; static func inverse(of change: SettingsChange, in text: String) throws -> SettingsChange? }`: edits only the bytes of the affected value or entry. `set` creates missing intermediate objects at the end of their parent, using two-space indentation. `append` adds once. `removeHook` removes the single handler whose `command` matches exactly in `hooks.<event>[*].hooks[*]`, and the matcher group if it becomes empty. It throws `.noMatch` or `.ambiguous` otherwise. Empty or missing file is treated as `{}`. Undo of `removeHook` uses a separate `restoreHook(event:matcher:entry:)` case returned by `inverse`.
  - `struct SettingsWriter { init(backupDir: URL, journal: ChangeJournal, fileManager: FileManager = .default); func apply(_ change: SettingsChange, target: URL, expectedHash: String?, allowSymlink: Bool) throws -> JournalEntry; func undo(_ entry: JournalEntry) throws }`
  - `final class ChangeJournal { init(url: URL); func begin(_ e: PendingEntry) throws; func finish(id: UUID) throws; func reconcile() throws -> [JournalEntry]; var entries: [JournalEntry] { get } }`

Write sequence (spec 5 and 7): resolve the target (for `allowSymlink` follow the link; otherwise refuse if the file or its parent folder is a symlink) → read bytes, refuse invalid JSON → compare `sha256` with `expectedHash` (nil means the file must not exist) → backup `0600` (prune to 20 per target) → `journal.begin` with before and after images → write a temp file `0600` beside the resolved target, re-read the target and re-check the hash, `rename` → keep the original file mode → `journal.finish` compacts the entry (drops images) and keeps the last 100. `reconcile()` follows spec section 7 "Crash-safe undo". `undo` refuses with the current and recorded values when the key's current value isn't the recorded new value.

- [ ] **Step 1: Write failing tests** (all in `FileManager.default.temporaryDirectory` subdirs):
  - JSONSplice: `testSetLeavesOtherBytesUnchanged` (a fixture with odd spacing and key order; the diff outside the edited key is empty), `testSetCreatesNestedObject`, `testAppendAddsOnce`, `testRemoveHookRemovesOnlyThatHandler`, `testRemoveHookDropsEmptyMatcherGroup`, `testRemoveHookRefusesAmbiguousMatch`, `testInverseRoundTrips` for every case, `testEmptyFileIsTreatedAsEmptyObject`.
  - SettingsWriter: `testRefusesOnHashMismatch`, `testRefusesInvalidJSON`, `testWritesThroughUserSymlinkAndKeepsTheLink`, `testRefusesSymlinkedProjectFile`, `testRefusesSymlinkedProjectFolder`, `testCreatesMissingLocalFileAndFolder`, `testBackupIsOwnerOnlyAndPrunedTo20`, `testKeepsOriginalFileMode`, `testUndoRestoresOneKeyAndKeepsLaterEdits`, `testUndoRefusesWhenValueChanged`.
  - ChangeJournal: `testReconcileMarksDoneWhenFileMatchesAfter`, `testReconcileDropsWhenFileMatchesBefore`, `testReconcileFlagsOtherwise`, `testFinishCompactsAndKeeps100`, `testJournalFileIsOwnerOnly`.
- [ ] **Step 2: Run** `swift test --package-path src/app --filter 'JSONSplice|SettingsWriter|ChangeJournal'`. Expected: FAIL (types missing).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `swift build --package-path src/app && swift test --package-path src/app`. Expected: pass.
- [ ] **Step 5: Commit** `feat(app): text-preserving settings writer with backup and undo`

### Task 8: Swift Apply flow and undo list

**Files:**
- Create: `src/app/Sources/ClaudeLedger/Settings/ApplyController.swift`, `src/app/Sources/ClaudeLedger/Settings/PlanAllowlist.swift`
- Modify: `src/app/Sources/ClaudeLedger/Dashboard/DashboardWindow.swift` (`makeWindow` L30: register the `ledgerApply` handler on the `WKUserContentController`), `src/app/Sources/ClaudeLedger/SettingsView.swift` (an "Undo settings changes" section)
- Test: `src/app/Tests/ClaudeLedgerTests/PlanAllowlistTests.swift`, `ApplyControllerTests.swift`, `DashboardTests.swift`

**Interfaces:**
- Consumes: `ServiceClient.get(_:)` (`ServiceClient.swift:61`), Task 7 types, the service `Plan` JSON from Task 4.
- Produces:
  - `struct PlanAllowlist { static func validate(_ plan: ServicePlan, configDir: URL) -> Result<ValidatedPlan, PlanRejection> }`. Allowed: `permissions.deny` append of a tool name from a fixed set (the catalog's tools minus Bash, Read, Edit, Write); `env.<NAME>` set for the catalog's env names to their catalog values (strings); `includeGitInstructions` false; `skillListingBudgetFraction` number in (0, 1]; `skillListingMaxDescChars` integer ≥ 0; `skillOverrides.<name>` in `"off"`/`"name-only"` with name matching `^[A-Za-z0-9:_-]{1,128}$`; `enabledPlugins.<id>` false with id matching `^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$`; `disabledMcpjsonServers` append; `claudeMdExcludes` append of an absolute path; `autoMemoryEnabled` false; `removeHook` for events `SessionStart`/`SubagentStart`. Targets: exactly `<configDir>/settings.json`, or a path ending in `/.claude/settings.local.json` that is absolute and standardized (no `..`).
  - `@MainActor final class ApplyController: NSObject, WKScriptMessageHandler` with `init(client: ServiceClient, writer: SettingsWriter, configDir: URL, confirm: @escaping (ValidatedPlan) async -> Bool)`; ignores messages while a sheet is open; on success calls `webView.evaluateJavaScript("window.ledgerTipsChanged?.()")`. The message body is checked for exactly the keys `tipId`, `session`, `agent`, `scope` (strings, `agent` may be null); anything else is ignored.

The default `confirm` shows a modal `NSAlert` sheet on the dashboard window: file path (resolved), before/after of the affected key or hook entry, saving, warning, "Takes effect in new sessions. If you just approved a permission in this project, check it's still there.", and when `gitignored == false` "This file isn't ignored by git; add it to .gitignore so it isn't committed." Buttons Apply (default) and Cancel. A refused plan is logged by tip id only. `ChangeJournal.reconcile()` runs at app launch. The Settings window lists journal entries newest first with an Undo button each and the "needs a look" ones flagged.

- [ ] **Step 1: Write failing tests**: `testRejectsTargetOutsideAllowedFiles`, `testRejectsDenyOfBash`, `testRejectsUnknownEnvName`, `testRejectsPluginIdWithSlash`, `testAcceptsEachCatalogShape` (one fixture plan per allowed shape); ApplyController with a fake client and `confirm` stub: `testIgnoresMessageWithExtraKeys`, `testDoesNotWriteWhenCancelled`, `testWritesAndNotifiesPageWhenApplied`, `testIgnoresSecondMessageWhileSheetOpen`; `DashboardTests`: `testDashboardRegistersLedgerApplyHandler`, and the existing `testNavigationStaysOnLedgerScheme` still passes.
- [ ] **Step 2: Run** `swift test --package-path src/app --filter 'PlanAllowlist|ApplyController|Dashboard'`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `swift build --package-path src/app && swift test --package-path src/app`. Expected: pass.
- [ ] **Step 5: Commit** `feat(app): confirm and apply trim tips from the dashboard`

### Task 9: Privacy page and docs

**Files:**
- Modify: `PRIVACY.md` and `src/app/Resources/PRIVACY.md` (identical), user docs page for the Startup tab if one exists under `docs/` (find with `rg -l "Startup" docs`)
- Test: `src/service/test/privacy-copies.test.ts` (create if no such check exists): the two PRIVACY.md files are byte-identical.

Changes (spec section 6 and 7): "Files it reads" gains the four settings paths, read for named keys only, and that the git command `git worktree list --porcelain` runs in the session's folder. A new "Files it changes" section: the user settings file and the project's `.claude/settings.local.json`, only when you click Apply; backups (full copies, may include anything else in the file, `0700`/`0600`, last 20 kept, folder path so you can delete it); the undo record (last 100, removed hook entries kept for undo). The viewer line: it re-reads the session's log when you ask, shows the text, and keeps none of it. Run `no-ai-slop` (edit mode) then `humanizer` on the new prose before committing.

- [ ] **Step 1: Write the failing identical-copies test** (if absent) and run `pnpm test -- privacy-copies` after editing only one copy. Expected: FAIL.
- [ ] **Step 2: Edit both copies.**
- [ ] **Step 3: Run** `pnpm test && pnpm check && pnpm docs:build`. Expected: pass.
- [ ] **Step 4: Commit** `docs: privacy page covers settings reads and changes`

### Task 10: Live check (controller only)

After merge and the notarized install: open the Startup page for the reference session, open every row and "Show all text", and confirm each piece's text is present and its token counts match the breakdown. Compare tip states against a copy of the settings files in a temp config dir by running the service's `readSettings` on that copy (never writing the real files). Apply one tip against a temp `CLAUDE_CONFIG_DIR`-style test target through the Swift test harness, not Joe's real settings.

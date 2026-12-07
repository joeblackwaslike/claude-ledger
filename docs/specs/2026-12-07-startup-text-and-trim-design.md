# Startup page: show the text, and how to trim it

Status: approved 2026-12-07; implemented.

## Why

The Startup page says how many tokens each piece of a session's startup costs, but not what the piece says. Joe was trimming his own hooks and had to dig the injected text out of transcripts by hand. A row labeled "SessionStart:startup hook 3" with a token count didn't tell him much; reading the injected text showed him how much of it there was. Since the app already rebuilds each session's first request to count it, it can show that text too, every piece on one page in the order Claude Code sent it.

Most pieces can also be shrunk from Claude Code's own settings: denying a tool removes its definition, `includeGitInstructions: false` drops part of the system prompt, `skillOverrides` hides a skill. People don't know these exist. The page should say, next to each row, what removes it, whether it's already set, and offer to make the change for you.

## Decisions Joe made

- **The viewer covers all six groups:** hook output, instruction files, listings (skill, agent, deferred tool), other context (MCP notes), tool definitions, and the system prompt.
- **Each row gets trim tips:** the setting that removes or shrinks it, with a link to the Claude Code docs page.
- **Tips know your setup.** The app reads your Claude Code settings files so a tip can say "already set" or "overridden by another file".
- **One-click fixes.** The app can make the settings change for you. Joe's standing rule is that the app never changes anything without approval, so every change goes through a confirmation dialog that shows the exact edit, and nothing is written until he clicks Apply.
- **Hooks and skills can be turned off from the page.** If a hook or skill costs a lot, the row offers to disable it. The app still never edits the hook script or the skill file itself.
- **The endpoint is called `/startup/output`.**
- **`gh skill list` was considered and not used.** Joe noticed it lists installed skills with where each came from. On this Mac (gh 2.102.0, where the command is marked preview) it found 20 of the 360 skill folders in `~/.claude/skills`; the 340 it missed are symlinks. It found no plugin skills and no built-in ones. The session's own skill listing, which the app already parses by source, is the record of what actually loaded, and it doesn't require gh to be installed.

## Approaches considered

1. Tips only. The app shows each setting and a doc link, and never opens a settings file. The safest option, but people have to work out the edit themselves.
2. Tips that read your settings. Adds "already set" and precedence, at the cost of reading files that can hold secrets (Joe's `settings.json` held a plaintext login token until recently).
3. One-click fixes. Adds writing, the riskiest part.

Joe picked 2 and 3.

## Goals

1. On the Startup page, each breakdown row can show its text. A "Show all text" view lists every counted piece of the selected session or subagent in the order it was sent, with its group, label and token count above each piece.
2. Each row shows the trim tips that apply to it, each with the setting, what it removes, the tokens it would save in this session when that can be measured, a doc link, and the Claude Code version it was checked against.
3. Each tip shows its state in your settings: not set, already set, or set but overridden by a file with higher precedence.
4. A tip that is a plain settings change has an Apply button. Apply opens a native dialog naming the file and showing the exact before and after. Only a click on Apply writes, and any change made this way can be undone from the app.

## Non-goals

- Editing the contents of instruction files, hook scripts, or skill files. The app can turn a hook or skill off (see the tip table), but changing what one says is up to you.
- CLI-flag tips (`--bare`, `--system-prompt`). They apply to one run and can't be saved in settings.
- Reading or writing `~/.claude.json`. It holds account data, and Claude Code rewrites it constantly. MCP tips for servers configured there point to `/mcp`.
- Writing managed (admin) settings or the shared project `.claude/settings.json`, which is usually committed and would change teammates' setup.
- Exporting or copying the text out of the app beyond normal text selection.

## Anti-goals

- **A change you didn't approve.** No write happens without a click on Apply in the native dialog for that one change.
- **A corrupted settings file.** If a file isn't valid JSON, or changed between the dialog and the click, nothing is written.
- **Wrong advice.** A tip ships only when current Claude Code docs say it removes or shrinks startup text. A setting that only blocks calls, like a scoped `Bash(rm *)` deny, is not a tip.
- **Stored text.** Block text is never written to `ledger.db`, the log, or any cache. PRIVACY.md line 28 ("No block text") stays true.
- **Secrets leaking.** Settings files are read for an allowlist of keys. Everything else, including any token in an `env` block, is dropped as soon as the file is parsed and never logged, stored or shown.

## Constraints

- Existing privacy rules hold: the only network calls are the quota call and `count_tokens`, log lines carry no paths, project names, session ids or block text, and stored profiles hold hashes, labels and counts only.
- The dashboard's `ledger://` scheme handler forwards only `GET` to the service. That stays: the service never writes the user's config. All writes happen in the signed Swift app.
- Tests and agents never read or write Joe's real `~/.claude` settings. Code that touches settings takes its config directory as a parameter, and tests point it at a temp directory.
- Tips are a reviewed table in source, not fetched at runtime.

## Design

### 1. The output endpoint (service)

`GET /startup/output?session=<id>[&agent=<id>]` re-reads that transcript, rebuilds the first request with the existing `request.ts` code, runs `extractPieces`, and returns the counted pieces in send order: `{group, label, hash, text, stale, listing?}`. Token counts come from the breakdown, not from this response. Tool definitions return their JSON pretty-printed. Pieces held back from counting (the prompt or subagent task, the environment section, git status, earlier messages) are never in the response, and a test proves it with marker strings.

- The response carries `Cache-Control: no-store`, and the text is never logged or kept in memory after the response.
- If the transcript is gone, the endpoint returns a reason and the page says "This session's log is no longer on disk."
- If a piece's hash doesn't match the stored profile (the transcript changed since profiling), the piece is still shown with a note, and its count comes from the stored profile.

### 2. The viewer (web page)

- Each breakdown row gets a disclosure control. Opening it fetches the text (one fetch per session, shared by all rows) and shows it under the row in a monospaced block, inserted with `textContent`, never as HTML.
- "Show all text" opens one scrolling view of every piece in send order. Long pieces (the skill listing is about 110 KB) show in full, untruncated, and stay scrollable.
- Text isn't fetched until the user asks for it.

### 3. The tip catalog (service)

`src/service/src/startup/tip-catalog.ts` holds a table. Each tip has an id, which rows it applies to (a group, a label pattern, or a tool name), the change as data (settings key path and value, or `env` var and value), the scope it writes to, what it removes, a warning when it has side effects, the doc URL, and `verifiedVersion` (2.1.337 for the first set).

The first set, all doc-confirmed on 2026-12-07:

| Rows | Change | Notes |
|---|---|---|
| A tool definition | `permissions.deny` gets the bare tool name | No tip for Bash, Read, Edit or Write: Claude Code doesn't work without them. Agent's tip warns that it turns off all subagents. |
| WebFetch, Cron, Workflow, Artifact, background tasks | the matching `CLAUDE_CODE_DISABLE_*` env var | Alternative to the deny rule. |
| System prompt | `includeGitInstructions: false` | Also removes the git status snapshot. Savings shown as "part of the system prompt"; the block isn't split. |
| System prompt | `env.CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT=1` | Newer models already get the short prompt; the tip says so. |
| System prompt | `env.CLAUDE_CODE_ATTRIBUTION_HEADER=0`, `env.CLAUDE_CODE_DISABLE_CFC_PROMPT=1` | Small. |
| Skill listing | `skillListingBudgetFraction`, `skillListingMaxDescChars` | Shrinks the whole listing. |
| One skill (from "Skill listing by source") | `skillOverrides.<name>: "off"` (disable) or `"name-only"` (keep it, drop its description) | Both get an Apply button. Not for plugin skills; their tip is to turn the plugin off. |
| A plugin's skills, agents, hooks or MCP | `enabledPlugins."<name>@<marketplace>": false` | Warns that the whole plugin goes, not only this row. |
| Agent listing | `env.CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS=1` | Built-in Explore and Plan only. |
| MCP server instructions, tool names | `disabledMcpjsonServers` (for `.mcp.json` servers) | Servers from `~/.claude.json` or claude.ai: info tip pointing to `/mcp`, or `disableClaudeAiConnectors: true`. |
| Deferred tool list | `env.CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH` | Info tip on what tool search defers. |
| An instruction file | `claudeMdExcludes` gets the file's path | Not for managed files. |
| MEMORY.md | `autoMemoryEnabled: false` | |
| A hook from a settings file | remove that hook's entry from the `hooks` block of the file it's in | The transcript records each hook's `command` (checked on a real transcript's field names, 2026-12-07). The app finds the entry with exactly that command in the user, project or local settings file and offers to remove it. Removing it from the shared project `settings.json` is shown but has no Apply button (see Non-goals). |
| A hook from a plugin | `enabledPlugins."<name>@<marketplace>": false` | Found by matching the event and exact command against each installed plugin's `hooks/hooks.json` (install paths from `~/.claude/plugins/installed_plugins.json`). Transcripts record plugin hook commands with the literal `${CLAUDE_PLUGIN_ROOT}`, not the expanded path (checked 2026-12-07). Plugins can't turn off a single hook, so the tip warns that the whole plugin goes. |
| A hook whose source can't be found | info only, plus `disableAllHooks: true` | `disableAllHooks` turns off every hook and the custom status line; the tip says so and has no Apply button. |

Not in the first set because the docs don't confirm a startup saving: denying `Agent(<type>)` to hide one agent type, `disable-model-invocation` in skill frontmatter, and the `attribution.*` keys. They can be added once a before/after session on the ledger shows the drop.

Savings: a tip that removes whole rows shows the sum of those rows' tokens in this session. A tip that shrinks part of a row says so without a number.

### 4. Reading settings (service)

`GET /startup/tips?session=<id>[&agent=<id>]` returns the tips for that breakdown with their state. To compute state, the service reads, at request time:

- user: `~/.claude/settings.json`
- project: `<project root>/.claude/settings.json` (project root as resolved in section 7)
- local: `<project root>/.claude/settings.local.json`
- managed: `/Library/Application Support/ClaudeCode/managed-settings.json`, read only to report "set by your admin"

It parses each file, keeps only the keys tips refer to (and, inside `env`, only the variable names tips refer to), and drops the rest at once. Precedence follows Claude Code's: managed, then local, then project, then user. Environment variables set in a shell profile can't be seen; for env tips the state reads "not set in your settings files". Nothing read here is stored or logged.

### 5. Applying a change (Swift app)

1. The page posts `{tipId, session, agent}` to a `WKScriptMessageHandler`. It sends no paths and no values.
2. The app asks the service for that tip's plan (`GET /startup/tips/plan`): target file, key path, new value, and the file's current content hash.
3. The app checks the plan itself. The target must be the user settings file or `<project root>/.claude/settings.local.json`, and the key must be on the tip allowlist compiled into the app.
4. A native sheet shows the file path, a before/after of the affected keys, the estimated saving, any warning, and "takes effect in new sessions". Buttons: Apply, Cancel. A tip that could go to user or project-local scope lets you choose in the sheet, with user as the default.
5. On Apply, the app re-reads the file and checks the hash. It refuses if the file changed or isn't valid JSON. It then saves a backup to `~/Library/Application Support/Claude Ledger/settings-backups/`, merges only that key (an array like `permissions.deny` gets the entry appended once; removing a hook deletes only the entry with that exact command, and drops its matcher group if the group is left empty), and writes atomically (temp file plus rename), keeping key order and two-space indentation.
6. Each applied change is recorded locally as `{file, keyPath, previous value, new value, time}`. Undo restores the previous value of that one key and leaves the rest of the file alone, since Claude Code may have edited it since. Undoing a hook removal puts the removed entry back in its event and matcher group. A hook's command can contain paths, so the hook match happens at request time and the command is never logged; the undo record keeps the removed entry because undo needs it, and PRIVACY.md says so.

### 6. Privacy page

PRIVACY.md gains two changes:

- **Files it reads:** your Claude Code settings files (paths listed), for the named keys only.
- **A new "Files it changes" section:** the same files, only when you click Apply, with what backups and the undo record hold.

The text viewer gets one line: it re-reads the session's log when you ask, shows the text, and keeps none of it.

### 7. Details settled after the builder check

These are my calls, not Joe's.

- **Who can read the text.** The dashboard window only navigates to the bundled `ledger://app` page (`DashboardWindow.allowsNavigation`), so no other page can call `/api/startup/output`. That check stays and gets a test.
- **The plan is untrusted.** The app fetches it over its own socket client, not through the page. It then checks the key path and value against an allowlist compiled into the app: the key, the value type, and for `permissions.deny` a known tool name. A plan that fails the check is refused and logged by tip id only.
- **Project-local scope.** Claude Code reads `.claude/settings.local.json` at the git repository root, not the session's folder. A session started in a subfolder uses the repo root, and a session in a worktree uses the main checkout's root (settings docs, checked 2026-12-07). The service resolves that root from the first `worktree <path>` line of `git -C <cwd> worktree list --porcelain`, which is the main checkout's folder from any subfolder or worktree. Outside a repo, or if git fails, it uses the cwd itself. (`--git-common-dir` would return the `.git` folder, not the checkout.) The project settings files are read from the same root. The app writes `<root>/.claude/settings.local.json`, creating the file and its folder if needed. Claude Code keeps that file out of git only when it creates the file itself. So when our app creates it, the app runs `git check-ignore`, and if the file isn't ignored the sheet says so and suggests adding it to `.gitignore`. Tests cover a subfolder session and a worktree session. No entitlement change is needed: the app runs under the hardened runtime without App Sandbox (`entitlements/app.plist` has no sandbox key).
- **One change at a time.** The sheet is modal. Posts that arrive while it's open are ignored, and writes are serialized.
- **Savings.** Each tip shows its own saving. Overlapping tips are never summed. Per-source listing rows have counts (`listingGroups`), but single skills don't, so a per-skill tip shows "part of the <source> row" and no number.
- **`claudeMdExcludes` values.** The app writes the absolute path the file was loaded from. Before this tip gets an Apply button, the builder confirms against the memory docs page which forms Claude Code matches. If the docs don't settle it, the tip ships as info only.
- **State for arrays and scalars.** An array tip (`permissions.deny`, `claudeMdExcludes`, `disabledMcpjsonServers`) is "already set" when any file has the entry, because Claude Code merges arrays. A scalar tip takes the value from the highest-precedence file that sets it. It reads "overridden" when a higher file sets a different value than the one the tip wants.
- **Old sessions.** Tip state describes your settings now. If a tip is already set but the row exists in this session, the tip reads "set after this session started; new sessions won't have this row."
- **Undo record.** Kept in `~/Library/Application Support/Claude Ledger/settings-changes.json` and listed in PRIVACY.md. If the key's value changed since Apply, Undo refuses and shows the current and recorded values.
- **Response size.** One JSON response per session is fine. The largest piece is about 110 KB, and the socket already carries breakdowns of similar size.
- **Symlinked settings files.** Dotfile setups often symlink `~/.claude/settings.json`, and a temp-file-and-rename write would replace the link with a plain file. For the user file only, the app resolves the link, shows the resolved path in the sheet, and writes the temp file next to the real target before renaming it over the target, so the link stays a link. Confirmation, backup, write and undo all use that resolved path. Project files come from a repository someone else may control, so a symlinked project `.claude` folder or `settings.local.json` is refused: the tip shows the change but has no Apply button. Tested with both cases in the temp config dir.
- **Crash-safe undo.** Before replacing a file, the app records a pending entry in the undo record (file, before-image, expected after-image). It marks the entry done after the rename. On launch, a pending entry is reconciled: if the file matches the after-image, the entry is marked done; if it matches the before-image, the entry is dropped; otherwise it is kept and shown in the undo list as "needs a look". Undo follows the same steps. Once an entry is done, it is cut down to what undo needs (file, operation, key or hook entry, previous and new value, time), and the full file images are dropped. The record keeps the last 100 entries.
- **Backups hold the whole file.** A backup is a full copy, so it keeps anything else in the file, a token in `env` included. The backup folder is created `0700` and every backup, undo record and temp file `0600`. A written settings file keeps its original permissions. The app keeps the last 20 backups per settings file and deletes older ones. PRIVACY.md says all of this, plus where the folder is so it can be deleted.
- **Text-preserving edits.** Swift's `JSONSerialization` reorders keys, so the writer doesn't round-trip the whole file through it. It changes only the bytes of the one key or entry it edits (a small order-preserving JSON editor, or splicing at the parsed key's position). A test checks that every byte outside the edited key is unchanged.
- **Hook removal is its own operation.** Its plan is `{op: removeHook, file, event, command}`, not a key and value. The app's allowlist knows this op, and the app finds the entry itself by event and exact command. If no entry or more than one entry matches, it refuses. If the same command is in more than one settings file, the tip lists each file and says the row only goes away when every copy is removed. (How Claude Code treats a handler listed twice isn't in the bundled hooks docs, so the tip makes no claim about it.)
- **Claude Code writes these files too.** It adds permission rules to `settings.local.json` when you click "always allow". Claude Code doesn't document a lock the app could share, so there is no complete guard against two writers. The app re-reads the file and checks its hash immediately before the rename, which leaves a window of about a millisecond. If Claude Code saves in that window, its change is lost. In that case the backup still holds the file as it was before Apply, and the sheet's "takes effect in new sessions" line also says "if you just approved a permission in this project, check it's still there". This is a known residual risk, not a guarantee.
- **Accepted residual risks.** The symlink check and the rename are not atomic, so someone with write access inside the project could swap its `.claude` folder for a link between the two. The temp file is synced with `fsync`, not `F_FULLFSYNC`, so a power cut right after Apply can still lose the write on a drive that caches. Undo trusts the undo record, which only you can read and write (`0600`); anything else that can edit that file can steer what Undo does.
- **Version drift.** Tips always show, labeled "checked against Claude Code 2.1.337". Re-checking the table is a step in each Claude Code update review, not something the app does at runtime.

## Left to the builder

- Layout and styling of the disclosure, the "Show all text" view, and the tip list, within the existing page's design (`hallmark` rules apply).
- How tips are matched to rows (label patterns versus piece kinds), as long as every tip in the table above reaches its rows.
- Exact JSON shapes of the three endpoints.
- How the app shows the undo list (a section in Settings is enough).

## Verification

- Service tests over synthesized transcripts: the output endpoint returns every counted piece in order and none of the held-back sections; marker strings in the prompt, environment and git status never appear.
- Settings reader tests in a temp config dir: allowlisted keys only (a token in `env` never reaches the response), precedence across the four files, invalid JSON reported, not thrown.
- Swift tests for the writer in a temp dir: merge of one key, append-once for arrays, refusal on hash mismatch and on invalid JSON, backup written, undo restores one key while leaving later edits intact, target outside the allowed files refused.
- A DOM test that block text is inserted as text, not HTML.
- Live check on the installed build, without touching Joe's real settings: viewer text for the reference session matches its counts, and the tips' states match a copy of his settings in a test config dir.

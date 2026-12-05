# Claude Ledger Phase 2b Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the dashboard window (a `WKWebView` behind a `ledger://` scheme handler) with the Startup page: session and subagent list, shared controls, the approved itemized breakdown, the check against the recorded request size, and spike markers, backed by startup profiles built at ingest and `count_tokens` measurements of configuration blocks only.

**Architecture:** The service builds a *startup profile* for every session and subagent in a background pass after ingest: it rebuilds the first request from the transcript's `api-request*` lines, splits it into pieces, classifies them, and stores hashes, labels and the recorded size (never text). Measuring is separate and on demand: each piece that may be sent is counted alone with `count_tokens`, cached by content hash in `block_counts`, and the breakdown is assembled from the profile plus the cache. The page is TypeScript bundled by `bun build` into one script, served by the app's scheme handler, which forwards `ledger://app/api/*` to the service socket with the status code intact.

**Tech Stack:** Bun 1.4.4 + TypeScript (service and web, `bun test`, `pnpm check`), `bun:sqlite`, zod; Swift 6 toolchain in Swift 5 language mode, SwiftUI + AppKit + WebKit, macOS 13+, XCTest.

**Spec:** `docs/specs/2026-12-01-claude-ledger-design.md` (main; wins on conflict) and `docs/specs/2026-11-30-startup-tab-design.md` (Startup page). Visual reference `docs/ui/mockups/startup-approved-final.html` (final per `docs/ui/README.md`). Decisions in `docs/ui/DECISIONS.md`. Counting reference `docs/ui/prototype/startup/count-startup.ts`, `split-listing.ts`, `gen-startup-page.ts` (`classify()`, `asLoaded()`). Range control reference `docs/ui/prototype/timeline/timeline-client.js` (`parseRange`, `REL`, `NAMED`, hash restore at line 1025). Spike handler `git show 1eff241^:spike/app/Sources/ClaudeLedgerSpike/DashboardWindow.swift` and `Route.swift`.

**Paths:** Specs and older plans use `app/`, `service/`, `web/`. This plan uses the current layout: `src/app/`, `src/service/`, and the web UI at `src/service/web/`.

## Scope and rulings (builder's calls)

- **In:** dashboard window and scheme handler, Startup page, startup profiles, `count_tokens` measurement, `/startup`, `/startup/breakdown`, `/projects` routes, dropdown dashboard icon, PRIVACY.md.
- **Out:** Timeline, Config, Incidents, Quota pages; project-row clicks; week-over-week comparison. The sidebar lists only Startup, and the window opens on it (the spec's "opens on Timeline" applies once Timeline exists).
- **First-run payoff (main spec setup item 7) is deferred.** No first-run setup flow exists yet (only the phase 1 notice banner), so there is nothing to hang it on. It lands with the setup phase.
- **What gets sent to `count_tokens`.** An allowlist. Sent: system prompt blocks, tool definitions, the skill/command listing, the agent listing, the deferred tool list, instruction files (`Contents of …` and the instructions wrapper), MCP server instructions and connection notes, the parallel-agents note, and `SessionStart`/`SubagentStart` hook output. Held back (never sent): the user's prompt, a subagent's task, every message after the first user message (inherited or forked context), the environment block, the user-context block (email, git status), and any part the classifier does not recognize. Hook output is sent because the main spec defines conversation content as prompt, task and inherited messages, and Goal 5 needs each hook's per-session cost. Environment and git status are held back because they are not on the spec's list of configuration blocks and change every session, which would defeat the hash cache.
- **Measuring changes from removal to isolation.** The prototype measured by removing a piece from the full request, which sends the prompt. Here each sent piece is counted alone against a fixed baseline, so its count is reusable by hash. The config-only request (real system, real tools, first user message with only the sent parts) is counted once per distinct combination. `framing = configCount − Σ pieces`. `notCounted = recorded − configCount`, shown as one row naming the held-back pieces. The check tile states `recorded = configCount + notCounted`; when `notCounted < 0` it says "counted configuration exceeds the recorded size by N".
- **Profiles at ingest, counts on demand.** The profile (structure, hashes, recorded size) is built in a background pass after each ingest tick, bounded per tick, so ingest is never slowed. Counting happens on the first view of a breakdown; per-hash caching makes later sessions with the same setup cost one or two calls. No background counting of history.
- **Counting model** is the request's own `params.model`; the cache key includes it. `thinking` and request betas are not sent; only `anthropic-beta: oauth-2025-04-20`.
- **Plugin roots** come from `~/.claude/plugins/cache/*/*/*/.claude-plugin/plugin.json` only. The startup spec's `~/github/joeblackwaslike/*` search is dropped: it is one person's folder, and an open-source privacy policy would have to list it.
- **List columns.** Startup size, cache write, input and cache-read share come from the `kind = 'startup'` row; output and turns are the session's (or subagent's) totals.
- **Web UI tooling.** TypeScript in `src/service/web/src`, bundled with `bun build --target browser` into one classic `app.js`. No framework, no new dependency: Bun already builds the service. It buys shared API types with the service, `tsc` and Biome coverage of the page, and one classic script instead of ES-module loading over a custom scheme, which the phase 0 spike did not test.

## Global Constraints

- Network: no telemetry, no uploads. Two outbound calls only: the existing `GET https://api.anthropic.com/api/oauth/usage`, and `POST https://api.anthropic.com/v1/messages/count_tokens` sending only configuration blocks (the allowlist above). Never conversation content: the first user message, a subagent's task, or any inherited messages. No `gh`.
- Credentials: the OAuth token comes from `readAccessToken()` in `src/service/src/quota.ts` (read-only `security find-generic-password -s "Claude Code-credentials" -w`). It is never refreshed, written, logged or cached; a counting job holds it in memory for its own duration only.
- Log lines omit paths, project names, session ids and block text. Error names and counts only.
- Transcripts (`~/.claude/projects`) and other tools' databases are read-only. The service writes only under `~/Library/Application Support/Claude Ledger/`. The ledger stores numbers, hashes, labels and names, never message or block text.
- A slow or failed breakdown must not delay ingestion, alerts, `/status` or `/popover`.
- Numbers that don't add up say by how much. A value that wasn't measured shows "—" with a reason, never an estimate.
- No TCP port in shipped code. The page reaches the service only through `ledger://app/api/*`.
- macOS 13+. Gates: `pnpm check`, `pnpm test` (repo root), `swift build --package-path src/app`, `swift test --package-path src/app`. No lint rule disabled; no inline or banner comments; docstrings on exported functions.
- Agent safety bans for every implementer: never run `sfltool`, `sudo`, `launchctl` writes, Keychain-modifying `security` commands, SMAppService register/unregister on Joe's account, `claude auth login`/`logout`; never read or print the OAuth token; no `gh`; never run `scripts/install-local.sh` or `scripts/sign-notarize.sh`. Tests never hit the network: inject `fetchFn`/`CountFn` fakes.
- Fixtures are synthesized. Never copy text from Joe's transcripts into the repo.
- Conventional commit subjects (`feat(service): …`, `feat(web): …`, `feat(app): …`, `docs: …`).
- Visual language: the mockup's dark OKLCH tokens (`--bg oklch(19% .012 270)`, `--panel oklch(23% .015 270)`, `--rule oklch(32% .015 270)`, `--ink oklch(94% .005 270)`, `--ink-2 oklch(78% .01 270)`, `--ink-3 oklch(62% .012 270)`, `--sel oklch(72% .13 255)`, `--ok oklch(74% .13 160)`, `--bad oklch(70% .15 25)`), system font 13 px, tabular numbers. Token counts are real `count_tokens` or ledger figures, shown with thousands separators (`83,455`).

## Review Focus

1. **A transcript with no request record, a deleted transcript, or a legacy-imported session**: the list shows the recorded size (or "—" with "no first reply in ledger"), the breakdown says "no request record, can't itemize" or "transcript deleted by Claude Code", never an estimate. Tests in Tasks 3 and 5.
2. **Held-back content reaching the network**: a sentinel string placed in the prompt, a subagent task, an environment block, a git-status block and an inherited message never appears in any `count_tokens` body. Test in Task 4 (and Task 5 end to end).
3. **`count_tokens` failing mid-breakdown** (429 storm, 401 expired token, network down): the route returns 502/503 with a reason, the next request starts over, successful per-hash counts stay cached, and `/status` answers in under 200 ms while a job hangs. Tests in Tasks 4 and 6.
4. **Counted configuration larger than the recorded size, or recorded size missing**: the check tile shows the signed difference with a reason; nothing is clamped to zero. Test in Task 5.
5. **Empty ledger, empty range, null project, path tricks in the scheme**: the page shows an empty state, "(no project)" is filterable, and `ledger://app/../x` or `ledger://app/api` with a bad path returns 404 without reading outside the web root. Tests in Tasks 6, 7 and 9.

---

### Task 1: Rebuild the first request and split it into pieces

**Files:**
- Create: `src/service/src/startup/types.ts`, `src/service/src/startup/request.ts`, `src/service/src/startup/pieces.ts`
- Create fixtures: `src/service/test/fixtures/startup/session.jsonl`, `src/service/test/fixtures/startup/subagent.jsonl`, `src/service/test/fixtures/startup/no-request.jsonl`
- Test: `src/service/test/startup-pieces.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  - `type Group = "Listings" | "Tool definitions" | "Other context" | "Instructions" | "Hook output" | "System prompt"`; `const GROUP_ORDER: Group[]` in that order.
  - `type PieceKind = "system" | "tool" | "message"`.
  - `type Piece = { hash: string; kind: PieceKind; group: Group; label: string }` (stored).
  - `type PiecePayload = Piece & { payload: string | Record<string, unknown> }` (in memory only; `payload` is the block text, or the tool object for `kind: "tool"`).
- Produces (`request.ts`):
  - `type FirstRequest = { model: string; system: { type: "text"; text: string }[]; tools: Record<string, unknown>[]; messages: { role: "user" | "assistant"; content: { type: string; text?: string }[] }[] }`.
  - `rebuildFirstRequest(lines: string[]): FirstRequest | null` — port of `count-startup.ts` lines 6–13 and 58: first `api-request` line, its `api-request-shape` by `shapeHash`, `tail` resolved through `api-request-blob` by `hash`; string-encoded fields are JSON-parsed. `null` when any piece is missing.
  - `readHead(file: string, maxBytes = 4 * 1024 * 1024): Promise<string[]>` — lines up to (not including) the first `"type":"assistant"` line, reading in 1 MB chunks; stops at `maxBytes`.
- Produces (`pieces.ts`):
  - `const SPLIT: RegExp` — the union of the prototype's two split regexes (`count-startup.ts:62` plus `SubagentStart`).
  - `extractPieces(req: FirstRequest, asLoaded: (path: string) => string): { pieces: PiecePayload[]; heldBack: string[]; listingText: string | null; agentText: string | null; deferredText: string | null }`.
  - `classifyPart(text: string, asLoaded: (p: string) => string, subagent: boolean): { group: Group; label: string } | { held: string }` — `classify()` from `gen-startup-page.ts:46-65` with these changes: environment (`/^You have been invoked|following environment/`) → `{ held: "Environment" }`; user context (`/As you answer the user's questions/`) → `{ held: "Git status and user context" }`; anything unmatched → `{ held: "Your prompt" }`, or `{ held: "Subagent task" }` when `subagent`. Labels never carry block text, because they are stored: system blocks are `"System prompt · block N"`, hooks use the prototype's `HOOKS` table and fall back to `"other hook (SessionStart)"` / `"other hook (SubagentStart)"`, instruction files use the as-loaded path, tools use the tool name.
  - `hashPiece(kind: PieceKind, payload: string | object): string` — sha256 hex of `kind + "\0" + canonical JSON` (reuse `canonical` from `transcript.ts`; export it there).
  - `userLinks(home: string): [target: string, linkPath: string][]` and `asLoadedFor(home: string): (p: string) => string` — port of `gen-startup-page.ts:25-44` with `homedir()` injected, output with `~` for the home prefix.
  - Messages after the first user message are never split; each adds one `heldBack` entry `"Inherited messages (N)"` (N = count).

- [ ] **Step 1: Write fixtures.** Synthesized JSONL in the current Claude Code shape (keys from a real `api-request` line: `type, id, params, shapeHash, tail, sessionId, timestamp`; `params` holds `model`, `betas`, `max_tokens`; shape holds `system` (3 text blocks) and `tools` (4 small tools); two blobs, the first a user message whose text blocks contain, joined by `\n`: a `SessionStart` hook block with `PONYTAIL`, an instructions wrapper and two `Contents of /Users/test/.claude/AGENTS.md` / `Contents of /Users/test/proj/CLAUDE.md` blocks, a skill listing (`The following skills are available for use with the Skill tool` with 6 entries: `- tdd: …`, `- plugin-a:skill-x: …`, `- plugin-a:cmd-y: …`, `- lessons:add: …`, `- my-cmd: …`, `- builtin-thing`), an `Available agent types` block with 3 entries, a `The following deferred tools are now available` block with 5 names, an environment block, a git-status user-context block, and a final prompt `SENTINEL-PROMPT-7731`). Then two `assistant` lines with usage. `subagent.jsonl` has the same shape, a `SubagentStart` hook, a task `SENTINEL-TASK-7731`, plus a second message (assistant) and third (user) carrying `SENTINEL-INHERITED-7731`. Environment and git blocks contain `SENTINEL-ENV-7731` and `SENTINEL-GIT-7731`. `no-request.jsonl` has assistant lines only.
- [ ] **Step 2: Write the failing tests** in `startup-pieces.test.ts`:
  - `"rebuilds the first request from shape, tail and blobs"`: `rebuildFirstRequest` on `session.jsonl` lines gives `model`, 3 system blocks, 4 tools, 1 message.
  - `"returns null when the transcript has no request record"`: `no-request.jsonl` → `null`.
  - `"reads only up to the first assistant line"`: `readHead(session.jsonl)` contains no line with `"type":"assistant"`.
  - `"classifies each part into the approved groups"`: labels include `"Skill listing"`, `"Agent listing"`, `"Deferred tool list"` (Listings), `"~/.claude/AGENTS.md"` (Instructions, via an `asLoaded` that maps a symlink target), `"ponytail (SessionStart)"` (Hook output), each tool name (Tool definitions), 3 system rows.
  - `"holds back prompt, task, environment, git status and inherited messages"`: no `PiecePayload.payload` (stringified) contains `SENTINEL-`; `heldBack` equals `["Environment", "Git status and user context", "Your prompt"]` for the session and includes `"Subagent task"` and `"Inherited messages (2)"` for the subagent.
  - `"hashes the same block identically across sessions"`: the AGENTS.md piece hash is equal when extracted from both fixtures.
- [ ] **Step 3: Run, expect FAIL.** `cd src/service && bun test test/startup-pieces.test.ts`
- [ ] **Step 4: Implement** the three modules. `readHead` uses `Bun.file(file).slice()` like `ingest.ts` `readRange`.
- [ ] **Step 5: Run, expect PASS**, then `pnpm check` from the repo root.
- [ ] **Step 6: Commit** `feat(service): rebuild a session's first request and split it into pieces`

### Task 2: Split the skill and command listing by source

**Files:**
- Create: `src/service/src/startup/listing.ts`
- Create fixtures: `src/service/test/fixtures/startup/home/` (a fake `$HOME`: `.claude/plugins/cache/mkt/plugin-a/1.0.0/.claude-plugin/plugin.json` `{"name":"plugin-a"}` with `skills/skill-x/` and `commands/cmd-y.md`; `.claude/plugins/cache/mkt/lessons-learned/2.0.0/.claude-plugin/plugin.json` with `commands/add.md`; `.claude/skills/tdd` → symlink to `../../vendor/skills/ecc/tdd`; `.claude/commands/my-cmd.md` regular file). Symlinks are created by the test in a temp copy, since git stores them unreliably across platforms.
- Test: `src/service/test/startup-listing.test.ts`

**Interfaces:**
- Consumes: `listingText` from Task 1's `extractPieces`.
- Produces:
  - `type ListingEntry = { name: string; kind: "skill" | "command"; source: string; text: string }` (`text` in memory only).
  - `splitListing(listingText: string): { header: string; entries: string[] }` — entry regex `/^- [\w:.@/-]+(: |$)/`, continuation lines join the previous entry (`split-listing.ts:21-25`); stops at the next `SPLIT` boundary.
  - `classifyEntries(entries: string[], home: string): ListingEntry[]` — rules from the startup spec "Split the listing" (plugin root by manifest name, fallback `<prefix>-` root name; `commands/<name>.md` → command, `skills/<name>` → skill; unprefixed: resolve `~/.claude/skills/<name>` and `~/.claude/commands/<name>.md` through symlinks; `/skills/ecc/` → `"ECC skills"`, `/skills/harness/` → `"agent-harness skills"`, other skill → `"your skills"`, `/commands/ecc/` → `"ECC commands"`, other command → `"your commands"`, else `"built into Claude Code"` as a skill). Plugin entries' source is `"plugin · <prefix>"`. Plugin roots only from `<home>/.claude/plugins/cache/*/*/*/`.
  - `countEntries(blockText: string): number` — lines starting `"- "` after the header line (agent listing and deferred list use the same counter; the deferred list counts non-empty lines after its header).
  - `listingGroups(entries: ListingEntry[]): { listing: "skill" | "command"; source: string; entries: number; text: string }[]` — `text = entries.map(e => e.text).join("\n")`.

- [ ] **Step 1: Failing tests:** `"splits entries and keeps continuation lines"` (6 entries; a two-line description stays one entry); `"classifies plugin skills and commands from the manifest"` (`plugin-a:skill-x` skill, `plugin-a:cmd-y` command, both source `plugin · plugin-a`); `"maps the lessons prefix to lessons-learned"` (`lessons:add` → command); `"resolves unprefixed entries through symlinks"` (`tdd` → `ECC skills`, `my-cmd` → `your commands`, `builtin-thing` → skill, `built into Claude Code`); `"counts agent and deferred entries"` (3 and 5 on the Task 1 fixture blocks).
- [ ] **Step 2: Run, expect FAIL.** `bun test test/startup-listing.test.ts`
- [ ] **Step 3: Implement** with `node:fs` (`existsSync`, `realpathSync`, `readdirSync`, `readFileSync`) against the injected `home`.
- [ ] **Step 4: Run, expect PASS**, `pnpm check`.
- [ ] **Step 5: Commit** `feat(service): split the skill and command listing by source`

### Task 3: Store startup profiles after ingest

**Files:**
- Create: `src/service/src/startup/profile.ts`
- Modify: `src/service/src/ledger.ts` (schema), `src/service/src/loop.ts` (`LoopOpts.afterTick`), `src/service/src/main.ts` (wire the pass)
- Test: `src/service/test/startup-profile.test.ts`, `src/service/test/loop.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2; `ctxForPath` from `ingest.ts`; usage rows with `kind = 'startup'`.
- Produces:
  - Table `startup_profiles(session_id TEXT NOT NULL, agent_id TEXT NOT NULL DEFAULT '', file TEXT, status TEXT NOT NULL, model TEXT, recorded INTEGER, ts TEXT, profile TEXT, version INTEGER NOT NULL, built_at TEXT NOT NULL, PRIMARY KEY (session_id, agent_id))`. `agent_id ''` means the main session. `profile` is JSON `StoredProfile`.
  - `type StoredProfile = { pieces: Piece[]; heldBack: string[]; listing: { groups: { listing: "skill" | "command"; source: string; entries: number; hash: string }[]; skillCount: number; commandCount: number; agents: number; deferred: number; listingHash: string; agentHash: string | null; deferredHash: string | null } | null; configHash: string }` — `configHash = hashPiece("message", { system, tools, sentParts })` identifies the config-only request. No text.
  - `type ProfileStatus = "ok" | "no-request" | "transcript-missing" | "error"`.
  - `const PROFILE_VERSION = 1`.
  - `buildProfile(file: string, home: string): Promise<{ status: ProfileStatus; model: string | null; profile: StoredProfile | null }>`.
  - `profilePass(ledger: Ledger, o: { home: string; limit?: number; log: (m: string) => void }): Promise<number>` — selects up to `limit` (default 200) `kind = 'startup'` transcript usage rows, newest first, with no `startup_profiles` row at `PROFILE_VERSION`; maps `(session_id, agent_id)` to a file through one `SELECT file FROM ingest_state` scan into a `Map` keyed by `ctxForPath`-style parsing (no meta read); builds and upserts. `recorded = input + cache_write_5m + cache_write_1h + cache_read` (null when all four are null). A missing file gives `transcript-missing`; an older-version row whose file is gone is kept as is. Yields to the event loop every 20 profiles. Errors per file become `status "error"` and one log line with the error name. Returns profiles written.
  - `loadProfile(ledger, sessionId: string, agentId: string | null): (StoredProfile & { status: ProfileStatus; model: string | null; recorded: number | null; file: string | null; ts: string | null }) | null`.
  - `LoopOpts.afterTick?: () => Promise<unknown>` — awaited inside the tick's `serial` block after `o.pass.run`, errors logged as `claude-ledger: profile pass failed (<name>)`. `main.ts` passes `() => profilePass(ledger, { home: homedir(), log })`.

- [ ] **Step 1: Failing tests:** `"builds a profile from the request record"` (ingest `session.jsonl` into a temp ledger via `ingestFile`, run `profilePass`; row status `ok`, `recorded` equals the fixture's first usage sum, stored JSON contains no `SENTINEL-` and no `"payload"`); `"marks a transcript without request lines"` (`no-request.jsonl` → `no-request`); `"keeps profiles whose transcript was deleted"` (build, bump to a fake older version by `UPDATE … SET version = 0`, delete the file, run again; row unchanged); `"rebuilds an older version when the transcript exists"`; `"skips sessions with no startup row"`; in `loop.test.ts` `"runs afterTick after the transcript pass and logs its failure"`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, `pnpm check`. Measure `profilePass` on 200 recent files from a read-only SQLite backup copy of `~/Library/Application Support/Claude Ledger/ledger.db` in a temp dir (paths in `ingest_state` point at the real read-only transcripts); record ms per profile in the commit body.
- [ ] **Step 5: Commit** `feat(service): build startup profiles in a pass after ingest`

### Task 4: count_tokens client, per-block cache, privacy policy

**Files:**
- Create: `src/service/src/startup/count-tokens.ts`, `src/service/src/startup/costs.ts`
- Modify: `src/service/src/ledger.ts` (schema), `PRIVACY.md`, `src/app/Resources/PRIVACY.md` (keep identical)
- Test: `src/service/test/count-tokens.test.ts`, `src/service/test/startup-costs.test.ts`

**Interfaces:**
- Consumes: `readAccessToken` (`quota.ts`), `PiecePayload`, `hashPiece`.
- Produces:
  - `type CountRequest = { model: string; system?: { type: "text"; text: string }[]; tools?: Record<string, unknown>[]; messages: { role: "user"; content: string }[] }`; `type CountFn = (req: CountRequest) => Promise<number>`.
  - `class NoToken extends Error`, `class CountFailed extends Error` (message is a fixed reason: `"rate limited"`, `"token expired"`, `"network error"`, `"HTTP <status>"`).
  - `countTokensClient(o?: { readToken?: () => TokenRead; fetchFn?: typeof fetch; sleep?: (ms: number) => Promise<void>; deadlineMs?: number }): CountFn` — `POST https://api.anthropic.com/v1/messages/count_tokens`, headers `Authorization: Bearer <token>`, `anthropic-version: 2023-06-01`, `anthropic-beta: oauth-2025-04-20`, `content-type: application/json`; 20 s timeout per call. Reads the token once per client instance, lazily; `NoToken` when not `ok`. 429: wait `retry-after` seconds if present, else `2000 × (attempt % 5 + 1)` ms; give up with `CountFailed("rate limited")` after `deadlineMs` (default 300 000). 401 → `CountFailed("token expired")`. A 400 matching `/^([\w.]+): Extra inputs are not permitted/` strips that field name from every tool object and retries (port of `count-startup.ts:38-44`); the stripped names are kept on the client (`client.stripped: Set<string>`, so expose as `CountFn & { stripped: Set<string> }`). Returns `input_tokens`.
  - Table `block_counts(hash TEXT NOT NULL, model TEXT NOT NULL, tokens INTEGER NOT NULL, counted_at TEXT NOT NULL, PRIMARY KEY (hash, model))`.
  - `cachedCount(ledger, model: string, hash: string): number | null`.
  - `pieceCost(ledger, count: CountFn, model: string, p: { hash: string; kind: PieceKind; payload: string | Record<string, unknown> }): Promise<number>` — cached by `(hash, model)`. Probes, each minus its baseline (baselines cached under hashes `baseline:system`, `baseline:tool`, `baseline:message`): system `{ system: [block], messages: [USER_X] }` − `{ messages: [USER_X] }`; tool `{ tools: [MIN_TOOL, tool], messages: [USER_X] }` − `{ tools: [MIN_TOOL], messages: [USER_X] }`; message text `{ messages: [{ role: "user", content: "x\n" + text }] }` − `{ messages: [USER_X] }`. `USER_X = { role: "user", content: "x" }`, `MIN_TOOL = { name: "x", description: "x", input_schema: { type: "object" } }`.
  - `textCost(ledger, count, model, text: string): Promise<number>` — the message probe for listing source groups (hash `hashPiece("message", text)`).
  - `configCost(ledger, count, model, req: { system; tools; sentParts: string[] }, configHash: string): Promise<number>` — one count of `{ system, tools, messages: [{ role: "user", content: sentParts.join("\n") }] }`, cached under `configHash`.
- PRIVACY.md: the network section names two calls. The second: `count_tokens`, used when you open a session's startup breakdown, sends the system prompt, tool definitions, skill/command/agent/deferred-tool listings, instruction files, MCP server instructions and hook output from that session's first request; never your prompt, a subagent's task, earlier messages, the environment or git status block. Each distinct block is counted once and only its token count is stored. "Files it reads" adds plugin manifests under `~/.claude/plugins/cache` and the symlinks under `~/.claude/skills`, `~/.claude/commands`, `~/.claude/rules`, `~/.claude/CLAUDE.md`, `~/.claude/AGENTS.md` (resolved to find where each was loaded from). "What it stores" adds startup profiles (block hashes, labels, counts; no text). Remove "A later phase will add a token-count call." Run the humanizer rules on the new copy.

- [ ] **Step 1: Failing tests:**
  - `count-tokens.test.ts`: `"sends the documented headers and returns input_tokens"` (fake fetch asserts URL, method, all four headers, JSON body; returns `{input_tokens: 42}`); `"waits and retries on 429 with retry-after"` (fake sleep records `[3000]` then success); `"gives up after the deadline"` (always 429, `deadlineMs 10000`, fake sleep advancing a fake clock → `CountFailed` `"rate limited"`); `"maps 401 to token expired"`; `"strips a field the endpoint rejects and retries"` (first 400 `tools.0.defer_loading: Extra inputs are not permitted`, second call body has no `defer_loading`); `"throws NoToken when the keychain read fails"`; `"never logs or returns the token"` (stringify of every thrown error contains no fake token string).
  - `startup-costs.test.ts` with a deterministic fake `CountFn` (tokens = `JSON.stringify(req).length`, records every body): `"counts a piece once per model and reuses the cache"` (two `pieceCost` calls → probe + baseline calls only once); `"subtracts the kind's baseline"`; `"sends no held-back text"`: run `pieceCost` over every `PiecePayload` from both Task 1 fixtures plus `configCost`; no recorded body contains `SENTINEL-`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement**, then update both PRIVACY.md copies.
- [ ] **Step 4: Run, expect PASS**, `pnpm check`, `diff PRIVACY.md src/app/Resources/PRIVACY.md` empty.
- [ ] **Step 5: Commit** `feat(service): count configuration blocks with count_tokens, cached by hash`

### Task 5: Assemble a breakdown

**Files:**
- Create: `src/service/src/startup/breakdown.ts`
- Modify: `src/service/src/startup/types.ts` (response types)
- Test: `src/service/test/startup-breakdown.test.ts`

**Interfaces:**
- Consumes: `loadProfile`, `buildProfile`, `pieceCost`, `textCost`, `configCost`, `readHead`, `rebuildFirstRequest`, `extractPieces`, `splitListing`, `classifyEntries`, `listingGroups`.
- Produces (`types.ts`, imported by the web page):
  - `type Breakdown = { sessionId: string; agentId: string | null; status: ProfileStatus; model: string | null; ts: string | null; recorded: number | null; counted: number | null; groups: { group: Group; tokens: number; rows: { label: string; tokens: number }[] }[]; listings: { rows: { name: "Skill listing" | "Command listing" | "Agent listing" | "Deferred tool list"; count: number; tokens: number }[]; bySource: { listing: "skill" | "command"; rows: { source: string; entries: number; tokens: number }[] }[]; header: number } | null; framing: number | null; notCounted: { tokens: number | null; labels: string[] }; check: { recorded: number | null; counted: number | null; difference: number | null; text: string }; reason: string | null }`.
  - `type Progress = { done: number; total: number }`.
- Produces (`breakdown.ts`):
  - `class BreakdownJobs { constructor(o: { ledger: Ledger; count: () => CountFn; home: string; log: (m: string) => void }); get(sessionId: string, agentId: string | null): { state: "done"; breakdown: Breakdown } | { state: "running"; progress: Progress } | { state: "failed"; error: "no-token" | string } | { state: "unknown" } }` — `get` returns `done` at once when every needed `(hash, model)` is in `block_counts`; otherwise starts one job per key (concurrent `get` calls share it; `count()` makes a fresh client per job, so the token lives only for that job), and returns `running`. A failed job is reported once by the next `get`, then forgotten so the following `get` starts over. Builds the profile on demand when none exists. Jobs count one piece at a time.
  - `assemble(profile, counts: Map<string, number>, configCount: number | null): Breakdown` (pure) — group rows summed by label in `GROUP_ORDER`; Skill listing = Σ skill sources, Command listing = Σ command sources, `header = listingTokens − skill − command`; `framing = counted − Σ pieces`; `notCounted.tokens = recorded − counted`; `check.text`: `"Recorded 83,455 = 61,200 counted configuration + 22,255 not sent"`, or when `difference < 0` `"Counted configuration exceeds the recorded size by N"`, or `"No recorded size in the ledger"`. Status `no-request` → `reason "no request record, can't itemize"`; `transcript-missing` → `"transcript deleted by Claude Code"`; all numeric fields null, `recorded` kept.

- [ ] **Step 1: Failing tests:** with the fake `CountFn` from Task 4: `"group rows, listings and framing add up to the counted total"` (Σ group tokens + framing = counted); `"listing rows split into skill and command with a header remainder"`; `"not counted is recorded minus counted and names the held-back pieces"`; `"reports a negative difference instead of clamping"` (fake recorded smaller than counted → `check.difference < 0`, text contains `exceeds`); `"returns running then done, sharing one job"` (two `get` calls before resolution start one job; awaiting it then `get` → `done`); `"a failed job reports once then starts over"`; `"no token is reported as no-token"`; `"no request record gives a reason and no estimate"`; `"end to end, no held-back text is sent"` (fake count records bodies; no `SENTINEL-`).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, `pnpm check`.
- [ ] **Step 5: Commit** `feat(service): assemble startup breakdowns from profiles and cached counts`

### Task 6: Startup list, projects and routes

**Files:**
- Create: `src/service/src/startup/list.ts`
- Modify: `src/service/src/thresholds.ts` (`startupSpikeFactor: 1.25`, `startupSpikeMinRows: 5`, `startupSpikeDays: 7`), `src/service/src/api.ts`, `src/service/src/main.ts`
- Test: `src/service/test/startup-list.test.ts`, `src/service/test/api.test.ts`

**Interfaces:**
- Consumes: `BreakdownJobs`, `countTokensClient`, `Breakdown`.
- Produces:
  - `type StartupRow = { sessionId: string; agentId: string | null; agentType: string | null; parentSessionId: string | null; project: string | null; ts: string; model: string | null; startup: number | null; cacheWrite: number | null; input: number | null; cacheReadShare: number | null; output: number; turns: number; status: ProfileStatus | "pending" | "no-first-reply"; spike: number | null }` — `spike` is the multiple of the median when above the factor, else null.
  - `startupList(ledger, q: { from: string; to: string; project?: string | null; kind: "session" | "subagent" }): StartupRow[]` — one row per `(session_id, agent_id)` with transcript usage whose start (startup row `ts`, else `MIN(ts)`) is in `[from, to)`; `project` `"(no project)"` matches null; agents with no startup row get `startup null`, `status "no-first-reply"`. Spike: median `startup` of same-kind rows (subagents: same `agent_type`) in `[ts − 7d, ts)`, needs ≥ 5 rows. Sorted by `ts` desc (the page re-sorts).
  - `defaultRange(ledger): { from: string; to: string; selected: { sessionId: string; agentId: null } | null }` — 24 h ending at the latest transcript usage `ts` of the most recent main session; that session selected.
  - Routes (socket paths; the page calls them as `api/<path>`):
    - `GET /startup?from&to&project&kind=session|subagent` → `{ from, to, selected, rows: StartupRow[] }`; missing `from`/`to` uses `defaultRange`; bad ISO or kind → 400.
    - `GET /startup/breakdown?session=<id>&agent=<id?>` → 200 `Breakdown`; 202 `Progress`; 404 `{ error: "unknown session" }`; 503 `{ error: "Not signed in to Claude Code, so this breakdown can't be measured." }`; 502 `{ error: <reason> }`.
    - `GET /projects` → `{ projects: (string | null)[] }`, distinct transcript usage projects sorted, null last.
  - `apiHandler` deps gain `breakdowns?: BreakdownJobs` (routes return 503 `"breakdowns unavailable"` without it); `main.ts` constructs `new BreakdownJobs({ ledger, count: () => countTokensClient(), home: homedir(), log })`.

- [ ] **Step 1: Failing tests:** `startup-list.test.ts`: `"lists sessions and subagents in range with startup size including cache read"`; `"a session without a first reply shows a dash status and null size"`; `"null project filters as (no project)"`; `"marks a spike at 1.25 times the 7-day median of the same kind"` and `"no spike with fewer than 5 rows"`; `"subagent spikes compare the same agent type"`; `"defaults to 24 hours ending at the newest session and selects it"`; `"empty ledger gives no rows and no selection"`. `api.test.ts`: every route's status codes above on a seeded ledger with a fake `BreakdownJobs` count; `"status answers quickly while a breakdown hangs"` (a `CountFn` that never resolves; `GET /startup/breakdown` → 202, then `GET /status` resolves in < 200 ms).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Measure `/startup` for a 7-day range on the backup copy from Task 3; record the time in the commit body. If over 200 ms, add `CREATE INDEX IF NOT EXISTS usage_kind_ts ON usage (kind, ts)` and remeasure.
- [ ] **Step 4: Run, expect PASS**, `pnpm check`.
- [ ] **Step 5: Commit** `feat(service): startup list, breakdown and projects routes`

### Task 7: Web shell, shared controls and the startup list

**Files:**
- Create: `src/service/web/index.html`, `src/service/web/app.css`, `src/service/web/tsconfig.json`, `src/service/web/src/main.ts`, `src/service/web/src/state.ts`, `src/service/web/src/range.ts`, `src/service/web/src/format.ts`, `src/service/web/src/api.ts`, `src/service/web/src/list-view.ts`, `src/service/web/src/controls-view.ts`, `src/service/scripts/build-web.sh`, `src/service/bin/web-dev.ts`
- Modify: `src/service/package.json` (`typecheck`: `tsc --noEmit && tsc --noEmit -p web`; `build:web`: `bash scripts/build-web.sh dist/web`), `src/service/biome.json` (`files.includes` add `"web/**"`), `src/service/.gitignore` or root `.gitignore` (`src/service/dist/`)
- Test: `src/service/test/web-state.test.ts`

**Interfaces:**
- Consumes: `StartupRow`, `Breakdown`, `Progress` types (type-only imports from `../../src/startup/types` and `list.ts`).
- Produces:
  - `state.ts` (DOM-free): `type ViewState = { tab: "startup"; from: string | null; to: string | null; project: string | null; kind: "session" | "subagent"; sort: "tokens" | "time"; filters: Partial<Record<"startup" | "cacheWrite" | "input" | "output" | "turns", { min?: number; max?: number }>>; sel: string | null }`; `encodeHash(s: ViewState): string`; `decodeHash(hash: string): ViewState` (bad input → defaults, never throws); `applyFilters(rows: StartupRow[], s: ViewState): StartupRow[]` (null values fail any filter on that column; sort `tokens` desc with null last, `time` desc); `rowKey(r): string` = `sessionId` or `sessionId/agentId`.
  - `range.ts` (DOM-free): `parseRange(text: string, now: number): [number, number] | null` — port of `timeline-client.js:438-451` using local time instead of the fixed `H5` offset; `PRESETS` (Past 30 minutes … Past 1 week, Today, Yesterday, This week); `shift(r, dir: -1 | 1)` for prev/next.
  - `format.ts`: `int(n: number | null): string` (`"83,455"`, null → `"—"`), `k(n)` (`"23.3K"`), `pct(share)`, `when(iso)`.
  - `api.ts`: `getJson<T>(path: string): Promise<{ status: number; body: T }>` using relative `fetch("api/" + path)`.
  - Page layout (Layout A): left sidebar with the single item "Startup"; header with breadcrumbs (`Startup › <project> › <session id short>`); controls bar (range picker with text input, presets and prev/next; project filter; session/subagent switch; sort tokens/time; numeric min/max filters in a popover for the five columns); list on the left (start time, project, agent type and parent in subagent mode, model, startup, cache-read share, turns; spike rows tinted with `--bad` at 12% and a `▲ 1.6×` tag; `"—"` plus reason text for null values); breakdown pane on the right (Task 8 fills it; until then the selected row's id). Below 900 px the breakdown stacks below the list. Empty range: `"No sessions in this range."` State lives in the hash; `hashchange` re-renders. First load with no hash: request `startup` with no range, adopt its `from`/`to`/`selected`.
  - `build-web.sh <outdir>`: `bun build web/src/main.ts --target browser --minify --outfile <outdir>/app.js`, copies `index.html`, `app.css`. `index.html` loads `app.css` and `app.js` as a classic script with relative URLs.
  - `bin/web-dev.ts` (dev only, never bundled): seeds a temp ledger from the startup fixtures, builds the web into a temp dir, and `Bun.serve({ hostname: "127.0.0.1", port: 0 })` serving the files and `apiHandler` under `/api/*` with a fake `CountFn` (deterministic, with a 50 ms delay so progress shows). Prints the URL.

- [ ] **Step 1: Failing tests** (`web-state.test.ts`): `"hash round-trips every field"`; `"bad hash falls back to defaults"`; `"filters drop null values and sort nulls last"`; `"parseRange reads 3h, yesterday and Nov 12 9am - 5pm"` (fixed `now`); `"shift moves a range by its own length"`; `"int formats thousands and null as a dash"`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** Port only what the Startup page uses from the timeline client; skip the minimap.
- [ ] **Step 4: Run, expect PASS**, `pnpm check`, `pnpm --filter quota-ledger build:web`. Start `bun bin/web-dev.ts`, open it with `agent-browser` at 1440 px and 768 px wide: no console errors, list renders, changing kind and reloading restores it from the hash. Screenshot both widths into the scratchpad.
- [ ] **Step 5: Commit** `feat(web): dashboard shell, shared controls and startup list`

### Task 8: Breakdown view

**Files:**
- Create: `src/service/web/src/breakdown-view.ts`, `src/service/web/src/breakdown-model.ts`
- Modify: `src/service/web/src/main.ts`, `src/service/web/app.css`
- Test: `src/service/test/web-breakdown.test.ts`

**Interfaces:**
- Consumes: `GET api/startup/breakdown` (Task 6), `Breakdown`, `Progress`.
- Produces:
  - `breakdown-model.ts` (DOM-free): `checkTone(b: Breakdown): "ok" | "bad" | "none"` (`ok` when `difference === 0` or `difference > 0` with held-back labels present; `bad` when negative; `none` when null); `groupShare(tokens: number, recorded: number | null): number | null`; `pollDelay = 2000`.
  - The view follows `startup-approved-final.html`: title line (`Startup cost · <project> · <id short> · <date>`, or `Subagent startup · <type> · dispatched by <parent short> · <date>`), sub line (`<model> · first request · counts from count_tokens`); tiles: counted configuration, recorded size from the ledger, and the check (text from `check.text`, tone from `checkTone`); group cards in `GROUP_ORDER` each with label, tokens, share and a bar per row; the Listings card with four rows (name, count, tokens, labeled columns), then "Skill listing by source" and "Command listing by source" blocks always open, rows at one indent with no guide lines, plugin rows tagged `plugin`; the header remainder as one line under the card; a "Request framing" line; a "Not sent for counting" row with `notCounted.tokens` and its labels; the user-level instruction paths. Nothing in the Listings card folds.
  - States: 202 → `"Measuring… 40 of 130 pieces"` and poll every 2 s while the row stays selected; 503/502 → the error text and a Retry button; `status` `no-request`/`transcript-missing` → recorded size and the reason, no numbers invented; selecting another row cancels the previous poll.

- [ ] **Step 1: Failing tests:** `checkTone` for 0, positive with labels, negative, null; `groupShare` null when recorded is null.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, `pnpm check`, build. In `web-dev`, check with agent-browser at 1440 and 768: progress line appears then the breakdown; Listings card shows four rows and both source blocks; no console errors; selecting the `no-request` fixture shows the reason. Compare a screenshot against `docs/ui/mockups/startup-approved-final.html` opened in the same browser; differences other than the new check text and "Not sent for counting" row get fixed.
- [ ] **Step 5: Commit** `feat(web): startup breakdown view`

### Task 9: Dashboard window in the app

**Files:**
- Create: `src/app/Sources/ClaudeLedger/Dashboard/LedgerRoute.swift`, `Dashboard/LedgerSchemeHandler.swift`, `Dashboard/DashboardWindow.swift`
- Modify: `src/app/Sources/ClaudeLedger/ServiceClient.swift`, `src/app/Sources/ClaudeLedger/Popover/FooterView.swift`, `src/app/Sources/ClaudeLedger/Popover/PopoverView.swift`, `scripts/build-app.sh`
- Test: `src/app/Tests/ClaudeLedgerTests/DashboardTests.swift`

**Interfaces:**
- Consumes: the socket routes (Task 6), `build-web.sh` (Task 7).
- Produces:
  - `enum LedgerRoute: Equatable { case socket(String), file(URL), notFound; static func resolve(_ url: URL, webRoot: URL) -> LedgerRoute }` — spike `Route.swift`, plus: the resolved file must stay under `webRoot` after `standardizedFileURL` (else `.notFound`).
  - `ServiceClient.send(_ method: String, _ path: String, body: Data?) async throws -> (status: Int, contentType: String, body: Data)` — same round trip as `request`, without throwing on non-2xx; `parse` is rebuilt on top of it.
  - `final class LedgerSchemeHandler: NSObject, WKURLSchemeHandler` — spike handler without the debug logging; forwards the service's status and content type (spike always answered 200); 502 `{"error":"service unreachable"}` when the socket fails; MIME for `html`, `js`, `css`, `svg`, `json`.
  - `@MainActor final class DashboardWindowController { static let shared; func show(); static func makeWindow(webRoot: URL) -> NSWindow }` — one window, reused; 1280×820, min 760×520, title "Claude Ledger", frame autosave name `Dashboard`; loads `ledger://app/index.html`; when `webRoot/index.html` is missing it loads an HTML string "Dashboard files are missing from this build."; web root `Bundle.main.resourceURL/web`.
  - `FooterView` gains `onDashboard: () -> Void` and a dashboard icon (`rectangle.split.2x1`, `.help("Open dashboard")`, accessibility label "Open dashboard") between the incidents icon and the gear. `PopoverView` passes `DashboardWindowController.shared.show()`. Project rows stay unclickable.
  - `scripts/build-app.sh` runs `bash "$root/src/service/scripts/build-web.sh" "$app/Contents/Resources/web"` and fails if `app.js` is empty.

- [ ] **Step 1: Failing tests:** `testRoutesApiPrefixToSocket` (`ledger://app/api/startup?x=1` → `.socket("/startup")`; query forwarded by the handler); `testRoutesFilesUnderWebRoot`; `testRejectsTraversalAndOtherHosts` (`ledger://app/../etc/passwd`, `ledger://app/%2e%2e/x`, `ledger://other/index.html`, `http://app/` → `.notFound`); `testSendReturnsNonSuccessStatus` (a `SlowServer` answering 202 and 503 → `send` returns those statuses and bodies); `testDashboardWindowSizeAndReuse` (`makeWindow` frame and min size; `show()` twice keeps one window).
- [ ] **Step 2: Run, expect FAIL.** `swift test --package-path src/app`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS**, `swift build --package-path src/app`, `bash scripts/build-app.sh` (dev ids, unsigned), confirm `dist/Claude Ledger.app/Contents/Resources/web/{index.html,app.css,app.js}` exist, `bash scripts/test-build-ids.sh`.
- [ ] **Step 5: Commit** `feat(app): dashboard window with the ledger scheme handler`

### Task 10: Live check (controller)

Run by the controller, not an implementer: it uses Joe's real token and quota.

**Files:**
- Create: `docs/verification/2026-12-phase2b.md`

- [ ] **Step 1:** `CL_RELEASE=1` signed build through `scripts/sign-notarize.sh`; stapled and `spctl` accepted; install the way phase 2a did.
- [ ] **Step 2:** Over the socket: `/startup` with no range returns rows and a selection in under 200 ms; `/startup/breakdown` for the selection goes 202 → 200. Record calls made and wall time for the first breakdown, and for the next session's (expected one or two calls).
- [ ] **Step 3:** `count_tokens` accepts the OAuth bearer token as the prototype used it (a 200 on the first call; a 401/403 stops here and goes to Joe). Read `/status` five-hour and weekly percent before and after the first breakdown; record both (the spec's "uses no quota" check).
- [ ] **Step 4:** Reference session `7e1c3a56` if its transcript still exists: Skill listing 428 entries, Command 91, Agent 81, Deferred 170, and tokens near 23,281 / 4,709 / 8,898 / 3,092; record drift. Recorded size 83,455 equals counted plus not counted.
- [ ] **Step 5:** Open the dashboard from the dropdown icon: page loads, list and breakdown render, a reload restores the view from the hash, no Keychain dialog. Run a network capture (`nettop -m route` or Little Snitch log if present) during a breakdown: only `api.anthropic.com`.
- [ ] **Step 6:** Record results, carried-over open items from `docs/verification/2026-12-phase2a.md` untouched, and the deferred first-run payoff. **Commit** `docs(verification): phase 2b live checks`

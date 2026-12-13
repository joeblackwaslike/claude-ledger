# Timeline Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Port the approved Timeline prototype into the dashboard as its first page, live on the past hour, backed by three service routes that read the ledger and transcripts.

**Architecture:** The service gains per-row transcript file and byte offset in `usage`, an offset backfill that re-runs at each service start, and a `src/timeline/` module set (aggregate, meta, digest) behind `/timeline`, `/timeline/session` and `/timeline/output`. The page ports `timeline-client.js` to TypeScript modules under `web/src/timeline/` that take the route responses in place of the prototype's inlined `D`, `DETAIL`, `CONC`, `BURN`, `STATS`. The shell adds Timeline to the sidebar and makes the menu bar project rows open it.

**Tech Stack:** Bun, TypeScript, SQLite (bun:sqlite), happy-dom tests (`bun test`), Biome + tsc (`pnpm check`), SwiftPM (`swift test`). Web adds marked, DOMPurify, highlight.js; the service adds nothing.

**Spec:** `docs/specs/2026-12-11-timeline-page-design.md`

**Scaffold:** not a new project; extends `src/service` and `src/app`.

Paths in service tasks are relative to `src/service/` unless they start with `src/app/` or `docs/`.

## Global Constraints

- The approach is a port: `docs/ui/prototype/timeline/timeline-client.js` becomes the page with its drawing and interaction logic unchanged. `tl-engine.js` is not ported.
- Grouping rules stay the prototype's, including the claude-mem lane and the "temp folders" lane for ULID-named projects. Merged lanes have no conversation data; their drawer shows numbers only.
- Responses carry full session and agent ids. Times inside responses are epoch milliseconds. `from`/`to` query params are ISO timestamps. `project` is the raw `usage.project` value.
- `/timeline` ranges longer than 31 days get HTTP 400.
- Transcript files are found only through paths stored in the ledger, never from request text. `session` and `agent` must match Claude Code's id formats or the route answers HTTP 400.
- Main-session reads seek: from the end of the last row before the range (or the file start) to the start of the first row after the range (or EOF). Before seeking, the line at each stored offset must parse as the assistant reply its row describes; otherwise read the whole file and null the session's offsets so the backfill recomputes them. Subagent transcripts are read whole. A subagent's parent is the subagent transcript containing its starting call, else `main`.
- Each step tool carries `id`, `err`, `blocked` (the prototype client's blocked-call check, moved to the service) and `why` (first error line, at most 200 characters).
- Saved-output files are followed only when their realpath lies under `~/.claude/projects` or the system temp dir.
- Tool output is only served by `/timeline/output`.
- A drawer whose transcript is gone shows "Transcript deleted by Claude Code" and the date of the session's last row in the ledger.
- The ledger copies no conversation text. The service never writes to `~/.claude`.
- Session metadata is cached in memory per transcript file and size. `gh pr list` runs async with a 5-second timeout, cached 10 minutes per repo and branch, found in `/opt/homebrew/bin` or `/usr/local/bin`; missing or failing `gh` means no PRs. `git remote get-url origin` runs through `spawnGit` in `src/startup/settings.ts`.
- Live: refetch `/timeline` every 5 seconds while following now; refetch `/timeline/session` only for sessions whose end or total changed. Leaving live (scroll back, past range) stops polling.
- Times show in the Mac's local time zone; the prototype's fixed five-hour `et()` shift is removed.
- The page's CSS is the prototype's `base.html` `<style>` block plus the rules `gen-timeline.ts` appends (its `css` template), scoped so it doesn't change the Startup page.
- Sidebar lists Timeline, then Startup; the dashboard opens on the Timeline, live, past hour. Range and project carry over between pages.
- Tests use synthesized transcripts and ledger rows. No real transcript text, ledger data, or generated pages get committed.
- New web dependencies only: `marked`, `dompurify`, `highlight.js` (import `highlight.js/lib/common`), bundled by `build-web.sh`. Nothing new in the service. Do not disable lint rules.
- Empty range and one-session ranges render; the prototype's two-session assumptions get guards.
- Refresh rebuilds all derived drawing state, keeps selection by full id, and drops responses for a range or project the page has left. Live poll never overlaps; at most 4 concurrent `/timeline/session` fetches.
- Panning past the loaded data sets a new range in view state and reloads. "Busiest 2h" and the minimap search the loaded range only.
- Token figures follow the prototype, including its estimate marking.
- `PRIVACY.md` gains: the `gh pr list` call to GitHub (sends repo and branch names), transcript reads for the Timeline, `git remote get-url`, and the check for a plan file under `~/.claude/plans`.

## Review Focus

1. A row upserted by a later line for the same message: `file` and `line_offset` move to the later line, and a line with lower `output` that loses the upsert leaves them alone. Test in Task 1.
2. A range that starts in the middle of a long main session: the opening prompt is still present, and the first in-range round includes the user message that opened it. Test in Task 5.
3. A session whose rows have no offset yet (backfill not reached it): `/timeline/session` reads from the file start and still returns only in-range steps. Test in Task 5.
4. A request with `session=../../etc/passwd` or an agent id with a slash: HTTP 400, no file read. Test in Task 5 and Task 6.
5. A range with zero sessions or exactly one session (main only, or with subagents): renders without throwing. Test in Task 8.
6. A transcript replaced at the same path so stored offsets point mid-record or past EOF: full read, offsets nulled. Test in Task 5.
7. Live poll while a request is still in flight, and a stale response arriving after the project changed: no overlap, stale response dropped. Test in Task 9.

## Stack

Four stacked PRs, each under about 400 hand-written lines (the page port in PR 3 is transcription of approved code and is called out as such in its PR body):

1. Storage: Tasks 1–2.
2. Routes: Tasks 3–6.
3. Page: Tasks 7–9.
4. Shell and menu bar: Tasks 10–12.

---

### Task 1: Record transcript file and line offset per usage row

**Files:**
- Modify: `src/ledger.ts` (guarded ALTERs, `USAGE_COLS`), `src/types.ts` (`UsageRow`), `src/ingest.ts` (per-line offsets in the chunk loop, `place`)
- Test: `test/ingest-offsets.test.ts`

**Interfaces:**
- Produces: `usage.file TEXT` and `usage.line_offset INTEGER` columns; `UsageRow.file: string | null`, `UsageRow.lineOffset: number | null`. The offset is the byte position of the start of the line whose numbers the row holds.

- [ ] **Step 1: Write the failing tests** in `test/ingest-offsets.test.ts`, using the temp-ledger pattern from `test/ingest.test.ts`:
  - `records the byte offset of each assistant line`: write three assistant lines (distinct message ids) with known byte lengths, ingest, and assert each row's `line_offset` equals the sum of the preceding lines' byte lengths plus newlines, and `file` equals the path.
  - `offset follows the line that wins the upsert`: two lines with the same message id, the second with higher `output`; assert the row's `line_offset` is the second line's.
  - `a later line with lower output leaves the offset alone`: same id, second line lower `output`; assert offset of the first.
  - `offsets stay right across chunk boundaries`: append in two ingests (second after more lines are appended) and assert absolute offsets.
  - `multi-byte text counts bytes, not characters`: a line containing `"é—🙂"` before the assistant line.
- [ ] **Step 2: Run** `bun test test/ingest-offsets.test.ts` — expect FAIL (no such column).
- [ ] **Step 3: Implement.** Add both columns with the guarded `ALTER TABLE usage ADD COLUMN …` pattern at `ledger.ts:177-181`; append `file`, `line_offset` to `USAGE_COLS` so the upsert's `excluded.*` carries them. In `ingestFile`, track `lineStart = pos + bytesBefore` while iterating split lines (`Buffer.byteLength(line) + 1` per line) and pass it into `place`, which sets `file` and `lineOffset` on the row.
- [ ] **Step 4: Run** `bun test` and `pnpm check` from the repo root — PASS.
- [ ] **Step 5: Commit** `feat(ledger): record transcript file and line offset per usage row`.

### Task 2: Offset backfill

**Files:**
- Create: `src/timeline/backfill.ts`
- Modify: `src/main.ts` (start it after `pass.start()`), `src/ledger.ts` (a guarded partial index `usage_file_null` on transcript rows with `file IS NULL`)
- Test: `test/timeline-backfill.test.ts`

**Interfaces:**
- Consumes: Task 1 columns.
- Produces: `backfillOffsets(ledger: Ledger, opts: { root: string; batchFiles?: number; yieldMs?: number; log?: (m: string) => void }): Promise<{ files: number; rows: number; skipped: number }>`.

- [ ] **Step 1: Write the failing tests:**
  - `fills file and offset for rows ingested before the columns existed`: ingest a synthesized transcript, null both columns by SQL, run backfill, assert offsets match a fresh ingest.
  - `skips files that no longer exist and leaves their rows null`.
  - `re-runnable`: a second call with nothing NULL returns `{ files: 0, rows: 0, skipped: 0 }` without walking files, and rows NULLed later are refilled by the next call.
  - `does not overwrite offsets that are already set`.
  - `equal-output duplicate lines: the first line with the max output wins` (the upsert only replaces on strictly greater output).
  - `a file appended during backfill keeps totals unchanged` (backfill never changes token columns).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** Find files for rows with `file IS NULL` via the session's transcript path: rows know `session_id`/`agent_id`; locate the file with the same lookup ingest uses (`transcriptFiles` from `ingest.ts`, matched by basename `<session>.jsonl` or `agent-<agent>.jsonl`). Stream each file line by line, compute offsets with `parseLine` to get the dedupe key, and `UPDATE usage SET file=?, line_offset=? WHERE source='transcript' AND dedupe_key=? AND file IS NULL`, keeping the offset of the first line with the max output per key, matching the stored `output` (same rule as the upsert, which replaces only on strictly greater output). Batch files, one transaction per file, yield between files so the ingest loop is not starved. It re-runs on every service start for sessions that still have NULL offsets, and returns at once when there are none.
- [ ] **Step 4: Run** `bun test`, `pnpm check` — PASS.
- [ ] **Step 5: Commit** `feat(timeline): one-time backfill of transcript offsets`.

### Task 3: `/timeline` aggregate route

**Files:**
- Create: `src/timeline/aggregate.ts`
- Modify: `src/api.ts` (route), `src/popover-data.ts` (export `rangeStart`, add `"1h"`)
- Test: `test/timeline-aggregate.test.ts`, `test/timeline-route.test.ts`

**Interfaces:**
- Consumes: `rowWeight(r, w)` (`weights.ts:62`), `latestFitUnits(ledger)` (`alerts.ts:55`), `rangeStart(ledger, now, range)`.
- Produces:
  - `type LiveRange = "1h" | "6h" | "today" | "week"`
  - `timelineData(ledger: Ledger, from: Date, to: Date, project: string | null): TimelineData` where `TimelineData = { from: number; to: number; bucketMin: 15; sessions: TimelineSession[]; conc: number[]; burn: number[]; stats: TimelineStats }`. `TimelineSession` keeps the prototype `timeline.ts` session fields (`project, runs, branch, start, end, tokM, turns, bucketsM, main, agents`) with `id` the full session id (or the lane id `claude-mem` / `temp-folders`) and `merged: boolean`; agents carry full `id`. `meta` is added by Task 4. `conc`, `burn`, `stats` are computed exactly as `gen-timeline.ts` computes `CONC`, `BURN`, `STATS`.
  - Route `GET /timeline?from=&to=&project=` or `GET /timeline?live=1h|6h|today|week&project=` (live resolves `from` via `rangeStart`, `to` = now). Response body is `TimelineData`.

- [ ] **Step 1: Write the failing tests:**
  - Aggregate: two sessions and one subagent across three 15-minute buckets; assert bucket sums, `startupM` is the agent's first row weight, sessions sorted by `tokM` desc, full ids present.
  - `merges claude-mem and ULID projects into lanes with merged: true and runs counted`.
  - `project filter keeps whole sessions that touched the project in range`.
  - `conc, burn and stats match gen-timeline` on a fixture whose expected values are worked by hand in the test.
  - Route: `range over 31 days is 400`, `missing from/to and live is 400`, `bad ISO is 400`, `live=6h resolves from to six hours before now` (inject a clock), `unknown live value is 400`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** `timelineData` as a port of `docs/ui/prototype/timeline/timeline.ts` (drop its imports from agent-harness; use this repo's `Ledger`, `rowWeight`, `latestFitUnits`) plus the `conc`/`burn`/`stats` block of `gen-timeline.ts`. Register the route in the `routes` literal in `api.ts` using `reply(body, 400)` for errors.
- [ ] **Step 4: Run** `bun test`, `pnpm check` — PASS.
- [ ] **Step 5: Commit** `feat(timeline): /timeline route with sessions, buckets and series`.

### Task 4: Session metadata

**Files:**
- Create: `src/timeline/meta.ts`
- Modify: `src/timeline/aggregate.ts` or the route (attach `meta`), `PRIVACY.md`
- Test: `test/timeline-meta.test.ts`

**Interfaces:**
- Consumes: `spawnGit(cwd, args, stdout)` (`startup/settings.ts:211`); rows' `file` from Task 1.
- Produces: `sessionMeta(file: string, deps: MetaDeps): Promise<SessionMeta>` with `SessionMeta` = the prototype `sess-meta.ts` `meta` object (`root, repo, branches, worktrees, prs, version, entrypoint, mode, slug, plan, models`) plus `dir`; `MetaDeps = { home: string; git: (cwd: string, args: string[]) => Promise<string>; gh: (args: string[]) => Promise<string | null>; now: () => number }`. `ghRunner(): (args) => Promise<string | null>` resolves the binary from `/opt/homebrew/bin/gh` then `/usr/local/bin/gh`, runs with `Bun.spawn` and a 5000 ms timeout, returns null on missing binary, timeout or non-zero exit.

- [ ] **Step 1: Write the failing tests** with injected `git`/`gh` fakes:
  - `reads cwd, branches, version, entrypoint, mode, slug and model counts from the transcript and its subagents`.
  - `maps worktree cwds to the repo root and lists worktree names`.
  - `caches per file and size and re-reads when the file grows` (count fake reads).
  - `gh result is cached 10 minutes per repo and branch` (advance the fake clock).
  - `gh returning null yields prs: []`; `main and master branches are not looked up`.
  - `plan is set only when ~/.claude/plans/<slug>.md exists` (temp home).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** as a port of `sess-meta.ts`, async, without `spawnSync`. Attach `meta` to each non-merged session in the `/timeline` response (sessions in parallel). Update `PRIVACY.md` per Global Constraints.
- [ ] **Step 4: Run** `bun test`, `pnpm check` — PASS.
- [ ] **Step 5: Commit** `feat(timeline): session metadata with cached git and gh lookups`.

### Task 5: `/timeline/session` conversation route

**Files:**
- Create: `src/timeline/digest.ts`, `src/timeline/session.ts`
- Modify: `src/api.ts`
- Test: `test/timeline-digest.test.ts`, `test/timeline-session.test.ts`, fixtures under `test/fixtures/timeline/` (synthesized)

**Interfaces:**
- Consumes: rows' `file`, `line_offset`.
- Produces:
  - `digest(lines: unknown[]): Digest` and `pack(d: Digest, agentOf?: Map<string, string>): Step[]`, ports of `agent-detail.ts` `digest`/`pack` without tool output (`o`, `saved`), keeping `ol`/`oc` sizes and `err`. `Step = { k: "r" | "m" | "i" | "s"; t: number; tok: { in: number; out: number; cw: number; cr: number }; text: string; tools: StepTool[] }`; `StepTool = { n: string; s: string; id: string; full?: string; err?: true; ol?: number; oc?: number; ag?: string }` (`id` kept so `/timeline/output` can be asked for it).
  - `sessionDetail(ledger: Ledger, sessionId: string, from: Date, to: Date): Promise<SessionDetail | { deleted: true; lastSeen: number } | null>` where `SessionDetail = { fullId: string; mainChildren: string[]; agents: Record<string, AgentDetail>; main: { isMain: true; prompt: string; errors: number; steps: Step[] } | null }` and `AgentDetail` is the prototype's agent object keyed by full agent id.
  - `readRange(file: string, start: number, end: number | null): Promise<string>`.
  - Route `GET /timeline/session?session=&from=&to=`; 400 on bad ids or ISO, 404 `{ error: "unknown session" }` when the ledger has no rows, 200 `{ deleted: true, lastSeen }` when the file is gone.

- [ ] **Step 1: Write the failing tests:**
  - Digest: `merges lines that share a message id into one step`, `user text becomes an i step and skill loads an s step`, `tool results set err and output sizes`, `the 60,000-character cut`.
  - Session: `steps are limited to the range`, `opening prompt present when the range starts mid-file`, `round-opening user message included`, `rows without offsets read from file start`, `subagents linked to parents and children via toolUseId`, `a subagent whose starting call is before the range still nests under main`, `range end includes the last in-range reply's tool results`, `a stored offset that no longer points at its reply triggers a full read and nulls offsets`, `blocked calls carry blocked and why without output`, `deleted transcript returns deleted with last row time`, `session=../x and agent ids with slashes are 400`, `merged lane ids are 404`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** Seek bounds from SQL: start = `line_offset` of the last main-session row with `ts < from` plus that line's length (read to its newline), else 0; end = `line_offset` of the first main-session row with `ts >= to`, else EOF. Validate each used offset by parsing the line there and matching its message id to the row's dedupe key. Opening prompt: read lines from offset 0 until the first `user` entry with `parentUuid == null`. Subagent files come from their own rows' `file`. Id formats: session `^[0-9a-f-]{36}$`, agent `^[0-9a-zA-Z_-]{1,64}$` (check against Claude Code's actual agent file names in `test/fixtures/subagent.jsonl` and tighten if they are hex).
- [ ] **Step 4: Run** `bun test`, `pnpm check` — PASS.
- [ ] **Step 5: Commit** `feat(timeline): /timeline/session conversation route`.

### Task 6: `/timeline/output` route

**Files:**
- Modify: `src/timeline/session.ts`, `src/api.ts`
- Test: `test/timeline-output.test.ts`

**Interfaces:**
- Produces: `toolOutput(ledger, sessionId, agentId: string | null, toolUseId: string): Promise<{ text: string; err: boolean; saved?: string } | { deleted: true; lastSeen: number } | null>`; route `GET /timeline/output?session=&agent=&tool=`.

- [ ] **Step 1: Write the failing tests:** `returns the tool result text with ANSI stripped`, `finds output in a subagent transcript`, `persisted-output files are read up to 2,000,000 characters only when their realpath is under ~/.claude/projects or the system temp dir (a symlink pointing out is refused)`, `unknown tool id is 404`, `tool id with bad characters is 400`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** by scanning the transcript for the `tool_result` with that `tool_use_id` (use the row offsets to start near the call when available).
- [ ] **Step 4: Run** `bun test`, `pnpm check` — PASS.
- [ ] **Step 5: Commit** `feat(timeline): /timeline/output route`.

### Task 7: View state for the Timeline

**Files:**
- Modify: `web/src/state.ts`
- Test: `test/web-state.test.ts` (extend the existing state test if there is one)

**Interfaces:**
- Produces: `ViewState.tab: "timeline" | "startup"` (default `"timeline"`); `ViewState.live: LiveRange | null` (`"1h"` default; null when a fixed range is picked; `moving` stays as the Startup page's flag and is true whenever `live` is set); `ViewState.tlSel: string | null` (selected session or `session/agent`); `ViewState.tlTab: string | null` (drawer tab). `encodeHash`/`decodeHash` round-trip them and omit defaults.

- [ ] **Step 1: Write the failing tests:** `empty hash decodes to timeline, live 1h`, `round-trips tab, live, tlSel, tlTab`, `old startup hashes still decode to the startup page`, `a fixed from/to clears live`.
- [ ] **Step 2–5:** run FAIL, implement, `bun test` + `pnpm check` PASS, commit `feat(web): view state for the timeline page`.

### Task 8: Port the timeline client

**Files:**
- Create: `web/src/timeline/` modules (split the prototype by responsibility: `format.ts` for `clock`/`when`/`fM` without `et()`, `draw.ts` for the SVG timeline, `drawer.ts` for the session/subagent drawer and Conversation tab, `picker.ts` for the time picker and legend chips, `index.ts` exporting the mount function), `web/timeline.css` (scoped `base.html` `<style>`)
- Modify: `scripts/build-web.sh` (copy `timeline.css`), `web/index.html` (link it)
- Test: `test/web-timeline-format.test.ts`, `test/web-timeline-mount.test.ts`

**Interfaces:**
- Consumes: `TimelineData`, `SessionDetail` shapes from Tasks 3–5 (define matching types in `web/src/timeline/types.ts`).
- Produces: `mountTimeline(root: HTMLElement, h: TimelineHost): TimelineView` where `TimelineHost = { state(): ViewState; setState(p: Partial<ViewState>): void; fetchOutput(session: string, agent: string | null, tool: string): Promise<ToolOutput> }` and `TimelineView = { update(data: TimelineData, detail: Record<string, SessionDetail | DeletedDetail>): void; destroy(): void }`.

- [ ] **Step 1: Write the failing tests:** `clock and when format in the local time zone` (set `TZ` in the test), `mount renders one lane per session and names subagent bars from detail descriptions`, `a deleted session's drawer shows "Transcript deleted by Claude Code" and the date`, `merged lanes open a numbers-only drawer`, `clicking a lane opens the drawer without changing the view range`, `zero sessions renders the axis and an empty-state line`, `one main-only session renders`, `one session with subagents renders`, `update() with re-sorted sessions keeps the selection by id and rebuilds the tool-name list`, `blocked tool calls show Blocked before expanding`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Port** `docs/ui/prototype/timeline/timeline-client.js` and the inline script parts of `gen-timeline.ts` (lines ~540-580 build the shell markup it expects). Replace the globals `D`, `DETAIL`, `CONC`, `BURN`, `STATS` with the `update` arguments; replace URL handling with `TimelineHost.state/setState`; replace inlined tool output with `fetchOutput`; read `blocked`/`why` from step tools instead of output text. Markdown via bundled `marked` + `DOMPurify`, code via `highlight.js/lib/common` (add the three to `package.json` dependencies with `pnpm add`; copy the `github-dark-dimmed` theme CSS into `timeline.css`). Panning past the loaded range calls `setState` with the new range. Keep every other drawing and interaction rule as written. Scope CSS under `.tl-page`. Full ids replace 8-character ids; display still shows the first 8.
- [ ] **Step 4: Run** `bun test`, `pnpm check`, `pnpm --filter quota-ledger build:web` — PASS.
- [ ] **Step 5: Commit** `feat(web): port the timeline prototype client`.

### Task 9: Timeline data loading and live polling

**Files:**
- Create: `web/src/timeline/load.ts`
- Modify: `web/src/main.ts` (route `tab === "timeline"` to the timeline view; Startup keeps its current path)
- Test: `test/web-timeline-load.test.ts`

**Interfaces:**
- Consumes: `getJson` (`web/src/api.ts:26`), `mountTimeline`.
- Produces: `startTimeline(root: HTMLElement, host: TimelineHost, deps: { getJson: typeof getJson; setTimer: typeof setTimeout; clearTimer: typeof clearTimeout }): { stop(): void }`.

- [ ] **Step 1: Write the failing tests** with a fake `getJson` and timers: `fetches /timeline then /timeline/session for every non-merged session`, `live polls every 5000 ms and refetches only changed sessions`, `no overlapping requests while one is in flight`, `picking a past range stops polling`, `a failed session fetch leaves that lane without detail and shows the error once`, `at most 4 session fetches in flight`, `a response for a range or project the page has left is dropped`.
- [ ] **Step 2–5:** FAIL, implement, `bun test` + `pnpm check` + build PASS, commit `feat(web): load the timeline and refresh it live`.

### Task 10: Dashboard shell

**Files:**
- Modify: `web/index.html` (sidebar: Timeline, then Startup, as links that set `tab`), `web/src/main.ts` (breadcrumbs, `aria-current`), `web/app.css`
- Test: `test/web-shell.test.ts`

- [ ] **Step 1: Write the failing tests:** `opens on the timeline, live`, `sidebar switches pages and keeps range and project`, `breadcrumbs show page then selected session or subagent`.
- [ ] **Step 2–5:** FAIL, implement, PASS, commit `feat(web): sidebar with timeline and startup`.

### Task 11: Menu bar project rows open the Timeline

**Files:**
- Modify: `src/app/Sources/ClaudeLedger/Popover/ProjectsView.swift` (`ProjectRowView` tappable when `row.name` is a real project), `src/app/Sources/ClaudeLedger/Dashboard/DashboardWindow.swift` (`show(hash: String? = nil)` loads `ledger://app/index.html#<hash>` even when the window is open), `src/app/Sources/ClaudeLedger/Popover/PopoverView.swift` (pass the range)
- Test: `src/app/Tests/…/DashboardHashTests.swift`

**Interfaces:**
- Produces: `DashboardWindowController.show(hash: String?)`; `static func timelineHash(project: String, range: PopoverModel.Range) -> String` returning `tab=timeline&live=<6h|today|week>&project=<percent-encoded raw project>` in the encoding `decodeHash` reads. Confirm the popover rows carry the raw `usage.project` value; if they carry a display name, add the raw value to the `/popover` payload.

- [ ] **Step 1: Write the failing tests:** `timelineHash encodes the project and live range`, `rows without a project name produce no hash`.
- [ ] **Step 2–5:** `swift test --package-path src/app` FAIL, implement, `swift build` + `swift test` PASS, commit `feat(app): project rows open the timeline`.

### Task 12: Live check (controller)

- [ ] Build the page and run the service against a copy of the real ledger (`sqlite3 … ".backup"` into the scratchpad, never committed) with `bun bin/web-dev.ts`. With `agent-browser`, compare the Timeline to `docs/ui/prototype/timeline/build.sh` output for the same range: lanes, subagent names, Plot everything, drawers, a tool output, scrolling back leaves live, reset returns to live. Record results in the PR body. Nothing generated is committed.

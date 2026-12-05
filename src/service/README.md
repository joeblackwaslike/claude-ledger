# quota-ledger

Local ledger of Claude Code token usage and rate-limit meter samples, in SQLite. A long-running
service (`src/main.ts`) ingests transcripts incrementally and polls the unified rate-limit headers.

## Run

- Tests: `bun test`
- Static checks: `pnpm check`
- Status: `bun bin/status.ts` (read-only; last meter sample per window, rows per source,
  unknown-shape counters, ingest lag, DB path and size)
- Legacy import: `bun bin/import-legacy.ts [--db PATH] [--meter PATH]` (one-shot, idempotent;
  converts old `meter.jsonl` 200 lines into meter rows, never writes the file)
- Re-file projects: `bun bin/reattribute-projects.ts` (one-shot, idempotent; sets each stored
  transcript row's project to its session's launch directory, the first `cwd` in the main
  transcript, and leaves `pr` as stored)

## Files

Reads: `~/.claude/projects/**/*.jsonl`, `~/.claude/quota-ledger/statusline.jsonl`,
`~/.claude/quota-ledger/inbox.jsonl` (`QL_INBOX` overrides), `~/.claude-mem/claude-mem.db`,
`~/.mistake-mining/metrics.db` (`MISTAKE_MINING_HOME`).
Writes: `ledger.db`, `service.lock` and `ledger.sock` in the data folder, `~/Library/Application Support/Claude Ledger` (`CLAUDE_LEDGER_DIR` overrides).

All paths come from `defaultConfig()` in `src/main.ts`.

## Service

Backfills once (newest first), then runs every cycle step every 5 minutes and drains
fs.watch-reported transcript changes every 30 seconds. A sweep of files modified in the last 2 days
backs up the watcher every 30 minutes; it skips startup because the backfill covers it. Walks open
only `<project>/<session>/subagents` inside a session folder and yield to the event loop, so the
socket keeps answering while they run.

`launchd/com.joeblack.quota-ledger.plist` is not loaded by anything here. Cutover (bootstrap from the
main checkout, never a worktree) is a separate step. Before bootstrapping, run
`pnpm install --frozen-lockfile` in `ops/quota-ledger` of the main checkout. A second instance logs
"already running (pid N)" and exits 0 (lock file `service.lock` in the data folder).

## Budget and alerts

Each cycle's `budget` step (last) refits tokens-per-percent (`fit_runs`), then evaluates alert
conditions and reconciles the `alerts` table. Fit and alert evaluation fail independently.

- API: HTTP over the Unix socket `ledger.sock` (folder 0700, socket 0600), no TCP listener.
  `GET /health`, `GET /status` (ledger status plus `quota` and `title`), `POST /quota/refresh`
  (202, or 429 with `retryInS`).
  Startup page routes (all `GET`):
  - `/startup?from&to&kind&project` lists sessions or subagents (`kind=session|subagent`, default
    `session`) that started in the range. `from` and `to` are ISO times and must be given together or
    not at all (without them the range is the 24 hours ending at the newest session, with that session
    in `selected`). `project` is a project name, or the literal `(no project)` for sessions with no
    project. 200, or 400 for a bad time, a lone `from`/`to` or an unknown `kind`.
  - `/startup/breakdown?session&agent` returns the measured breakdown for one session or subagent.
    200 when done, 202 with progress while counting (poll again), 400 without `session`, 404 for an
    unknown session, 502 when counting failed, 503 when not signed in to Claude Code or breakdowns
    are unavailable.
  - `/projects` returns `{ projects }`, the distinct project names with `null` last. The page maps
    that `null` to `(no project)` before sending it back as the `/startup` `project` filter.
- Alert kinds: `pace`, `five_hour`, `runaway_rate`, `fan_out`, `repeat_tool`, `source_spike`.
  `five_hour` is absent on plans without a 5-hour window.
- The service sends no notifications; alerts are computed and served in `/status`.
- If the fit switches weighting between runs, headline figures jump; the weighting is reported in `/api/status` (`week.weighting`).
- Thresholds live in `src/thresholds.ts` (`T`).
- `bun bin/status.ts` also prints the latest fit line and active alerts.

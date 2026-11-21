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
Writes: `~/.claude/quota-ledger/ledger.db` and service logs in the same directory.

All paths come from `defaultConfig()` in `src/main.ts`.

## Service

Backfills once (newest first), then runs every cycle step every 5 minutes and drains
fs.watch-reported transcript changes every 30 seconds, with a 5-minute sweep of files modified
in the last 2 days.

`launchd/com.joeblack.quota-ledger.plist` is not loaded by anything here. Cutover (bootstrap from the
main checkout, never a worktree) is a separate step. Before bootstrapping, run
`pnpm install --frozen-lockfile` in `ops/quota-ledger` of the main checkout. A second instance logs
"already running (pid N)" and exits 0 (lock file `~/.claude/quota-ledger/service.lock`, `QL_LOCK`
overrides).

## Budget and alerts

Each cycle's `budget` step (last) refits tokens-per-percent (`fit_runs`), then evaluates alert
conditions and reconciles the `alerts` table. Fit and alert evaluation fail independently.

- Endpoint: `GET http://127.0.0.1:47470/api/status` (set `QL_PORT` to change the port). Loopback
  only; requests with any other `Host` header get 403. If the port is taken the service logs
  "status endpoint disabled" and keeps running.
- Alert kinds: `pace`, `five_hour`, `runaway_rate`, `fan_out`, `repeat_tool`, `source_spike`.
  `five_hour` is absent on plans without a 5-hour window.
- Notifications: one macOS notification when an alert is raised, repeated every
  `T.renotifyMs` while it stays active; resolved alerts are marked `resolved`, not re-notified.
- If the fit switches weighting between runs, headline figures jump; the weighting is reported in `/api/status` (`week.weighting`).
- Thresholds live in `src/thresholds.ts` (`T`).
- `bun bin/status.ts` also prints the latest fit line and active alerts.

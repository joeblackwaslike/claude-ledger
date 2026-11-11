# quota-ledger

Local ledger of Claude Code token usage and rate-limit meter samples, in SQLite. A long-running
service (`src/main.ts`) ingests transcripts incrementally and polls the unified rate-limit headers.

## Run

- Tests: `bun test`
- Static checks: `pnpm check`
- Status: `bun bin/status.ts` (read-only; last meter sample per window, rows per source,
  unknown-shape counters, ingest lag, DB path and size)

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
main checkout, never a worktree) is a separate step.

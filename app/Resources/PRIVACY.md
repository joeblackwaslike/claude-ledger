# Claude Ledger privacy

Claude Ledger runs on your Mac. It has no account, no server of its own, and no analytics. Everything it records stays in one folder on your disk.

## Network calls

Phase 1 makes one network call. About every five minutes, and when you sign in or ask for a refresh, the service asks Anthropic for your current quota. The request carries your Claude Code OAuth token, which it reads from the Keychain, and nothing else. Anthropic answers with the percentage of your 5-hour and weekly limits that you have used and when each resets.

A later phase will add a token-count call. This version does not make it.

## Files it reads

- Claude Code transcripts under `~/.claude/projects`, to count tokens.
- `~/.claude/quota-ledger/`: the legacy `ledger.db`, read once and read-only so your old history carries over, plus `statusline.jsonl` and `inbox.jsonl`.
- `~/.claude-mem/claude-mem.db`, if it exists.
- The mistake-mining `metrics.db`, if it exists.
- The Keychain item "Claude Code-credentials", through `/usr/bin/security`. Claude Ledger reads the token to call Anthropic and never writes it anywhere. From the same item it also reads your plan name (for example "max") to label the account in the menu. The plan name is kept in memory only.

## What it stores

All of it is in `~/Library/Application Support/Claude Ledger/`:

- `ledger.db`, the usage history. It also keeps a short queue of alert notification text (title and body, no paths or tokens), deleted after 7 days.
- a lock file
- `ledger.sock`, the local socket the menu bar app uses to talk to the service
- `service.log` (and `service.log.1`), the service's own log: state and error names only, never the OAuth token or Keychain output. It rotates at 1 MB.

Alerts are shown as local macOS notifications; nothing is sent anywhere.

Nothing leaves your Mac except the quota request above. Delete the folder to remove everything Claude Ledger has recorded.

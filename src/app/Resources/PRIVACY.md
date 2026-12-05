# Claude Ledger privacy

Claude Ledger runs on your Mac. It has no account, no server of its own, and no analytics. Everything it records stays in one folder on your disk.

## Network calls

Claude Ledger makes two network calls, both to Anthropic. Both carry your Claude Code OAuth token, which it reads from the Keychain.

The first asks for your current quota. It runs about every five minutes, and when you sign in or ask for a refresh. The request carries the token and nothing else. Anthropic answers with the percentage of your 5-hour and weekly limits that you have used and when each resets.

The second is `count_tokens`. It runs when you open a session's startup breakdown. It sends the configuration blocks from that session's first request: the system prompt, tool definitions, skill, command, agent and deferred-tool listings, instruction files, MCP server instructions, and hook output. Hook output can include text other tools inject at session start, for example claude-mem's summaries of past sessions. It never sends your prompt, a subagent's task, earlier messages, the environment block or the git status block. Each distinct block is counted once, and only its token count is stored. The request also names the Claude Code feature flags (beta names) that session used, never content.

## Files it reads

- Claude Code transcripts under `~/.claude/projects`, to count tokens.
- `~/.claude/quota-ledger/`: the legacy `ledger.db`, read once and read-only so your old history carries over, plus `statusline.jsonl` and `inbox.jsonl`.
- `~/.claude-mem/claude-mem.db`, if it exists.
- The mistake-mining `metrics.db`, if it exists.
- Plugin manifests under `~/.claude/plugins/cache`, and the symlinks under `~/.claude/skills`, `~/.claude/commands`, `~/.claude/rules`, `~/.claude/CLAUDE.md` and `~/.claude/AGENTS.md`. It resolves them to find where each file was loaded from.
- Each session's project skills and commands, `.claude/skills/<name>` and `.claude/commands/<name>.md` in its working directory, to tell which listing entries come from the project.
- The Keychain item "Claude Code-credentials", through `/usr/bin/security`. Claude Ledger reads the token to call Anthropic and never writes it anywhere. From the same item it also reads your plan name (for example "max") to label the account in the menu. The plan name is kept in memory only.

## What it stores

All of it is in `~/Library/Application Support/Claude Ledger/`:

- `ledger.db`, the usage history. It also keeps a short queue of alert notification text (title and body, no paths or tokens), deleted after 7 days.
- startup profiles, inside `ledger.db`: block hashes, labels and token counts, plus the transcript path and the model. Labels can be instruction-file paths, which include project folder names. No block text.
- the token-count cache, inside `ledger.db`: one count per block, keyed by model
- a lock file
- `ledger.sock`, the local socket the menu bar app uses to talk to the service
- `service.log` (and `service.log.1`), the service's own log: state and error names only, never the OAuth token or Keychain output. It rotates at 1 MB.

Alerts are shown as local macOS notifications; nothing is sent anywhere.

Nothing leaves your Mac except the two requests above. Delete the folder to remove everything Claude Ledger has recorded.

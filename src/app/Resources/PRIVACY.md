# Claude Ledger privacy

Claude Ledger runs on your Mac. It has no account, no server of its own, and no analytics. Everything it records stays in one folder on your disk.

## Network calls

Claude Ledger makes two network calls, both to Anthropic. Both carry your Claude Code OAuth token, which it reads from the Keychain.

The first asks for your current quota. It runs about every five minutes, and when you sign in or ask for a refresh. The request carries the token and nothing else. Anthropic answers with the percentage of your 5-hour and weekly limits that you have used and when each resets.

The second is `count_tokens`. It runs when you open a session's startup breakdown. It sends the configuration blocks from that session's first request: the system prompt, tool definitions, skill, command, agent and deferred-tool listings, instruction files, MCP server instructions, and hook output. Hook output can include text other tools inject at session start, for example claude-mem's summaries of past sessions. It never sends your prompt, a subagent's task, earlier messages, the environment block or the git status block. Each distinct block is counted once, and only its token count is stored. The request also names the Claude Code feature flags (beta names) that session used, never content.

## Files it reads

- Claude Code transcripts under `~/.claude/projects`, to count tokens. When you open a row on the Startup page, it reads that session's transcript again to show the row's text. The page shows the text, and Claude Ledger neither stores nor logs it.
- `~/.claude/quota-ledger/`: the legacy `ledger.db`, read once and read-only so your old history carries over, plus `statusline.jsonl` and `inbox.jsonl`.
- `~/.claude-mem/claude-mem.db`, if it exists.
- The mistake-mining `metrics.db`, if it exists.
- Plugin manifests under `~/.claude/plugins/cache`, and the symlinks under `~/.claude/skills`, `~/.claude/commands`, `~/.claude/rules`, `~/.claude/CLAUDE.md` and `~/.claude/AGENTS.md`. It resolves them to find where each file was loaded from.
- Each session's project skills and commands, `.claude/skills/<name>` and `.claude/commands/<name>.md` in its working directory, to tell which listing entries come from the project.
- Claude Code settings, when you open a session's Startup page, to suggest ways to trim it. The service reads `~/.claude/settings.json`, the project's `.claude/settings.json` and `.claude/settings.local.json`, and `/Library/Application Support/ClaudeCode/managed-settings.json`. It keeps only the keys the tips refer to and drops the rest once the file is parsed. Nothing from these files is stored or logged.
- `~/.claude/plugins/installed_plugins.json` and each installed plugin's `hooks/hooks.json`, to tell which plugin a hook comes from.
- The project folder is found by running `git worktree list --porcelain` in the session's working directory. When a tip would create a new `settings.local.json`, `git check-ignore` runs there too.
- The Keychain item "Claude Code-credentials", through `/usr/bin/security`. Claude Ledger reads the token to call Anthropic and never writes it anywhere. From the same item it also reads your plan name (for example "max") to label the account in the menu. The plan name is kept in memory only.

## Files it changes

Claude Ledger changes your Claude Code settings only when you click Apply in a confirmation dialog. The menu bar app makes the change. The service never writes your settings. It writes to `~/.claude/settings.json` (followed through a symlink) or to the project's `.claude/settings.local.json`. It creates that file if it is missing. It refuses to write the project file if the file or its `.claude` folder is a symlink.

Before each change it saves a full copy of the file to `~/Library/Application Support/Claude Ledger/settings-backups/`. A copy holds the whole file, including anything else in it, such as a token in `env`. The folder is readable only by you (`0700`, files `0600`), and the last 20 copies of each settings file are kept. Delete the folder to remove them.

Undo uses a record at `~/Library/Application Support/Claude Ledger/settings-changes.json` (`0600`) that holds the last 100 changes. Once a change is finished, the record keeps only the key or hook entry it touched, and a removed hook entry stays so Undo can put it back. While a change is pending, or flagged "needs a look" because the file wasn't what Claude Ledger expected, the record holds the full text of the file, which could include a token in `env`. That text is dropped when the change is confirmed or when you click Clear on the entry in the Settings window.

Claude Ledger renames an unreadable undo record to `settings-changes.json.corrupt` and starts a new one. The renamed file can still hold the full text of a settings file, so delete it whenever you like. Only one is kept; a later one replaces it.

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

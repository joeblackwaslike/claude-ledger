# Claude Ledger: design

Status: approved by Joe 2026-12-01. Supersedes phases 3 and 5 of the [quota ledger epic](https://github.com/joeblackwaslike/agent-harness/blob/main/docs/superpowers/specs/2026-11-10-quota-ledger-epic.md) and absorbs the approved [startup tab spec](2026-11-30-startup-tab-design.md) as one page of the app.

## What this is

Claude Ledger is a macOS menu bar app for people who use Claude Code on a Pro, Max or Ultra subscription. It shows how much quota is left, and it explains where the rest went. The menu bar works like ClaudeBar. The dashboard behind it is what Joe calls "Datadog for Claude Code": a timeline of every session, subagent and API call, and a breakdown of what each session loads before the user types anything.

It does four jobs:

1. **Live quota.** Quota left in the menu bar, with a live breakdown by project in the dropdown.
2. **History and drill-down.** The Timeline and Startup pages show why a quota ran out and which session, subagent or tool spent it.
3. **Runaway detection.** It catches `claude` processes started without isolation, `claude` runs that trigger hooks that start more `claude` runs, sudden spending spikes, and quota use that no transcript explains. It catches them hours before the quota runs out.
4. **Insights.** It reads the user's Claude Code setup (settings, hooks, plugins, skills, MCP servers, instruction files), measures what each item costs per session and how often it is used, suggests tuning, and records the tokens each change saved.

The app reads data that Claude Code already writes. It does not proxy or record API requests. Transcripts under `~/.claude/projects` supply the per-call numbers, and Anthropic's usage endpoint supplies the quota percentages.

## Why

Joe's weekly quota ran out early or came close in several weeks of November 2026, and each time the cause had to be dug out by hand (postmortems 001 to 011 in this repo). Several of the worst cases were `claude -p` runs launched by hooks or background jobs without isolation. Some of them fired the same hooks again and recursed, and some wrote no transcript at all. A cleanup driven by the startup prototype cut a fresh session's startup from 130,998 to 83,455 tokens, but only after a manual audit. Existing menu bar apps report the remaining percentage and stop there. None shows where the tokens went, and none warns while a runaway is still small.

Joe plans to open source the app and promote it. What sells it is the inspection (the Timeline and Startup views), then the tuning, then proof of how many tokens the tuning saved. The app should take every reasonable chance to show those views.

## Decisions Joe made

- **Scope.** Claude Code only, now and later. Subscription users only, with no API-key mode.
- **Open source**, in its own repo, named **Claude Ledger** (`claude-ledger`). Joe wants "Claude" in the name because the app only works with Claude.
- **Approval rule.** The app changes nothing without the user's approval. Any change it makes can be undone.
- **No password prompts.** Installing and running the app must never cause repeated Keychain password dialogs or trip any security warning.
- **Privacy.** No telemetry and no uploads. Everything stays on the Mac. The app ships a clear, strong privacy policy.
- **Inform first.** Alerts and findings report what is happening and what it costs. They never open with "remove this". Mitigation (tuning) comes before disabling, and disabling comes before uninstalling.
- **Finding options:** Acknowledge (don't warn again), Track (bring it back once there is more history), Take action (open the detail view with the tools).
- **Runaway alerts only inform.** The one action they can offer is Pause, which is light and fully reversible.
- **Signals, monitors and incidents.** Signals are collected all the time and never alert on their own. A monitor turns a signal into an incident when it crosses a threshold.
- **Warning-level incidents send a notification** as well as critical ones.
- **The gap metric** (quota used minus what transcripts account for) is part of the app, to catch spending that leaves no transcript.
- **Menu bar title** shows quota left, reading each window from the newer of the usage-API poll and the newest ledger meter sample.
- **The dropdown** is the approved popover design (`docs/ui/mockups/earlier/cp3-popover.html`, 2026-11-19), detailed in [DECISIONS.md](../ui/DECISIONS.md).
- **Clicking a project in the dropdown** opens the dashboard on the Timeline, filtered to that project and to the range picked in the dropdown. The dropdown does not drill down in place.
- **The dashboard opens on the Timeline in live mode.** Live and history are one view: it follows "now", and becomes the history view when the user scrolls back or picks a range.
- **Dashboard sidebar:** Timeline, Startup, Config, Incidents, Quota. Settings lives in the gear menu.
- **First-run setup** as described below, including a step that shows the user's transcript retention setting and suggests keeping transcripts longer.
- **Transcripts stay with Claude Code.** The app keeps no copy of conversation text.
- **Architecture:** a Swift app with the existing ledger service compiled in (approach 1 below).

## Goals

1. Quota left is in the menu bar within one minute of first launch, with no password prompt.
2. Every API call in the user's transcripts is in the ledger with its exact token counts, attributed to project, session, subagent, model and tool.
3. The Timeline answers "where did my quota go" for any range, down to a single call, and the Startup page itemizes any session's or subagent's startup cost.
4. A runaway (recursion, an unisolated spawn, a spending spike, or a growing gap) raises an incident within 10 minutes of starting.
5. Each installed plugin, skill, hook and MCP server shows its per-session token cost next to how often it was used, and every change the user makes through the app is logged with the tokens it saved since.
6. All of this works on a Mac with no network access other than the two Anthropic endpoints in the privacy rules.

## Non-goals

- Other AI tools, other providers, and API-key billing.
- claude.ai web, desktop and phone usage. It appears only as part of the gap.
- Syncing or merging data across Macs.
- Stopping or killing processes on its own. Pause happens only when the user clicks it.
- Week-over-week startup comparison (ticket agent-harness-an9) and the 6-hour allowance (agent-harness-ggb). Both stay in the backlog and can follow v1.

## Anti-goals

- **A monitor that needs monitoring.** Password prompts, security warnings, high CPU or noisy alerts get the app uninstalled.
- **Confident wrong numbers.** A breakdown either matches the recorded total or states how far off it is. A value that wasn't measured shows a dash placeholder with the reason.
- **A shadow copy of people's conversations.** The app stores numbers, offsets and names, not message text.
- **Breaking Claude Code.** No hook, setting or credential change may stop a session from working, and every one can be undone.
- **Upsell framing.** No "you should uninstall X".

## Privacy and security rules

These rules bind every part of the build.

1. **Network.** Two outbound calls, both to Anthropic and both with the user's own token. Nothing else leaves the Mac, including crash reports and update checks. Updates come through Homebrew.
   - **Quota:** `GET https://api.anthropic.com/api/oauth/usage` with header `anthropic-beta: oauth-2025-04-20`, every 5 minutes.
   - **Token counting:** `POST https://api.anthropic.com/v1/messages/count_tokens`, used to measure startup and config costs. It sends only configuration blocks: the system prompt, instruction files, and skill, command, agent and tool listings. Claude Code already sends these to Anthropic in every session. It never sends conversation content, meaning the first user message, a subagent's task, or any inherited messages. Their size is the request's recorded input total minus the counted blocks, so they still appear in the breakdown as one row. Each distinct block is counted once and cached by content hash, so calls happen when a config item changes or a new kind of startup appears, not per session. The startup prototype already counts this way with the OAuth token. The privacy policy names this call and what it sends.
2. **Credentials.** The app reads the OAuth access token by running `/usr/bin/security find-generic-password -s "Claude Code-credentials" -w`. On 2026-12-01 this returned the item on Joe's Mac with no prompt. The app never refreshes, writes or caches the token on disk, and never uses the refresh token. When the access token has expired, the menu bar shows "Sign-in expired" and the dropdown offers a **Sign in** button. The button runs `claude auth login` as a child process of the app, which opens the browser; the user signs in there, Claude Code writes the new token, and the app reads it on the next poll. The app only starts this on the user's click and never handles the credentials itself. ClaudeBar refreshes tokens itself, and its issue #593 shows one refresh narrowing the token's scopes and breaking claude.ai connectors. Why other monitors prompt for a password repeatedly is a hypothesis, not tested: they read the item in-process from an app that is not on its access list, and Claude Code rewrites the item when it refreshes, which clears any "Always Allow".
3. **Permissions.** Notifications only. No admin password, Full Disk Access, Accessibility, Automation or Screen Recording. Everything the app reads lives in the user's home folder.
4. **Changes to Claude Code files.** These are hooks, settings values, and disabling or uninstalling plugins. Each one shows the exact diff, applies only on the user's click, backs up the file first, and appears in a change log with Undo.
5. **Local transport.** The app and the service talk over a Unix domain socket in `~/Library/Application Support/Claude Ledger/`, with mode 0600. That keeps other user accounts out. It does not keep out other apps running as the same user, so the socket API exposes nothing a same-user process couldn't already read from `~/.claude`, and every write to Claude Code files stays in the Swift app behind an approval screen. The app is not sandboxed, since it must read `~/.claude`, so it has no container folder. No TCP port is opened.
6. **Signing.** The app and the bundled service binary are signed with a Developer ID and notarized. The app is distributed as a Homebrew cask and started at login through `SMAppService`.
7. **Privacy policy** in the repo and in the app's About screen. It lists every file the app reads, both network calls and what they send, and what is stored.

## Approaches considered

1. **Swift app with the ledger service compiled in (chosen by Joe).** The menu bar, dropdown, notifications and login item are SwiftUI. The dashboard is a native window holding a web view that runs the Timeline and Startup code already approved. The existing Bun/TypeScript ledger service is compiled to a single executable with `bun build --compile`, about 60 MB, and runs as a login agent. It reuses everything that works today: ingest of 32,542 transcripts, the quota fit and alerting. It costs two languages and a larger download.
2. **All native Swift.** One small binary and no background service, which is the easiest app to trust. It means rewriting ingest, the ledger, the fit and alerts, and rebuilding the Timeline in Swift Charts, which does not handle hundreds of thousands of marks on a zoomable timeline well. About twice the build time. Not chosen.
3. **Electron or Tauri, all TypeScript.** Dropped before comparison. Joe wants Swift, and menu bar apps built this way feel less native.

## Architecture

```mermaid
flowchart LR
  subgraph Mac
    CC[Claude Code] -->|writes| T[(Transcripts ~/.claude/projects)]
    CC -->|hooks, opt-in| S
    KC[(Keychain item)] -->|/usr/bin/security, read only| S
    T -->|tail, parse once| S[Ledger service, Bun binary]
    CFG[(settings, plugins, skills, MCP, CLAUDE.md)] -->|fingerprint + measure| S
    P[Process table] -->|poll| S
    S --> DB[(ledger.db, SQLite)]
    S <-->|Unix socket| A[Swift app]
    A --> MB[Menu bar + dropdown]
    A --> N[Notifications]
    A --> W[Dashboard window, web view]
  end
  S -->|GET oauth/usage every 5 min| API[api.anthropic.com]
```

- **Swift app.** It owns the menu bar title and dropdown, notifications, the dashboard window, first-run setup, Settings, and every write to Claude Code files, because those go through approval screens. It requires macOS 13 or later. It registers the service as a login agent with `SMAppService.agent(plistName:)`, with the plist in `Contents/Library/LaunchAgents`, and registers itself for login with `SMAppService.mainApp`. When either returns `.requiresApproval`, setup and Settings show that state and a button that opens Login Items in System Settings.
- **Ledger service.** It owns ingest, the database, the quota poll, the fit, signals and monitors, config measurement, and process watching. It never writes outside its own data folder. It serves a small JSON API over the socket.
- **Dashboard web view.** The window's `WKWebView` loads the web UI through a custom URL scheme handler. The handler serves bundled files and forwards API calls to the socket, so the web view never needs a network port. Pages and API paths share one scheme and host, so every `fetch()` is same-origin and uses relative URLs. If the spike shows WebKit mishandling `fetch()` to a custom scheme (POST bodies, for example), the fallback is a `WKScriptMessageHandler` bridge.
- **Hooks.** When enabled, each hook entry runs `curl --unix-socket '<absolute path>' -X POST ... || true`, with the path shell-quoted because `Claude Ledger` contains a space. A test runs the exact serialized command string, in the background with a short timeout. The command never starts `claude`, never blocks the session, and succeeds silently when the app isn't running. Entries carry a marker (`"__claude_ledger": true`) so the app can find and remove exactly its own.

## Data sources

| Source | What it gives | When |
| --- | --- | --- |
| Quota endpoint | 5-hour and weekly percentages, reset times. Ultra has no 5-hour window. | Every 5 minutes |
| Transcripts | One row per API call with exact usage, plus tool calls, subagent links, project, branch, model | Tailed continuously from saved byte offsets |
| Hooks (optional) | Session and subagent start and stop, tool calls, within a second | Real time, only if the user enabled them |
| Process table | Every `claude` process, its parent chain, start time, and flags such as `-p`, `--no-session-persistence`, `--setting-sources` | Polled every 10 seconds |
| Config | Installed plugins, skills, commands, agents, hooks, MCP servers, instruction files, and `cleanupPeriodDays` | When a file fingerprint changes |

Process watching uses `proc_listpids` and `proc_pidinfo` for the process list, parents and start times, and `sysctl(KERN_PROCARGS2)` for arguments. The kernel allows both for the user's own processes with no entitlement. Processes that exit or can't be read mid-poll are skipped and do not count as errors.

## Storage and caching

The ledger database is the cache. Each transcript is parsed once at ingest and the results are stored. Measured on Joe's Mac on 2026-12-01: 232 MB of database for 362,146 API calls and 274,391 tool calls from 32,542 transcripts totaling 15 GB, and a week of usage grouped by project in 42 ms.

1. **Startup profiles** are computed once per session and per subagent at ingest and stored, since a startup does not change once it has happened. Opening the Startup page is a lookup.
2. **Config costs** are stored under a fingerprint of each item's files and recomputed only when those files change.
3. **Conversation text** is not copied. The ledger stores each message's file and byte offset, and the Conversation tab reads the text from the transcript when it opens. A transcript Claude Code has deleted shows "transcript deleted by Claude Code on (date)", while its numbers remain.
4. **Queries** fetch only the visible range. The prototype's habit of inlining all data into a 15 MB page is dropped.
5. **Parser versions.** Each derived table records the parser version that built it. When an update changes parsing, the service rebuilds rows from the transcripts that still exist, in the background, and swaps each transcript's rows in one transaction. Rows whose transcript Claude Code has deleted are kept as they are, tagged with the parser version that made them, so retained history never shrinks.
6. **Rollup tables** (hourly or daily summaries) are left out until a query is measured above 200 ms (my call).

Retention: numbers are kept indefinitely. The database holds about 640 bytes per API call, indexes included. Settings shows the database size and offers to drop detail rows older than a chosen age while keeping daily totals.

## Menu bar and dropdown

- **Title** (Joe: quota left; the rest is my call): two Lucide icons, `calendar-days` for the week and `clock-5` for the 5-hour window, each followed by its whole percent left with no "%" sign, zero-padded to two digits and clamped to 00 through 99 for display only (100 shows 99), as `[calendar-days] 07  [clock-5] 55` (Joe, 2026-12-08; it replaces the `wk 11% · 5h 22%` text). Both windows show whenever both are known, the one with the least left first (the 5-hour window on a tie; changed from "the window that runs out first at the current pace" at Joe's request on 2026-12-07). When only one window is known (Ultra has no 5-hour window, or a reading has expired) only that icon and number show. The service sends `text` (the full string, such as `wk 7% · 5h 55%`), the least-left window's `window`, `leftPct` and `level`, and, when both are known, `primaryText` (the least-left part) and `second` (`window`, `leftPct`, `level`, `text`); the app draws the icons itself. Each icon and number is green when healthy, amber below 25% left and red below 10% (Joe, 2026-12-08). "Sign in", "Sign-in expired", "…" and "—" stay text. A red badge beside it counts open incidents plus new findings (Joe, 2026-12-01).
- **Dropdown:** the approved popover. From the top: a header with a live indicator and an incident banner, Recent insights with a pager, burn rate, meters for Week, Today and the short window, Projects, and a footer with the account chip and icons for incidents, dashboard and the gear menu. Full detail is in [DECISIONS.md](../ui/DECISIONS.md).
- **Budget target:** 95% used at reset, rising to 100% in the last 24 hours.
- **Project click** opens the dashboard as described above.

## Dashboard pages

Layout A: a sidebar plus a detail pane with breadcrumbs. Timeline and Startup share one set of controls (time range, project, numeric filters), and moving between them keeps those settings.

1. **Timeline.** Opens live. Covers everything in the prototype's final state: Datadog-style time picker, project filter, legend chips as filters, a "Plot everything" switch, side drawers for sessions and subagents with a Conversation tab, sticky round headers, and URL state. Calls that have no transcript appear as an "unexplained usage" band at 5-minute resolution, sized from the gap.
2. **Startup.** As in the [startup tab spec](2026-11-30-startup-tab-design.md): the session list, the four-listing breakdown, and a check of each breakdown against the recorded request size.
3. **Config.** Every installed plugin, skill, command, agent, hook, MCP server and instruction file, with its startup tokens, how often it was used in the last 30 days, and any open finding. Findings, Track, and the tune, disable and uninstall tools live here.
4. **Incidents.** Open and recent incidents, each with its timeline, plus the list of monitors with their thresholds, editable.
5. **Quota.** Weekly history, the daily budget and pace, the gap over time, and the savings ledger. The savings ledger lists each change made through the app, its date, and the startup tokens saved per session since, measured from sessions before and after the change.

Pages 3 to 5 have no mockups yet. They follow the visual language of the approved popover and startup mockups, using the `hallmark` and `dataviz` skills, and each gets a mockup Joe approves before it is built.

## Signals, monitors and incidents

Signals are always collected and never alert on their own. A monitor has a warning threshold, a critical threshold and a debounce rule. Crossing a threshold opens an incident. Warning incidents send a quiet notification, and critical incidents send a second notification with sound. Each notification has Snooze.

Default monitors (thresholds are my call):

| Monitor | Signal | Warning | Critical |
| --- | --- | --- | --- |
| Spending speed | Weighted tokens per minute, per session and overall | 3× the user's p95 | 6× the user's p95 |
| Recursion | A `claude` process whose parent chain includes another `claude` and that fires hooks | Any occurrence | Chain depth 3 |
| Gap | Quota used minus transcript-accounted use, this week | 5% of the week | 10% of the week |
| Projection | Projected use at reset at the current pace | Reaches 100% before reset | Runs out more than a day early |

For the first 7 days, before p95 values exist, spending speed uses fixed fallback thresholds. The gap monitor stays off until the fit is ready. All monitors can be edited or turned off in Settings.

**The gap and the fit.** The gap needs a tokens-per-percent factor for each user. The service fits it from quota readings against ledger totals, using only calibration intervals with independent evidence that nothing was hidden: every `claude` process the watcher saw in the interval wrote a transcript. Otherwise steady hidden spending would be absorbed into the factor and the gap would read zero. Joe's factor is about 7.98M weighted tokens per percent, but it differs by plan and must be fitted per user. Once the fit is confident, the factor is frozen. It is refit only from new clean intervals and never during an open incident. The gap stays hidden until there are enough clean intervals, about 3 days of normal use (my call), and shows its error margin once visible. If clean intervals never add up to enough, the gap shows "can't calibrate yet" and does not guess. Startup savings are counted directly in tokens and do not need the fit.

**Pause.** Offered on runaway incidents only. It sends `SIGSTOP` to the process tree and Resume sends `SIGCONT`. Before signaling, the service writes each paused process's PID and start time to the database. Resume, and the service's startup after a crash, check both values before sending `SIGCONT`, to avoid signaling a reused PID. On startup the service resumes any pause still recorded and notes this in the incident. Signaling a tree is not atomic, because a process can fork while it is being stopped. Pause therefore stops the root first, then repeats the walk until no unstopped descendants remain or 3 passes have run, and reports any it missed. All of this is best effort, and the tests cover forks, exits, and a service crash while paused. A request in flight when Pause hits may time out, and Claude Code may retry it after Resume. The confirm dialog says so.

## Findings

A finding is an installed item whose cost seems out of line with its use. It opens with cost and evidence, for example: "Firecrawl adds 4,700 tokens to every startup. Its tools ran in 2 of your last 140 sessions."

- **Acknowledge** hides it. It comes back only if the cost changes by more than 25% (my call).
- **Track** keeps watching. It comes back after the item has loaded in 20 more sessions or after 14 days, whichever comes first (my call).
- **Take action** opens the item in Config. The tools are ordered lightest first: tune it (an environment variable, turning off unused skills, deferring tools, limiting it to some projects), disable it, uninstall it. Each uses the approved diff-then-Apply flow (`mockups/earlier/fix-flow.html`) and can be undone.

A newly installed item has little history, so its first finding says so and offers Track first.

## First-run setup

1. **Welcome and privacy.** What the app reads, the two Anthropic calls, nothing uploaded anywhere else, and a link to the privacy policy.
2. **Quota.** The token is read and the quota fetched. The menu bar shows the number.
3. **Transcript retention.** Shows the user's current `cleanupPeriodDays`, how many days of history that gives, and how much disk the transcripts use. It suggests 365 days, with the exact settings diff and Apply or Skip. Claude Code's default is 30 days, per its `claude-directory` docs, checked 2026-12-01.
4. **History.** Backfill of existing transcripts with a progress bar. It continues in the background if the window is closed.
5. **Hooks (optional).** Off unless chosen. Shows the exact entries to be added, with Apply or Skip. Without hooks the app is a few seconds behind live.
6. **Notifications and login.** The macOS notification request, and a start-at-login switch that is on by default.
7. **First payoff.** When backfill finishes, the app opens the Startup page on the most recent session with one headline, for example "Your sessions load 131K tokens before you type anything".

## Repo and migration

New repo `joeblackwaslike/claude-ledger`:

- `app/` holds the Swift app (SwiftUI, an Xcode project or a Swift package).
- `service/` holds the ledger service, moved from `ops/quota-ledger` with its git history (`git subtree split`).
- `web/` holds the dashboard UI, starting from `docs/ui/prototype/`.
- `docs/` holds this design, the startup spec, mockups and DECISIONS.md, moved from agent-harness.

Joe's running ledger (`~/.claude/quota-ledger`, launchd job from the agent-harness main checkout) keeps running until the app replaces it. The app imports the existing `ledger.db` on first run, so Joe loses no history. agent-harness keeps a pointer to the new repo.

New code starts from spinup-ts for the TypeScript parts, following Joe's standing rule. The service already exists, so spinup-ts is applied with `spinup-ts:update` instead of a fresh scaffold. Library choices come from `joe-stack-preferences`.

## Starting point and build calls

These answer the questions a builder reviewer raised on 2026-12-01. All are my calls, not Joe's.

**What exists versus what is new.** `ops/quota-ledger` (Bun, phases 1 and 2) already has transcript ingest, the ledger schema, the quota fit, budget, thresholds, alerts, notification hooks, side ledgers for runs with no transcript, and a JSON API. It is ported, not rewritten. Four existing parts change:

- `src/meter.ts` reads quota from the `anthropic-ratelimit-unified-*` headers of a one-token API call. It is replaced by the usage endpoint poll, which spends no quota.
- `src/token.ts` reads a separate Keychain item (`quota-ledger-oauth`) that Joe created. It is replaced by the read-only `Claude Code-credentials` path in the privacy rules.
- `src/api.ts` serves over TCP port 47470. It moves to the Unix socket.
- The existing alerts become monitors and incidents.

These are new: the process watcher, config measurement, findings, incidents with Pause, startup profiles at ingest, and the whole Swift app. The startup and timeline code in `docs/ui/prototype/` is the reference implementation. Its counting logic is ported into the service, and its page code is rebuilt in `web/` to query by range instead of inlining data.

**Spike first.** Phase 0 is a go/no-go spike. It builds a signed, notarized app that registers the `bun build --compile` service with `SMAppService`, talks over the socket, and reads the Keychain item with no prompt on a clean VM. If the compiled binary can't be notarized, the fallback is to bundle the official signed `bun` runtime with the service's JavaScript. Approach 2 is the last resort, and it comes back to Joe before anyone builds it. The spike must also show:

- The Bun version is pinned, the service is compiled before signing, and it is signed with hardened runtime and a timestamp before the app is signed. The spike finds the smallest set of entitlements the compiled binary needs by running it, without assuming `allow-jit` alone is enough. A quarantined, notarized build then launches on a clean Mac.
- The service reads the Keychain item with no prompt, with the service as the caller, on a fresh install with credentials Claude Code just created, and again after Claude Code refreshes the token.
- `fetch()` from the dashboard page to the scheme handler works for a relative GET and a JSON POST.
- `claude auth login` completes from the app. The app runs it once, in a pseudo-terminal, so a code can still be pasted if the browser hand-back fails. It prints "Paste code here if prompted" on every run, so that line triggers nothing. The dropdown shows a waiting line with an optional code field and Cancel, and clears when the process exits.

**Where the work happens.** First create `joeblackwaslike/claude-ledger` as a private repo, move the service with its history and the docs into it, and do all later work there. It stays private until v1 works on a clean Mac. Making it public is Joe's call at launch.

**Cutover for Joe.** On first run the app copies `~/.claude/quota-ledger/ledger.db` into its own data folder with SQLite's online backup API, through a read-only connection, because the live database is in WAL mode and a plain file copy can miss committed rows. It then backfills only what's missing after the copy. It never opens the old file for writing. After the app's numbers match the old service's numbers for one day, the builder unloads the old launchd job and leaves the old files in place.

**Pace.** The pace is the trailing 6-hour burn rate, matching the dropdown's 6h burn view. The projection monitor uses the same formula.

**Unisolated and recursive.** A `claude` process counts as unisolated when it was started by another `claude` process, or by a hook or background job, without `--setting-sources ""`. That flag is what stops it loading the user's hooks, plugins and settings. Missing `--no-session-persistence` or `--strict-mcp-config` is reported in the incident but doesn't trigger it. Recursion is a chain of two or more `claude` processes under one root, each started through a hook. The process table can't show hook firing directly. A child counts as hook-started when its parent is a shell whose parent is a `claude` process. When hooks are enabled, hook events confirm it.

**No GitHub calls.** The existing service links branches to pull requests by running `gh pr list`, which sends repository and branch names to GitHub. The shipped service drops it to keep the two-endpoint rule. PR attribution can return later as an opt-in setting that names the call.

**Tuning in v1.** v1 ships only the tune options a file diff can express: environment variables in `settings.json`, turning a plugin off or on, moving an unused skill out of the loaded set, and limiting an MCP server to chosen projects through project-level config. Options with no documented setting are left out. A finding without a v1 tool says so and links to the item's docs.

## Left to the builder

- Build order and phasing, provided the menu bar and quota come first and every phase leaves something usable.
- Socket API shape, web view bridge details, and database schema changes beyond what is described here.
- Whether `app/` is an Xcode project or a Swift package with an app target.
- Chart rendering in `web/`, chosen with the `dataviz` skill.
- Exact copy for notifications, findings and setup screens. It goes through the `humanizer` pass.

## To verify before building

- The spike items listed under "Spike first".
- That `/usr/bin/security` reads the item without a prompt on a fresh Mac and on a second user account besides Joe's.
- How the usage endpoint behaves when the access token has expired, and how often Claude Code refreshes the token while idle.
- That `count_tokens` called with the subscription token uses no quota.

## Verification

- Ingest: replay fixture transcripts and match exact token sums, duplicates included. Weekly totals match today's ledger on the same data.
- Quota: recorded endpoint responses with and without a 5-hour window, an expired token, and the network down. The menu bar degrades without errors.
- No prompts: a clean macOS VM, a fresh install, 24 hours running, zero Keychain dialogs.
- Monitors: replay recorded runaways from the postmortems, and each opens an incident within 10 minutes of its start in the replay.
- Changes: each tune, disable or hook action applied and undone leaves the target file byte-identical to the original.
- Privacy: run with a network monitor for 24 hours and see only the two Anthropic endpoints.

## Open items

- Mockups for the Config, Incidents and Quota pages.
- The alert catalog beyond the four default monitors. Joe said the earlier catalog wasn't what he wanted.
- A popover mockup with the 5-hour meter for Pro and Max.
- Goal rescaling for light weeks (backlog).

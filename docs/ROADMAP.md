# Roadmap

Every feature in the [main design spec](specs/2026-12-01-claude-ledger-design.md), with its status. A feature is either built, or it has a tracker issue (`bd show <id>`). When a plan cuts scope, the cut feature gets an issue and a row here in the same commit. A phase counts as done when it is done against this table, not against its plan.

Status was last checked against the code on 2026-12-10.

## Built

| Feature | Spec section |
| --- | --- |
| Quota poll and menu-bar title (two windows, icons, colors) | Menu bar and dropdown |
| Dropdown popover: meters, burn rate, insights, projects, footer | Menu bar and dropdown |
| Budget target (95% at reset, 100% in the last 24 hours) and pace | Menu bar and dropdown |
| Ledger: every transcript call with exact tokens, attributed to project, session, subagent, model and tool | Goals, item 2 |
| Alerts: pace, 5-hour, runaway rate against the user's p95, fan-out, repeat tool, source spike | Signals, monitors and incidents |
| Startup page: session list, breakdown, check against the recorded request, Show all text tabs, `count_tokens` measurement | Dashboard pages, Startup |
| Sign-in, the socket API, legacy `ledger.db` import, signing and notarization | Architecture; Repo and migration |
| Settings changes with backup and an Undo log; start at login; privacy policy and About | Decisions Joe made; Privacy and security rules |

## Not built

| Feature | Spec section | Notes | Issue |
| --- | --- | --- | --- |
| Timeline page (live, drawers, Conversation tab read by byte offset, "transcript deleted" placeholder), sidebar and breadcrumbs, filters shared with the Startup page, dashboard opens on the Timeline, dropdown project rows open it filtered | Dashboard pages, Timeline; Decisions Joe made; Storage and caching, item 3 | The dashboard has only the Startup page; project rows have no click handler | spinup-ts-bootstrap-o86 |
| Unexplained-usage band on the Timeline | Dashboard pages, Timeline | Needs the gap | spinup-ts-bootstrap-tdn |
| Quota page: weekly history, budget and pace, gap over time, savings ledger | Dashboard pages, Quota | Needs the gap and Config measurement | spinup-ts-bootstrap-3pe |
| Gap computation (error margin, "can't calibrate yet"), incident model, Incidents page, editable monitors (spending speed with 7-day fallback, gap, projection), warning and critical notifications, Snooze, red badge | Signals, monitors and incidents; Dashboard pages, Incidents | The factor fit exists, the gap does not; the badge is always 0; its findings count comes with spinup-ts-bootstrap-0wo | spinup-ts-bootstrap-tdn |
| Pause a runaway process tree | Signals, monitors and incidents | The gear menu's Pause only mutes notifications | spinup-ts-bootstrap-9kq |
| Config page, per-item cost against use, findings and the tune, disable and uninstall tools | Findings; Dashboard pages, Config | | spinup-ts-bootstrap-0wo |
| Process watcher: recursion and unisolated-spawn monitors, optional hooks | Signals, monitors and incidents; First-run setup, step 5 | | spinup-ts-bootstrap-zs9 |
| First-run setup flow, steps 1 to 7 | First-run setup | Start at login and the privacy link exist in Settings, not as a flow | spinup-ts-bootstrap-2mk |
| Parser-version rebuild; database size and prune control in Settings | Storage and caching | | spinup-ts-bootstrap-n8n |
| Homebrew cask | Repo and migration | | spinup-ts-bootstrap-i9z |

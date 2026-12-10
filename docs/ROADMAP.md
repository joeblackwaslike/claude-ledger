# Roadmap

Every feature in the [main design spec](specs/2026-12-01-claude-ledger-design.md), with its status. A feature is either built, or it has a tracker issue (`bd show <id>`). When a plan cuts scope, the cut feature gets an issue and a row here in the same commit. A phase counts as done when it is done against this table, not against its plan.

Status was last checked against the code on 2026-12-10.

| Feature | Spec section | Status | Issue |
| --- | --- | --- | --- |
| Quota poll and menu-bar title (two windows, icons, colors) | Menu bar and dropdown | Built | |
| Dropdown popover: meters, burn rate, insights, projects, footer | Menu bar and dropdown | Built | |
| Budget target and daily pace | Menu bar and dropdown | Built | |
| Ledger: every transcript call with exact tokens, attributed | Goals 2 | Built | |
| Alerts: pace, 5-hour, runaway rate, fan-out, repeat tool, source spike | Signals, monitors and incidents | Built (as alerts, without the incident model) | |
| Startup page: session list, breakdown, check against the recorded request, Show all text tabs | Dashboard pages 2 | Built | |
| Timeline page, opening live, with drawers and URL state | Dashboard pages 1 | Not started | spinup-ts-bootstrap-o86 |
| Dashboard opens on the Timeline; project rows in the dropdown open it filtered | Decisions Joe made | Not started | spinup-ts-bootstrap-o86 |
| Quota page: weekly history, budget and pace, gap over time, savings ledger | Dashboard pages 5 | Not started | spinup-ts-bootstrap-o86 |
| Incidents page, incident model, editable monitors, gap and projection monitors, Snooze, red badge | Signals, monitors and incidents; Dashboard pages 4 | Not started (the factor fit exists, the gap does not) | spinup-ts-bootstrap-tdn |
| Pause a runaway process tree | Signals, monitors and incidents | Not started (the gear menu's Pause only mutes notifications) | spinup-ts-bootstrap-9kq |
| Config page, per-item cost against use, findings and the tune, disable and uninstall tools | Findings; Dashboard pages 3 | Not started | spinup-ts-bootstrap-0wo |
| Process watcher, recursion monitor, optional hooks | Signals, monitors and incidents; First-run setup 5 | Not started | spinup-ts-bootstrap-zs9 |
| First-run setup, steps 1 to 7 | First-run setup | Not started (phase 1 shows a notice banner only) | spinup-ts-bootstrap-2mk |
| Homebrew cask | Repo and migration | Not started | spinup-ts-bootstrap-i9z |

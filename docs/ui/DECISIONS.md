# Quota ledger UI: decisions so far

Joe's design decisions from the mockup sessions of 2026-11-13 to 2026-12-01, recovered from the session transcript on 2026-12-01. Mockups are in `mockups/` (startup tab, approved 2026-12-01) and `mockups/earlier/` (popover, incidents, fix flow, dashboard, first timeline). The large timeline checkpoints cp6 to cp73 stayed out of the repo because each inlines a day of data; the timeline prototype in `prototype/timeline/` contains their final state.

Where a later decision contradicts an earlier one, the later one wins.

## Menu bar title

Shows quota left (Joe, 2026-12-01). Since 2026-12-08 (Joe) the `wk`/`5h` text labels are two Lucide icons, `calendar-days` for the week and `clock-5` for the 5-hour window, and both windows show all the time with no "%" signs and zero-padded to two digits, shown from 00 to 99 (100 shows 99), for example `[calendar-days] 07  [clock-5] 55`. The least-left window comes first (5-hour on a tie; changed from "runs out first at the current pace" at Joe's request, 2026-12-07), and each icon and number is drawn in its own level color: red below 10% left, amber below 25%, otherwise green (Joe, 2026-12-08). When only one window is known (Ultra has no 5-hour window, or a reading has expired) the title shows just that icon and number. "Sign in", "Sign-in expired", "…" and "—" stay text. For each window the title uses the newer of the usage-API reading and the newest ledger meter sample, and treats any reading, polled or from the meter, whose reset time has passed as unknown, as is a meter reading with no reset time that is more than 30 minutes old (2026-12-07). "Sign-in expired" and "Sign in" win over any reading on purpose, so a stale number never hides a broken login. A red badge beside it counts open incidents plus new findings (Joe, 2026-12-01; it replaces the earlier dot). The parts marked Joe are his, including the icons, both windows always, green/amber/red, two digits and 00–99. The freshness rules and the exact cut-offs (amber below 25% left, red below 10%) are the assistant's proposal, not yet confirmed.

## Popover (approved: `earlier/cp3-popover.html`, 2026-11-19)

Top to bottom:

1. Header "Quota Ledger" with "Live · 4s ago". When incidents are open, a tinted banner sits under it, for example "2 active incidents · quota runs out ~5 PM ›". The banner color follows the worst open incident.
2. "Recent insights", with a small pager (`‹ 1 / 3 ›`) on the label row. Example insights: "Burning at 3x pace. One session took 38% of today's allowance" and "Fanned out 14 subagents in 10 minutes".
3. Burn rate: current rate, a 6h/24h toggle, a dashed target line, and change against 30 minutes and 1 hour ago. Hover shows a tooltip.
4. Three meters: Week, Today, and a short window. The short window is the 5-hour window on plans that have one, and the 6-hour view on Ultra (Joe, 2026-12-01). Today and the short window carry histograms, hourly and 15-minute, with hover. The histograms are short and can be turned off in settings. Verdicts are quiet text, never pills.
5. Projects: count of active projects, a 6h / Today / Week selector, a `#` / `%` toggle (the cp3 caption saying "M / %" is out of date), and rows sorted by usage with sparklines. Every project active in the last couple of hours appears. Project colors are pink, chartreuse, violet, copper, teal and indigo, with gray for temp folders and anything past six. No project color reuses a UI color, and a project keeps its color as it moves in the list.
6. Footer: an account chip (avatar, account name with "main" as the default, a quiet gray plan pill, and a chevron to switch accounts), then three icons. The incidents icon is a triangle with a count badge. The dashboard icon opens the window. The gear opens Settings, Pause alerts (15 minutes, 1 hour, 6 hours, 1 day, until turned back on) and Quit. Snooze is not in the footer.

Budget target: 95% used at reset, rising to 100% in the last 24 hours, which keeps a 5% cushion.

Drill-down order: project, then sessions, then model, agent and tool calls.

## Incidents (`earlier/cp2-incidents.html`, `earlier/incidents-ui.html`)

- An incident outlives a notification, as in Datadog or PagerDuty.
- The entry point is the tinted banner (option A). The header pill and the top-incident row were not chosen.
- The list slides in inside the popover. Active incidents come first, marked Open or Acked, and resolved incidents from the last 7 days sit below.
- The detail view shows the status, four key numbers, a trend, and a timeline that includes the user's own acks and snoozes. Acknowledge, Snooze and Resolve sit at the bottom.
- Snooze belongs on each notification. Settings will cover debounce rules such as "N times in M minutes".

## Findings and fixes

Joe's rule (2026-12-01): nothing changes without the user's approval, and the app informs before it suggests.

- A finding shows the cost and the evidence of use first. Its options are Acknowledge ("don't warn me again"), Track (it resurfaces once there is enough history) and Take action (opens the detail view).
- The detail view holds the tools, ordered from lightest to heaviest: tune (an environment variable, turning off unused skills, deferring tools, limiting to some projects), then disable, then uninstall. Every action has undo.
- The fix flow in `earlier/fix-flow.html` keeps its show-the-diff-then-Apply gate (approved 2026-11-23). It runs only when the user starts it.
- Runaway alerts only inform. The one action they may offer is Pause, which suspends the process tree and is fully reversible with Resume.

## Dashboard window

Layout A: a sidebar plus a detail pane with breadcrumbs (2026-11-19). The Timeline and Startup tabs live here (see the startup tab spec).

## Timeline (final state in the prototype)

- Clicking opens a side drawer. Clicking never re-centers the view.
- The start view is Today. "Busiest 2h" is a preset.
- There is a Datadog-style time picker and a project filter, all projects by default.
- Legend chips are the filters: everything shows by default, a click focuses one item and dims the rest, and hover offers "only".
- A "Plot everything" switch adds calls and messages next to the subagent view.
- The session drawer mirrors the subagent drawer. It has a Conversation tab with filters by tool, message type and tokens, sorting by time or tokens, active time with idle gaps removed, and the local directory.
- Token counts are always real API counts. Word, character and line counts appear nowhere.
- Errors go in one box with a simple red icon. A call that didn't run is labeled "Blocked".
- Round headers stick while scrolling. The URL restores the selected subagent and tab.

## Still open

- Whether clicking a project in the popover opens the dashboard or drills down inside the popover.
- What the dashboard sidebar holds beyond Timeline and Startup: Overview, Insights, Incidents, History.
- The alert catalog. Joe said it isn't what he wants yet.
- Rescaling the goal for light weeks, parked in the backlog.
- A mockup of the popover with the 5-hour meter for non-Ultra plans.

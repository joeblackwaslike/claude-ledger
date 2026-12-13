# Timeline page in the app

Status: draft, 2026-12-11. Tracked as bead `spinup-ts-bootstrap-o86`.

## Why

The Timeline is the dashboard's main page in the [design spec](2026-12-01-claude-ledger-design.md) ("Dashboard pages", item 1), and the dashboard is supposed to open on it. Today the dashboard has one page, Startup. Joe approved the look and behavior as a working prototype, and it has to come over unchanged. The last attempt to rebuild it from screenshots drifted from what he had approved.

## What Joe approved

The prototype in [docs/ui/prototype/timeline](../ui/prototype/timeline/), built by `build.sh` from the live ledger. It is the November 24 build, recovered and confirmed by Joe on 2026-12-10, with one change he asked for: it opens on the past hour, live. Its behavior is listed in [DECISIONS.md](../ui/DECISIONS.md) under "Timeline". In short:

- A Datadog-style time picker, with relative ranges, "Busiest 2h", and a reset button that returns to the past hour, live.
- A project filter, all projects by default.
- Legend chips that act as filters: everything shows by default, a click focuses one item and dims the rest, and hover offers "only".
- A "Plot everything" switch that adds calls and messages next to the subagent view.
- Clicking a session or subagent opens a side drawer and never re-centers the view. The session drawer mirrors the subagent drawer and has a Conversation tab with filters by tool, message type and tokens, sorting by time or tokens, active time with idle gaps removed, and the local directory.
- Real API token counts only. Errors in one box with a red icon. A call that didn't run is labeled "Blocked".
- Round headers that stick while scrolling. The URL restores the selected subagent and tab.

Decided with Joe during this design:

- **The approach is a port.** The prototype's client script (`timeline-client.js`, about 1,270 lines) becomes the Timeline page, converted to TypeScript that passes the repo's checks. Its drawing and interaction logic stays as it is. `tl-engine.js` in the same folder is an older copy of the same script and is not ported. Rewriting it as new components and running the prototype's generator inside the app were both rejected: the first risks drifting from the approved look, the second bakes megabytes of conversation text into a file and can't be live.
- **The sidebar shows only pages that exist**: Timeline and Startup after this work. Config, Incidents and Quota are added when each one is built.

## How it works

### Service

Three new GET routes in `src/service/src/api.ts`, next to the existing ones:

1. **`/timeline?from=&to=&project=`** returns everything the page draws for a time range: the sessions with their 15-minute buckets, main agent and subagents (the shape `timeline.ts` prints today), each session's metadata (the shape `sess-meta.ts` adds), and the concurrency, burn and stats series `gen-timeline.ts` computes. `from` and `to` are ISO timestamps, like the existing `/startup` routes; times inside the response are epoch milliseconds, as in the prototype. `project` is the raw `usage.project` value, the same strings `/projects` returns. Without it the route covers all projects. The grouping rules stay the same as the prototype's, including the claude-mem lane and the "temp folders" lane for ULID-named projects. Those lanes only change how sessions are drawn, not what the filter matches. They merge many sessions, so, as in the prototype, they have no conversation data and their drawer shows numbers only. Responses carry full session and agent ids; the prototype cut them to 8 characters, which the routes below can't look up. The route computes everything per request with no cache; the ledger answers a week grouped by project in about 42 ms. Ranges longer than 31 days get HTTP 400.
2. **`/timeline/session?session=&from=&to=`** returns one session's conversation data: the main conversation and every subagent's description, prompt, steps, result, parent and children (the shape `agent-detail.ts` writes per session, the prototype's `DETAIL[session]`). Steps are limited to the requested range, so a session that ran for days doesn't send its whole history. The session's opening prompt is always included, read from the start of the transcript, even when the range starts later. Tool output is not included. The timeline drawing needs this data as well as the drawer: subagent bars are named from its descriptions, nesting comes from its parents and children, and "Plot everything" draws its steps. So the page requests it for every session in view as soon as `/timeline` returns, and redraws as each one arrives.
3. **`/timeline/output?session=&agent=&tool=`** returns one tool call's output when the user expands that call. `tool` is the tool-use id. `agent` is set when the call is in a subagent's transcript, the same `session`/`agent` pair the `/startup/output` route takes.

The drawer routes read transcript text from disk when they're called. For a main session, the offsets are a seek index: the route reads from the end of the last row before the range (or the start of the file) to the start of the first row after the range (or the end of the file). The ledger only holds assistant replies, so these bounds are what bring in the user lines around them: the message that opens each round comes after the previous reply, and the tool results of the last reply in range come before the next one. Before seeking, the route checks that the line at each stored offset is the assistant reply its row describes. If it isn't (the file was replaced or cut), the route reads the whole file and drops the session's stored offsets so the backfill recomputes them. Subagent transcripts are small and are read whole. A subagent's parent is whichever subagent transcript contains the call that started it, and otherwise the main session, so a subagent started before the range still nests correctly. The ledger copies no conversation text, as the design spec's "Storage and caching" item 3 requires.

The routes find transcript files only through paths stored in the ledger, never from request text. `session`, `agent` and `tool` must match the id formats Claude Code writes, or the route answers HTTP 400. A tool result that says its full output was saved to a file is followed only when that file's real path, with symlinks resolved, lies under `~/.claude/projects` or the system temp folder.

Each tool call in the step data carries its id, whether it failed, whether it was blocked, and a short reason (the first line of the error, at most 200 characters). The page needs the blocked flag and the reason before anyone expands the call, so the service applies the prototype's own check for blocked calls, which reads the output text. The output itself is fetched only on expand.

### Storage

- The `usage` table gets two columns, the transcript file and the byte offset of the line each row came from, added the same guarded way `ledger.ts` already adds columns. Ingest fills them for new rows. When a later line for the same message replaces a row (the upsert in `ledger.ts`), the file and offset move with it, so they always point at the line whose numbers the row holds.
- Rows already in the ledger get their file and offset from a background pass over the transcripts that still exist. The pass runs at every service start and only reads sessions that still have rows without an offset, so offsets dropped by a drawer read (below) are filled again. Until that pass reaches a session, its drawer reads the transcript from the start.
- A drawer whose transcript is gone shows "Transcript deleted by Claude Code" and the date of the session's last row in the ledger. The session's numbers still show on the Timeline.

### Web page

- The ported page lives in `src/service/web/src` as its own modules, routed by the existing hash routing in `state.ts`, and fetches through `api.ts`.
- `ViewState` in `state.ts` grows to cover the Timeline. `tab` becomes `"timeline" | "startup"`, `from`, `to` and `project` stay shared between the pages, and new fields hold the Timeline's selected session or subagent and drawer tab. Live is the existing `moving` flag: a range that follows "now".
- **Live** means the page refetches `/timeline` for the visible range every 5 seconds while it follows "now", and stops when the user scrolls back or picks a past range. On each refresh it refetches `/timeline/session` only for sessions whose end time or total changed. As the design spec says, live and history are one view.
- The page's CSS is the prototype's full stylesheet: the `<style>` block from `base.html` plus the Timeline and drawer rules `gen-timeline.ts` appends. It is scoped so it doesn't change the Startup page.
- The drawer renders Markdown and highlights code with marked, DOMPurify and highlight.js, which the prototype loaded from a CDN. The page bundles the same libraries instead; highlight.js uses its common-languages build.
- Empty ranges work. A range with no sessions shows the axis and an empty-state line, and a range with one session, with or without subagents, draws normally. The prototype assumed at least two sessions in places, and those spots get guards.
- Refreshes rebuild everything the drawing derives from the data, such as the tool-name list and the context maximum. Selection is kept by full id, not by position, and a response for a range or project the page has since left is dropped.
- History works by moving the loaded range. Scrolling or panning past the edge of the loaded data sets a new range in the view state, and the page loads it. "Busiest 2h" and the minimap look only at the loaded range.
- Token figures follow the prototype. Figures that come from the API show as they do there, and the figures the prototype estimates from text length keep its estimate marking.
- Times show in the Mac's local time zone. The prototype shifts every time by a fixed five hours through its `et()` helper (used by `clock`, `when` and the axis labels), and that goes.

### Dashboard shell

- The sidebar in `web/index.html` lists Timeline, then Startup. Breadcrumbs above the detail pane show the page, then the selected session or subagent.
- The dashboard opens on the Timeline, live.
- The time range and project carry over when moving between Timeline and Startup, as the design spec's "Dashboard pages" intro requires.
- **Dropdown project rows.** Clicking a project in the menu-bar dropdown opens the dashboard on the Timeline, filtered to that project and to the range picked in the dropdown. This is a change to the Swift app in `src/app`: project rows become clickable, the row's raw project name and the dropdown's range go into the dashboard URL's hash, and `DashboardWindow` loads that hash even when the window is already open. A dropdown range that ends now opens live. Rows with no project name are not clickable.

## Calls I made

- Session metadata comes from transcripts at request time, as the prototype does, cached in memory per transcript file and its size, so a session that is still running is read again when it grows. The repo comes from `git remote get-url origin`, run through the hardened `git` helper in `src/startup/settings.ts`. PR numbers, titles and states come from `gh pr list`, run without blocking the service, with a 5-second timeout, and cached for 10 minutes per repo and branch. The service looks for `gh` in `/opt/homebrew/bin` and `/usr/local/bin`, because launchd's `PATH` has neither. If `gh` is missing or fails, the session shows no PRs.
- `gh pr list` is a network call to GitHub that sends the repo and branch names, and the service has made only Anthropic calls until now. `PRIVACY.md` gets that call, the transcript reads for the Timeline, the `git remote` read, and the check for a plan file under `~/.claude/plans`.
- Live updates poll every 5 seconds. Neither the page nor the service polls or pushes today, so this is new.
- The response shapes copy the prototype's, so the ported script keeps reading the data it reads today. Field names can be tidied in the port as long as every field keeps its meaning.
- Three new web dependencies: marked, DOMPurify and highlight.js, bundled into the page. The approved drawer renders Markdown, and the shipped app loads nothing from the network. Nothing new goes into the service.
- The live poll never overlaps itself, and it fetches at most 4 sessions' conversation data at a time.

## Out of scope

- The unexplained-usage band, which needs the gap metric (`spinup-ts-bootstrap-tdn`).
- The Quota page (`spinup-ts-bootstrap-3pe`) and the Config and Incidents pages.
- Parser-version rebuilds (design spec "Storage and caching" item 5). The offset backfill here is not that mechanism.
- The Startup counting failure (`spinup-ts-bootstrap-46w`).

## Constraints

- Tests use synthesized transcripts and ledger rows. No real transcript text, ledger data, or generated pages get committed.
- The work lands as stacked pull requests, each under about 400 hand-written lines: service and storage first, then the page, then the shell and the dropdown.
- The service only reads transcripts. It never writes to `~/.claude`.

## Done when

- The app's dashboard opens on the Timeline, live, showing the past hour from the real ledger, and looks and behaves like the prototype `build.sh` produces from the same data.
- Opening a session and a subagent drawer shows their conversations, and expanding a tool call shows its output.
- A session whose transcript was deleted shows the placeholder in its drawer and its numbers on the Timeline.
- Scrolling back to an earlier day works and leaves live mode, and the reset button returns to live.
- Clicking a project in the dropdown opens the Timeline filtered to it.
- Tests cover the three routes, offset recording at ingest, the backfill, and the deleted-transcript case, using synthesized fixtures.

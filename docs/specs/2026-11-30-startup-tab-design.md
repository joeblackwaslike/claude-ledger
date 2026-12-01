# Quota ledger: timeline page with a Startup tab

Status: approved by Joe 2026-12-01, not built. Building waits until the whole app is specced, since this is one view of the larger menu bar app. Mockups and prototype code: [docs/quota-ledger/ui](../../quota-ledger/ui/README.md).

## Why

Every Claude Code session and every subagent pays a cold-start cost before doing any work. That cost covers the system prompt, tool definitions, the skill, command and agent listings, hook output and instruction files. The November cleanup cut a fresh main session from 130,998 to 83,455 tokens. That was measured by hand, with throwaway scripts and a static page. Joe wants a permanent view, so the next regression shows up when it happens and doesn't wait for a hand audit.

He also wants it to work like the timeline prototype. It opens on the most recent session, he narrows by time and project, sorts, filters on numbers, and clicks into one session or subagent to see what its startup was made of.

## Decisions Joe made

- **One page, two tabs.** The timeline becomes a page served by the quota-ledger service, with a Timeline tab and a Startup tab that share one set of controls. Switching tabs keeps the range, project and filters.
- **The single-session breakdown design**, not the before/after comparison. The approved page is `.superpowers/startup-views/profile-7e1c3a56.html`, and it is the visual reference for the breakdown.
- **Controls at the top:** a point in time and a time range, a project filter, filters on any numeric metric, sort by tokens or time, and a switch between session startup and subagent startup. The page opens on the most recent session.
- **The Listings card shows four listings as separate rows**, each with a count and tokens: Skill listing, Command listing, Agent listing and Deferred tool list. Below them are two always-open blocks, "Skill listing by source" and "Command listing by source". Nothing in the card folds. Every column has a label. Rows sit at one indent level, with no guide lines.
- **Instruction files show the path Claude Code loaded them from** (`~/.claude/AGENTS.md`), not their symlink target (`~/github/.../dist/AGENTS.md`).
- **The before/after comparison page is kept as a template** for a later view that charts startup cost against last week or last month (ticket agent-harness-an9). It is not part of this work.

## Goals

1. `GET /` on the quota-ledger service (port 47470, loopback only) serves the page.
2. The Startup tab lists sessions, or subagents when switched, in the selected range and project. Each row shows its startup tokens, sortable and filterable.
3. Selecting a row shows its itemized breakdown in the approved layout, with a check that the measured request size equals the startup size the ledger recorded.
4. The Timeline tab does what the prototype does today, but reads live ledger data instead of a 15 MB file with the data inlined.
5. Rows whose startup is far above normal stand out, so spikes are visible without reading numbers.

## Non-goals

- The week-over-week comparison chart (agent-harness-an9).
- The rest of the P3 dashboard (weekly percent, allowance, breakdowns by PR and work kind). This page should be easy to extend toward it, but it doesn't build it.
- The 6-hour allowance for plans without a 5-hour window (agent-harness-ggb).
- Itemizing the deferred tool list per tool. It stays one row.
- Any write action. The page only reads.

## Anti-goals

- **Numbers that don't add up.** Every breakdown either matches the startup size the ledger recorded for that request exactly, or says by how much it's off. It never silently fills the gap.
- **Invented numbers.** A count or total that wasn't measured shows as "—" with a reason ("transcript has no request record"), never as an estimate dressed as a measurement.
- **A page that makes the service fragile.** A slow or failed breakdown must not delay ingestion, alerts or `/api/status`.

## Constraints

- **Runtime.** Bun service in `ops/quota-ledger` (`Bun.serve`, `bun:sqlite`, zod). Tests run with `bun test`. Lint and types run with `pnpm check` (biome and `tsc --noEmit`).
- **Repo rules** (`AGENTS.md`). Work in `.worktrees/startup-tab`, with no PR: rebase on `origin/main`, fast-forward `main`, push, then `wt-reap`. The launchd plist is loaded only from the main checkout.
- **The server stays loopback-only** and keeps its existing Host-header check (`api.ts:143-149`).
- **Counting a breakdown** calls `POST https://api.anthropic.com/v1/messages/count_tokens` with the OAuth token from `readToken()` (`src/token.ts`, Keychain item `quota-ledger-oauth`). Rate limits (429) are expected and retried with backoff.
- **What already exists for startup.** The ledger marks each agent's first reply with `usage.kind = 'startup'` (`turn_index = 0`, `src/ingest.ts:150-193`). Those recorded token counts are enough for the list. Only the itemized breakdown needs the transcript and `count_tokens`.

## Approaches considered

Joe chose the tab layout over a separate startup page that copies the controls, because one place to work beats setting filters twice and because the timeline needs a home in the repo anyway.

For how the page is built, there were two options:

1. **Served by the existing quota-ledger service (chosen, my call).** New JSON routes read the ledger, and the page is static HTML, CSS and JS served by the same process. Breakdowns are computed on first view and cached in the ledger.
2. **Generated static HTML, as the prototypes are.** This needs no server work, but the data is frozen at generation time. A 15 MB file with everything inlined can't grow, and breakdowns that call an API on demand don't fit a static file.

Option 1 wins because the list needs live data and the breakdown needs on-demand work.

## Design

### Routes (added to `src/api.ts`)

| Route | Returns |
|---|---|
| `GET /` and `GET /assets/*` | The page and its static files, from `ops/quota-ledger/web/`. |
| `GET /api/timeline?from&to&project` | The data the timeline tab needs: what `timeline.ts` computes today (15-minute buckets, per-session and per-agent aggregates), read live. |
| `GET /api/startup?from&to&project&kind=session\|subagent` | One row per session or subagent: id, project, start time, agent type (subagents), model, startup size, its cache-read share, and whether a cached breakdown exists. |
| `GET /api/startup/:sessionId[/:agentId]` | The breakdown. Returns the cached one, or computes it, caches it and returns it. |
| `GET /api/projects` | Distinct projects in the ledger, for the project filter. |

`from`/`to` are ISO timestamps. When they're missing, the range is the 24 hours ending at the end of the most recent session, and that session is selected. "Point in time" is the prototype's range control: typed ranges ("3h", "yesterday"), presets, prev/next and the minimap all set `from`/`to`. A selected row is a separate hash field.

**Timeline port.** The prototype files in `.superpowers/timeline-view/` are untracked. The first task copies `timeline.ts`, `timeline-client.js`, the page shell from `gen-timeline.ts`, `agent-detail.ts` and `sess-meta.ts` into the repo. Those become `/api/timeline` and the Timeline tab. The shape of `timeline.json` (top-level `from`, `to`, `bucketMin`, `sessions`, with the session and agent fields `timeline.ts` emits) is the response contract, so the client needs only its data source changed. Port as-is first, then refactor only where the routes need it.

### Startup list

- **Startup size** is the full size of the first request: `input + cache_write_5m + cache_write_1h + cache_read` on the agent's `kind = 'startup'` row. A subagent whose prompt prefix was already cached shows a large `cache_read` here. That part is much cheaper but still part of the request, so it counts toward the size. A separate column shows the cache-read share. List, sort and spike marker all use the full size. (My call. The cleanup measurements matched `count_tokens` to the bill exactly on fresh sessions, where `cache_read` was 0. Including it keeps the match true for warm ones too.)
- **No first-reply row.** If a session or subagent has no `kind = 'startup'` row (ingestion began partway through its transcript), it is listed with "—" and "no first reply in ledger", and sorts last.
- **Null project** is shown and filterable as "(no project)".
- **The session/subagent switch** changes the rows, not the columns. In subagent mode each row also shows its agent type and parent session.
- **Spike marker (my call).** A row is marked when its startup tokens exceed 1.25 times the median startup of the same kind over the previous 7 days. In subagent mode, "same kind" means the same agent type. The median is taken over rows, meaning one per session or one per subagent. With fewer than 5 rows in the 7-day window, no marker is shown. The threshold sits in the existing `thresholds.ts`. The 1.25 figure is a first guess, to be tuned once Joe has used it.
- **Metric filters.** Each numeric column gets a min/max filter: startup tokens, cache write, input, output and turns.

### Breakdown

Ported from the throwaway scripts into `ops/quota-ledger/src/startup/`:

1. **Rebuild the first request** from the transcript's `api-request`, `api-request-shape` and `api-request-blob` lines (the logic in `.superpowers/startup-views/count-startup.ts`). For subagents, the transcript is `<session>/subagents/agent-<id>.jsonl`.
2. **Measure each piece by removal**: count the whole request, remove one piece, recount, and take the difference. The pieces are system prompt blocks, each tool definition, and each block of the first user message. The prototype counted against `count_tokens` with the Keychain OAuth token as `Authorization: Bearer`, headers `anthropic-version: 2023-06-01` and `anthropic-beta: oauth-2025-04-20`, and model `claude-sonnet-5-5`. That worked for every November measurement. It sends the rebuilt `system`, `tools` and `messages` as they appear in the transcript. Request framing is whatever the pieces don't account for. It is reported as its own line, not spread across the pieces.
3. **Classify the pieces** into the approved groups, in this order: Listings, Tool definitions, Other context, Instructions, Hook output, System prompt. Request framing (the total minus the sum of the pieces) is its own line. The classification rules are in `gen-startup-page.ts` `classify()`, including the `asLoaded()` symlink-to-`~/.claude` mapping.
4. **Split the listing.**
   - The skill and command listing arrives as one block ("The following skills are available for use with the Skill tool"). Split it into entries with `/^- [\w:.@/-]+(: |$)/`, continuing an entry onto the following lines until the next match.
   - Each entry is a skill or a command, and has a source:
     - **Plugin entries** (`plugin:name`): find the plugin root from `~/.claude/plugins/cache/*/*/*/.claude-plugin/plugin.json` and `~/github/joeblackwaslike/*/.claude-plugin/plugin.json`. Match on the manifest name, falling back to a root whose name starts with `<prefix>-` (the `lessons` prefix maps to `lessons-learned`). If `<root>/commands/<name>.md` exists, the entry is a command. If `<root>/skills/<name>` exists, it is a skill.
     - **Entries without a prefix**: resolve `~/.claude/skills/<name>` and `~/.claude/commands/<name>.md` through symlinks. A target under `/skills/ecc/` is an ECC skill, `/skills/harness/` is an agent-harness skill, any other skill target is "your skills", `/commands/ecc/` is an ECC command, and any other command target is "your commands". Anything left over is built into Claude Code and counted as a skill.
   - Count each source group by `count_tokens` on `"x\n" + entries`, minus a `"x"` baseline.
   - The shared header line, 17 tokens on the reference session, is reported in one line under the card.
5. **Agent and deferred-tool counts** come from counting entries in the "Available agent types" block and the deferred tool list.
6. **Cache the result** in a new `startup_breakdowns` table, keyed by `(session_id, agent_id)`, holding the JSON result, the model used to count, and `computed_at`. The first request of a finished session never changes, so a cached breakdown is reused indefinitely. Concurrent requests for the same key share one computation.

**Measuring cost.** About 100 to 200 `count_tokens` calls per breakdown, which are free of quota but rate-limited. The first view of a breakdown can take tens of seconds. While it runs, the breakdown route returns `202` with `{done, total}`. The page polls it every 2 seconds, shows progress ("measured 40 of 130 pieces") and doesn't block the list. Progress is held in memory only. A computation that fails or is abandoned starts over next time, which is acceptable at tens of seconds.

**The check tile** compares the `count_tokens` total of the rebuilt request with the startup size from the ledger (`input + cache writes + cache read`). "Pieces plus framing equals total" holds by construction, so the tile does not check it.

**When a transcript has no `api-request` lines** (older Claude Code versions, or runs that wrote none): show the startup size and "no request record, can't itemize". Never estimate.

### Page

- **Plain HTML, CSS and JS in `ops/quota-ledger/web/`**, with no build step and no framework. That matches the prototypes and keeps the service one process. The timeline client (`timeline-client.js`) moves here and reads `/api/timeline` instead of inlined JSON.
- **Visual language.** Keep the prototypes' dark OKLCH tokens. One token block is shared by both tabs.
- **State in the URL hash**, as the prototype does: tab, range, project, kind, sort, filters and selected row. A reload or a shared link restores the view.
- **Layout.** The controls bar is on top and shared by both tabs. Below it, the Startup tab is a list on the left and the selected breakdown on the right. On a narrow window, the breakdown stacks below the list.
- **The breakdown body follows `profile-7e1c3a56.html` as approved:**
  - tiles for the measured size, the startup size from the ledger, and the match check
  - the group cards with a bar per row
  - the four-listings card
  - the user-level paths
- **The project filter is new.** The prototype has none; its "Projects" sidebar item is only a label.

### Errors

- **No OAuth token**: the breakdown route returns 503 with "no token in Keychain item quota-ledger-oauth". The list still works.
- **`count_tokens` failing after its retries**: nothing is cached, and the page shows the error with a retry button.
- **Measured size differs from the startup size**: the result is cached, and the check tile shows the difference.

## Left to the builder

- Module layout inside `src/startup/` and `web/`.
- Whether `timeline.ts`'s per-agent "first row in window" logic is replaced by the ledger's `kind = 'startup'` flag. Replacing it is preferred, because the prototype's version miscounts when a range starts mid-session.
- Pagination or virtual scrolling for the list, if long ranges get slow.
- Whether `tl-engine.js` (an unused near-copy of the timeline client) is dropped. It should be.

## Verification

- **Breakdown math.** A fixture transcript with a stubbed `count_tokens` that returns a deterministic count per string. Assert the group totals, the four listing rows, the per-source counts, the header remainder, and that the pieces plus framing equal the total.
- **Listing classification.** A fixture plugin tree, with a plugin that ships both skills and commands and the `lessons` prefix case. Assert each entry's kind and source.
- **Reference session.** Recompute session `7e1c3a56` live and compare it with the approved page: 83,455 total, Skill listing 428 / 23,281, Command listing 91 / 4,709, Agent listing 81 / 8,898, Deferred tool list 170 / 3,092. Small drift from Claude Code changes since then is fine if the check tile still shows an exact match.
- **Routes.** Every route against a seeded test ledger, including the 403 Host check, 503 with no token, and the cache hit on the second call.
- **Page.** Load it in agent-browser at 1440 px and 768 px, with no console errors. Switch tabs and confirm the range persists. Reload and confirm the hash restores the view.
- `pnpm check` and `bun test` pass.

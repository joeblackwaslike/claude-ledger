# Startup: tabbed "Show all text" view

Status: design approved in mockup review, 2026-12-10. Tracked as bead `spinup-ts-bootstrap-6z7`.

## Why

"Show all text" on the Startup page prints every startup piece in one column. A normal session loads several hundred pieces and over 80k tokens, so the page turns into a wall of text and it's hard to find what to trim. Joe wants a coarse split by kind of thing, a finer pick inside each kind, and the UI patterns people already know.

## What Joe approved

A clickable mockup, iterated over several rounds against real session data. It lives outside the repo because it embeds Joe's real instructions and hook output: `~/Documents/claude-ledger-mockups/show-all-text.html`, rebuilt by `build-real.ts` in the same folder.

- **Tabs** in this order: System prompt, Tools, MCP, Instructions, Skills, Agents, Hooks, Other. Each tab shows its token total. Left and right arrows switch tabs.
- **Inside a tab**, a list on the left and the selected item's full text on the right. The list is sorted by tokens, largest first, with a bar for relative size and a filter box (`/` focuses it, Esc clears it, up and down arrows move the selection). The text pane shows tokens, share of the tab, where the item comes from, and a Copy button.
- **A tab with one item** shows its text without the list.
- **System prompt** is one item. Claude Code sends it as several blocks, and the text pane marks where each block starts.
- **Tools** holds built-in tools only.
- **MCP** is grouped by server. Each server has a header with its total, then its server instructions, then its tools.
- **Skills** has one row per skill, grouped by source: built-in, your skills, each plugin, and so on.
- **Agents** has one row per agent, grouped by source: built-in, `~/.claude/agents`, and each plugin.
- **Hooks** has one row per hook, named by the hook's plugin or script.
- **Other** holds the deferred tool list and the small notes Claude Code adds.

## Hook output needs splitting

Claude Code gathers every SessionStart hook's "additional context" into one message, so the ledger stores it as one piece. In Joe's sessions that message holds the Serena reminder, the superpowers block, and claude-mem's rules, live state and memory timeline. The view shows each hook as its own row and says on the source line that it came from the shared message. A section the service cannot attribute shows as "unrecognized hook" and is never folded into its neighbor.

## Token counts

The service counts whole pieces. Rows made by splitting a piece (single skills, single agents, MCP server sections, hook sections) get the piece's count divided by text length, and the UI marks them with "≈". The tab total stays the sum of the counted pieces.

## Decisions I made

- The splitting happens in the service, in the `/startup/output` response, next to the existing per-source listing rows. The web page only lays it out. This keeps the parsing testable in one place.
- The session log records each hook's output separately, with the hook's name and command (`readHookRecords` in `startup/hooks.ts`). Additional context is recorded as a list of texts with no hook attached, so each list entry becomes its own part. The service splits the shared message by finding each recorded output in it, in order. Parts and hook pieces are named from the declaring plugin (`pluginOfHook`), else the script's file name (the command's first token, or the one after a leading interpreter and its flags), else the first line of the hook's own output. Text left over between recorded outputs becomes "unrecognized hook". No text markers. Skill and command listing parts are named from their own `- name:` text, so every colon segment is kept.
- No new dependencies. The tabs, listbox and filter are plain DOM in the existing web app, using the mockup's keyboard behavior and ARIA roles.

## Out of scope

- The counting failure for recent sessions ("HTTP 400" from `/startup/breakdown`) is a separate bug, `spinup-ts-bootstrap-46w`. Until it is fixed the tabs still render, with every count shown as estimated.
- The Timeline, Config, Incidents and Quota pages (`spinup-ts-bootstrap-o86`).

## Done when

- The real Startup page shows the eight tabs for a live session, with Joe's real data, matching the mockup.
- Tests cover the splitting with synthesized fixtures: a skill listing, an agent listing, MCP server instructions, and a shared hook message that includes an unrecognized section.
- Opening the page for a session whose counting failed still shows the text, marked as estimated.

# Tabbed "Show all text" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Startup page's single-column "Show all text" dump with eight tabs, a filterable list per tab and a text pane, fed by finer-grained parts from `/startup/output`.

**Architecture:** The service splits big pieces (skill listing sources, agent listing, MCP server instructions, the shared SessionStart hook message) into named `parts` on each `OutputPiece`, and names single hook pieces. A pure web model turns pieces plus breakdown token counts into tabs. A plain-DOM view renders tabs, listbox, filter and detail, replacing the body of `showAll` in `output-view.ts`.

**Tech Stack:** Bun, TypeScript, happy-dom tests (`bun test`), Biome + tsc (`pnpm check`). No new dependencies.

**Spec:** `docs/specs/2026-12-10-show-all-text-tabs-design.md`

All paths below are relative to `src/service/`.

## Global Constraints

- Tabs, in order: System prompt, Tools, MCP, Instructions, Skills, Agents, Hooks, Other.
- Tools holds built-in tools only; tool definitions whose label starts `mcp__` go to MCP under their server.
- MCP, Skills and Agents are grouped by source with a header row showing the source's token total; MCP puts each server's instructions first.
- A tab with exactly one item shows its text without the list.
- System prompt is one item; the text pane marks each block start with `[block N of M]`.
- Rows made by splitting a piece get `round(pieceTokens * part.text.length / piece.text.length)` tokens and are marked estimated, shown with a leading `≈`. Pieces with no counted tokens use `round(text.length / 3.5)`, also estimated.
- Unattributed text from the shared hook message is a row named `unrecognized hook`, never merged into a neighbor.
- Keyboard: Left/Right switch tabs, `/` focuses the filter, Esc clears it, Up/Down move the selection, Home/End jump. ARIA: `tablist`/`tab`/`tabpanel`, `listbox`/`option`.
- Commands from hook records are never logged or stored (existing rule in `startup/hooks.ts`).
- Fixtures are synthesized; never commit real session text.
- No new dependencies.

## Review Focus

1. A hook's recorded content that does not appear verbatim in the shared message (e.g. whitespace differences): the part is still produced from trimmed matching, and no text is lost; leftover becomes `unrecognized hook`. Test in Task 2.
2. A session whose breakdown failed (HTTP 400): the error pane still offers Show all text and every count shows `≈`. Test in Task 5.
3. A filter that matches nothing: list shows "No match for …" and the detail pane shows "Nothing selected." Test in Task 4.
4. A grouped tab after filtering: headers appear only for sources with a visible row. Test in Task 4.
5. A tab with zero items (e.g. no MCP servers): the tab is omitted, not rendered empty. Test in Task 3.

---

### Task 1: Split helpers for listings and MCP instructions

**Files:**
- Create: `src/startup/parts.ts`
- Test: `test/startup-parts.test.ts`

**Interfaces:**
- Produces:
  - `export type OutputPart = { name: string; source: string; text: string; lead?: boolean }`
  - `export function splitMcpInstructions(text: string): OutputPart[]` — one part per `^## ` section; `source` is the heading with a leading `plugin:<plugin>:` removed; `name` is `"Server instructions"`; `lead: true`. Text before the first heading is dropped only if blank, else a part with source `"unknown server"`.
  - `export function splitAgentListing(text: string, userAgents: ReadonlySet<string>): OutputPart[]` — one part per line starting `- `; name is the text up to the first `: ` (keeps a `plugin:agent` prefix); source is `plugin · <prefix>` for prefixed names, `your agents · ~/.claude/agents` when `userAgents` has the name, else `built into Claude Code`. Continuation lines join the entry above.
  - `export function listingParts(entries: ListingEntry[]): OutputPart[]` — name = the text of its first line after `- ` up to the first `: ` (every colon segment kept), source = `entry.source`, text = `entry.text`.

- [ ] **Step 1: Write the failing tests**

```ts
test("splits MCP instructions by server heading and strips the plugin prefix", () => {
  const parts = splitMcpInstructions("## serena\nuse symbols\n\n## plugin:claude-mem:mcp-search\nsearch first\n");
  expect(parts.map((p) => [p.source, p.name, p.lead])).toEqual([
    ["serena", "Server instructions", true],
    ["mcp-search", "Server instructions", true],
  ]);
  expect(parts[1]?.text).toBe("## plugin:claude-mem:mcp-search\nsearch first");
});
test("splits the agent listing and sources each agent", () => {
  const text = "Available agent types:\n- Explore: read-only\n- code-reviewer: reviews\n  more\n- claude-security:scan-loader: loads";
  const parts = splitAgentListing(text, new Set(["code-reviewer"]));
  expect(parts.map((p) => [p.name, p.source])).toEqual([
    ["Explore", "built into Claude Code"],
    ["code-reviewer", "your agents · ~/.claude/agents"],
    ["claude-security:scan-loader", "plugin · claude-security"],
  ]);
  expect(parts[1]?.text).toBe("- code-reviewer: reviews\n  more");
});
```

- [ ] **Step 2: Run** `bun test test/startup-parts.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement** the three functions in `src/startup/parts.ts`, each with a docstring.
- [ ] **Step 4: Run** `bun test test/startup-parts.test.ts` — expect PASS.
- [ ] **Step 5: Commit** `feat(startup): split listings and MCP instructions into named parts`

### Task 2: Split the shared hook message and name hook pieces

**Files:**
- Modify: `src/startup/parts.ts`
- Test: `test/startup-parts.test.ts`

**Interfaces:**
- Consumes: `HookRecord`, `PluginHookIndex`, `pluginOfHook` from `src/startup/hooks.ts`.
- Produces:
  - `export function hookName(record: HookRecord, index: PluginHookIndex): string` — the plugin name from `pluginOfHook` with `@marketplace` removed; else the base name of the command's first path-like token without extension; else `record.hookName`.
  - `export function splitHookMessage(text: string, records: HookRecord[], index: PluginHookIndex): OutputPart[]` — strips a leading `<event> hook additional context: ` prefix; for each `hook_additional_context` record in order, finds its trimmed content in the remaining text; text before a match that is non-blank becomes `{ name: "unrecognized hook" }`; the match becomes `{ name: hookName(record, index) }`; trailing non-blank text becomes `unrecognized hook`. `source` for every part is `"shared hook message"`.

`HookRecord` has no record type field today; add `kind: "success" | "additional_context"` to it in `readHookRecords` (from `hook_success` / `hook_additional_context`), and update `test/startup-hooks.test.ts` expectations for the new field.

- [ ] **Step 1: Write the failing tests**

```ts
const idx = Object.assign(new Map([["SessionStart\0node ${CLAUDE_PLUGIN_ROOT}/hooks/start.js", "superpowers@superpowers-marketplace"]]), { complete: true });
const rec = (content: string, command: string): HookRecord => ({ event: "SessionStart", hookName: "SessionStart", command, content, kind: "additional_context" });
test("splits the shared hook message by recorded content and names each part", () => {
  const text = "SessionStart hook additional context: reminder line\n<SP>superpowers body</SP>\nmem rules\n<mem>timeline</mem>";
  const parts = splitHookMessage(text, [
    rec("reminder line", "/Users/x/bin/serena-hook.sh"),
    rec("<SP>superpowers body</SP>", "node ${CLAUDE_PLUGIN_ROOT}/hooks/start.js"),
  ], idx);
  expect(parts.map((p) => p.name)).toEqual(["serena-hook", "superpowers", "unrecognized hook"]);
  expect(parts[2]?.text).toBe("mem rules\n<mem>timeline</mem>");
});
test("keeps all text when no record matches", () => {
  const parts = splitHookMessage("SessionStart hook additional context: only text", [], idx);
  expect(parts).toEqual([{ name: "unrecognized hook", source: "shared hook message", text: "only text" }]);
});
```

- [ ] **Step 2: Run** `bun test test/startup-parts.test.ts test/startup-hooks.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** `hookName`, `splitHookMessage`, and the `kind` field.
- [ ] **Step 4: Run** the same command — expect PASS.
- [ ] **Step 5: Commit** `feat(startup): split the shared SessionStart hook message per hook`

### Task 3: Attach parts and hook names in `/startup/output`

**Files:**
- Modify: `src/startup/output.ts`, `src/api.ts` (pass `configDir` to `startupOutput`)
- Test: `test/startup-output.test.ts`

**Interfaces:**
- Consumes: Task 1 and 2 functions; `readHookRecords`, `pluginHookIndex`, `matchHooks`.
- Produces: `OutputPiece` gains `parts?: OutputPart[]` and `hook?: string`. `startupOutput(ledger, sessionId, agentId, home, configDir: string)`.
  - Skill/command source rows (`listing` set) get `parts = listingParts(entries of that group)`.
  - `Agent listing` gets `parts = splitAgentListing(text, userAgents)`, where `userAgents` is the set of `*.md` base names under `<configDir>/agents` (recursive, follows symlinks; missing dir = empty set).
  - The `MCP server instructions` piece gets `parts = splitMcpInstructions(text)`.
  - A `Hook output` piece whose text starts with `<event> hook additional context:` gets `parts = splitHookMessage(...)` using the records; any other hook piece matched by `matchHooks` gets `hook = hookName(record, index)`.

- [ ] **Step 1: Write the failing test** in `test/startup-output.test.ts`, using the file's existing synthesized-transcript helpers, a temp `configDir` with `agents/mine.md`, a SessionStart additional-context attachment, and an agent listing containing `mine` and `Explore`. Assert: the agent piece's `parts?.map((p) => p.source)` equals `["your agents · ~/.claude/agents", "built into Claude Code"]`, and the shared hook piece's `parts?.map((p) => p.name)` ends with the plugin or script name you configured.
- [ ] **Step 2: Run** `bun test test/startup-output.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** in `startupOutput`; update the `outputBody` call in `src/api.ts` to pass `deps.configDir ?? \`${deps.home}/.claude\``.
- [ ] **Step 4: Run** `bun test` — expect all PASS.
- [ ] **Step 5: Commit** `feat(startup): return named parts and hook names with startup text`

### Task 4: Pure tab model for the web page

**Files:**
- Create: `web/src/text-tabs-model.ts`
- Test: `test/web-text-tabs-model.test.ts`

**Interfaces:**
- Consumes: `OutputPiece`, `OutputPart` (type imports from `../../src/startup/...`).
- Produces:
  - `export type TabItem = { key: string; name: string; group?: string; lead?: boolean; tokens: number; estimated: boolean; source: string; text: string }`
  - `export type Tab = { id: string; label: string; total: number; grouped: boolean; items: TabItem[]; groupTotals: Map<string, number> }`
  - `export function buildTabs(pieces: OutputPiece[], tokens: ReadonlyMap<string, number>): Tab[]` — `tokens` is keyed `${scope}\u0000${label}` exactly as `output-view.ts` builds it. Mapping: `System prompt` group → one merged item (`[block N of M]` headers); `Tool definitions` without `mcp__` → Tools (skip `DeferredToolPlaceholder`); `mcp__<server>__<tool>` → MCP item `{ group: server, name: tool }` plus MCP instruction parts; `Instructions` except `Instructions wrapper` → Instructions; listing rows with `listing === "skill"` or `"command"` → Skills via parts, grouped by part source; `Agent listing` parts → Agents; `Hook output` → Hooks (parts if present, else `hook ?? label`); everything else (the `Skill listing` and `Command listing` totals excluded) → Other. Items sorted by tokens descending; grouped tabs sorted by group total descending, then `lead` first, then tokens. Empty tabs omitted.
  - `export function filterItems(tab: Tab, query: string): TabItem[]` — case-insensitive match on `name + " " + source`.

- [ ] **Step 1: Write failing tests** covering: tab order and omission of an empty MCP tab; `mcp__srv__do` landing in MCP under `srv` after its `Server instructions`; a split part's tokens equal `Math.round(100 * part.text.length / piece.text.length)` and `estimated === true` when the piece counted 100; an uncounted piece estimated as `Math.round(text.length / 3.5)`; `filterItems` returning `[]` for `"zzz"`.
- [ ] **Step 2: Run** `bun test test/web-text-tabs-model.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** `buildTabs` and `filterItems`.
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit** `feat(web): tab model for Show all text`

### Task 5: Tabs view, wired into Show all text

**Files:**
- Create: `web/src/text-tabs-view.ts`
- Modify: `web/src/output-view.ts` (`showAll` renders `mountTextTabs` instead of the section list), `web/src/breakdown-view.ts` (the error pane also renders the `Show all text` bar and `[data-out-all]` slot), `web/app.css`
- Test: `test/web-text-tabs-view.test.ts`, `test/web-output-view.test.ts`

**Interfaces:**
- Consumes: `buildTabs`, `filterItems`, `Tab`, `TabItem` from Task 4.
- Produces: `export function mountTextTabs(slot: HTMLElement, tabs: Tab[]): void`. Behavior and copy follow the approved mockup (`~/Documents/claude-ledger-mockups/show-all-text.html`, layout only; its data is real and must not be copied): tab button shows label and `k`-formatted total; list rows show name, `≈` prefix when estimated, `int(tokens)`, size bar; group header rows `role="presentation"` with source and total; detail header shows `<server> · <name>` for MCP items, tokens, `% of <tab label>`, source, and a Copy button that flips to `Copied` for 1200 ms; filter placeholder `Filter <n> <label lowercased>…`; empty states `No match for “<q>”.` and `Nothing selected.`; a one-item tab renders only the detail.

- [ ] **Step 1: Write failing tests** (happy-dom, same harness as `test/web-output-view.test.ts`): eight-tab fixture renders tabs in order; ArrowRight on the focused tab selects the next; typing `zzz` in the filter shows `No match for “zzz”.` and `Nothing selected.`; in a grouped tab, filtering to one source leaves exactly one header; a one-item tab has no `[role=listbox]`; with breakdown phase `error`, clicking `[data-show-all]` renders the tabs and every count starts with `≈`.
- [ ] **Step 2: Run** `bun test test/web-text-tabs-view.test.ts test/web-output-view.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** the view, the `showAll` swap, the error-pane bar, and CSS (reuse existing `app.css` variables for colors and borders).
- [ ] **Step 4: Run** `pnpm check && bun test` — expect PASS.
- [ ] **Step 5: Commit** `feat(web): tabbed Show all text view`

### Task 6: Live check (controller)

- [ ] Build and install: `set -o pipefail; bash scripts/sign-notarize.sh && bash scripts/install-local.sh` from the repo root (no `tail` pipes before `&&`).
- [ ] Open the dashboard, pick the Dec 7 agent-harness session and a session whose count succeeds, click Show all text, and check each tab against the mockup with agent-browser screenshots kept in the scratchpad (never committed).
- [ ] Commit nothing for this task unless a fix is needed; fixes go back through a task review.

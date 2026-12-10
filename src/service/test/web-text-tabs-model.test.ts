import { describe, expect, test } from "bun:test";
import type { OutputPiece } from "../src/startup/output";
import { buildTabs, filterItems } from "../web/src/text-tabs-model";

const piece = (
  over: Partial<OutputPiece> & Pick<OutputPiece, "group" | "label" | "text">,
): OutputPiece => ({
  hash: null,
  stale: false,
  ...over,
});
const key = (scope: string, label: string) => `${scope}\u0000${label}`;

describe("buildTabs", () => {
  test("orders tabs and omits an empty MCP tab", () => {
    const tabs = buildTabs(
      [
        piece({ group: "Other context", label: "Date", text: "today" }),
        piece({ group: "Instructions", label: "CLAUDE.md", text: "rules" }),
        piece({ group: "System prompt", label: "Block 1", text: "you are" }),
        piece({ group: "Tool definitions", label: "Bash", text: "{}" }),
      ],
      new Map(),
    );
    expect(tabs.map((t) => t.label)).toEqual(["System prompt", "Tools", "Instructions", "Other"]);
  });

  test("merges system blocks with block markers", () => {
    const [tab] = buildTabs(
      [
        piece({ group: "System prompt", label: "a", text: "one" }),
        piece({ group: "System prompt", label: "b", text: "two" }),
      ],
      new Map(),
    );
    expect(tab?.items).toHaveLength(1);
    expect(tab?.items[0]?.text).toBe("[block 1 of 2]\none\n\n[block 2 of 2]\ntwo");
  });

  test("puts mcp tools under their server after its instructions", () => {
    const tabs = buildTabs(
      [
        piece({ group: "Tool definitions", label: "mcp__srv__do", text: "{}" }),
        piece({ group: "Tool definitions", label: "Bash", text: "{}" }),
        piece({
          group: "Other context",
          label: "MCP server instructions",
          text: "## srv\nuse it",
          parts: [
            { name: "Server instructions", source: "srv", text: "## srv\nuse it", lead: true },
          ],
        }),
      ],
      new Map(),
    );
    const mcp = tabs.find((t) => t.id === "mcp");
    expect(mcp?.items.map((i) => [i.group, i.name])).toEqual([
      ["srv", "Server instructions"],
      ["srv", "do"],
    ]);
    expect(tabs.find((t) => t.id === "tools")?.items.map((i) => i.name)).toEqual(["Bash"]);
  });

  test("split parts share the counted tokens by length and are estimated", () => {
    const text = `${"a".repeat(30)}${"b".repeat(70)}`;
    const tabs = buildTabs(
      [
        piece({ group: "Listings", label: "Skill listing", text }),
        piece({
          group: "Listings",
          label: "src",
          text,
          listing: "skill",
          parts: [
            { name: "x", source: "src", text: "a".repeat(30) },
            { name: "y", source: "src", text: "b".repeat(70) },
          ],
        }),
      ],
      new Map([[key("skill", "src"), 100]]),
    );
    const skills = tabs.find((t) => t.id === "skills");
    expect(skills?.items.map((i) => i.tokens)).toEqual([
      Math.round((100 * 70) / 100),
      Math.round((100 * 30) / 100),
    ]);
    expect(skills?.items.every((i) => i.estimated)).toBe(true);
    expect(skills?.groupTotals.get("src")).toBe(100);
    expect(tabs.find((t) => t.id === "other")).toBeUndefined();
  });

  test("uncounted pieces fall back to length over 3.5 and are estimated", () => {
    const text = "x".repeat(35);
    const [tab] = buildTabs([piece({ group: "Other context", label: "Date", text })], new Map());
    expect(tab?.items[0]).toMatchObject({ tokens: Math.round(35 / 3.5), estimated: true });
  });

  test("counted whole pieces are exact", () => {
    const [tab] = buildTabs(
      [piece({ group: "Other context", label: "Date", text: "abc" })],
      new Map([[key("Other context", "Date"), 9]]),
    );
    expect(tab?.items[0]).toMatchObject({ tokens: 9, estimated: false });
  });
});

describe("buildTabs routing and order", () => {
  const tab = (tabs: ReturnType<typeof buildTabs>, id: string) => tabs.find((t) => t.id === id);

  test("routes the instructions wrapper to Other", () => {
    const tabs = buildTabs(
      [
        piece({ group: "Instructions", label: "Instructions wrapper", text: "wrap" }),
        piece({ group: "Instructions", label: "CLAUDE.md", text: "rules" }),
      ],
      new Map(),
    );
    expect(tab(tabs, "other")?.items.map((i) => i.name)).toEqual(["Instructions wrapper"]);
    expect(tab(tabs, "instructions")?.items.map((i) => i.name)).toEqual(["CLAUDE.md"]);
  });

  test("builds Agents from agent-listing parts", () => {
    const tabs = buildTabs(
      [
        piece({
          group: "Listings",
          label: "Agent listing",
          text: "- a: x\n- b: y",
          parts: [
            { name: "a", source: "built into Claude Code", text: "- a: x" },
            { name: "b", source: "your agents · ~/.claude/agents", text: "- b: y" },
          ],
        }),
      ],
      new Map(),
    );
    expect(tab(tabs, "agents")?.items.map((i) => [i.group, i.name])).toEqual([
      ["built into Claude Code", "a"],
      ["your agents · ~/.claude/agents", "b"],
    ]);
  });

  test("builds Hooks from parts and falls back to hook name then label", () => {
    const tabs = buildTabs(
      [
        piece({
          group: "Hook output",
          label: "SessionStart hook",
          text: "shared",
          parts: [{ name: "p1", source: "plug", text: "shared" }],
        }),
        piece({ group: "Hook output", label: "Stop hook", text: "named", hook: "my-hook" }),
        piece({ group: "Hook output", label: "Other hook", text: "plain" }),
      ],
      new Map(),
    );
    expect(
      tab(tabs, "hooks")
        ?.items.map((i) => i.name)
        .sort(),
    ).toEqual(["Other hook", "my-hook", "p1"]);
  });

  test("skips DeferredToolPlaceholder", () => {
    const tabs = buildTabs(
      [piece({ group: "Tool definitions", label: "DeferredToolPlaceholder", text: "{}" })],
      new Map(),
    );
    expect(tabs).toEqual([]);
  });

  test("sorts groups by total, then lead first, then tokens", () => {
    const mk = (label: string, source: string, lead?: boolean) => ({
      name: label,
      source,
      text: label,
      ...(lead ? { lead } : {}),
    });
    const big = "x".repeat(100);
    const tabs = buildTabs(
      [
        piece({
          group: "Other context",
          label: "MCP server instructions",
          text: big,
          parts: [mk("small", "s1"), mk("lead", "s2", true)],
        }),
        piece({
          group: "Tool definitions",
          label: "mcp__s2__t",
          text: "{}",
        }),
      ],
      new Map([
        [key("Other context", "MCP server instructions"), 10],
        [key("Tool definitions", "mcp__s2__t"), 50],
      ]),
    );
    const items = tab(tabs, "mcp")?.items ?? [];
    expect(items.map((i) => `${i.group}/${i.name}`)).toEqual(["s2/lead", "s2/t", "s1/small"]);
  });

  test("merged system prompt tokens sum the block counts", () => {
    const [t] = buildTabs(
      [
        piece({ group: "System prompt", label: "a", text: "one" }),
        piece({ group: "System prompt", label: "b", text: "two" }),
      ],
      new Map([
        [key("System prompt", "a"), 7],
        [key("System prompt", "b"), 5],
      ]),
    );
    expect(t?.items[0]).toMatchObject({ tokens: 12, estimated: false });
  });
});

describe("filterItems", () => {
  const [tab] = buildTabs(
    [piece({ group: "Tool definitions", label: "Bash", text: "{}" })],
    new Map(),
  );
  test("matches name and source case-insensitively", () => {
    expect(filterItems(tab as NonNullable<typeof tab>, "BAS")).toHaveLength(1);
  });
  test("returns nothing when nothing matches", () => {
    expect(filterItems(tab as NonNullable<typeof tab>, "zzz")).toEqual([]);
  });
});

describe("buildTabs review fixes", () => {
  const tab = (tabs: ReturnType<typeof buildTabs>, id: string) => tabs.find((t) => t.id === id);

  test("a plugin MCP server's instructions and tools share one group and one total", () => {
    const tabs = buildTabs(
      [
        piece({
          group: "Other context",
          label: "MCP server instructions",
          text: "## plugin:claude-mem:mcp-search\nsearch",
          parts: [
            {
              name: "Server instructions",
              source: "mcp-search",
              text: "## plugin:claude-mem:mcp-search\nsearch",
              lead: true,
            },
          ],
        }),
        piece({
          group: "Tool definitions",
          label: "mcp__plugin_claude-mem_mcp-search__search",
          text: "{}",
        }),
      ],
      new Map(),
    );
    const mcp = tab(tabs, "mcp");
    expect([...(mcp?.groupTotals.keys() ?? [])]).toEqual(["mcp-search"]);
    expect(mcp?.items.map((i) => [i.group, i.name])).toEqual([
      ["mcp-search", "Server instructions"],
      ["mcp-search", "search"],
    ]);
  });

  const instructions = (heading: string, source: string) =>
    piece({
      group: "Other context",
      label: "MCP server instructions",
      text: `## ${heading}\nuse it`,
      parts: [{ name: "Server instructions", source, text: `## ${heading}\nuse it`, lead: true }],
    });

  test("a server name with punctuation groups its instructions and normalized tool names", () => {
    const mcp = tab(
      buildTabs(
        [
          instructions("claude.ai Gmail", "claude.ai Gmail"),
          piece({ group: "Tool definitions", label: "mcp__claude_ai_Gmail__list", text: "{}" }),
        ],
        new Map(),
      ),
      "mcp",
    );
    expect(mcp?.items.map((i) => [i.group, i.name])).toEqual([
      ["claude.ai Gmail", "Server instructions"],
      ["claude.ai Gmail", "list"],
    ]);
  });

  test("a plugin name containing an underscore still strips from the tool name", () => {
    const mcp = tab(
      buildTabs(
        [
          instructions("plugin:my_plugin:srv", "srv"),
          piece({ group: "Tool definitions", label: "mcp__plugin_my_plugin_srv__go", text: "{}" }),
        ],
        new Map(),
      ),
      "mcp",
    );
    expect(mcp?.items.map((i) => [i.group, i.name])).toEqual([
      ["srv", "Server instructions"],
      ["srv", "go"],
    ]);
  });

  test("a plugin tool with no matching heading falls back to the first segment", () => {
    const mcp = tab(
      buildTabs(
        [piece({ group: "Tool definitions", label: "mcp__plugin_foo_bar__go", text: "{}" })],
        new Map(),
      ),
      "mcp",
    );
    expect(mcp?.items.map((i) => i.group)).toEqual(["bar"]);
  });

  test("a Command listing piece without parts is no longer treated as a listing total", () => {
    const tabs = buildTabs(
      [piece({ group: "Other context", label: "Command listing", text: "x" })],
      new Map(),
    );
    expect(tab(tabs, "other")?.items.map((i) => i.name)).toEqual(["Command listing"]);
  });

  test("a hook piece with empty parts shows whole and its tab total equals its count", () => {
    const hook = piece({
      group: "Hook output",
      label: "SessionStart hook",
      text: "full hook text",
      hook: "demo",
      parts: [],
    });
    const tabs = buildTabs([hook], new Map([[key("Hook output", "SessionStart hook"), 40]]));
    const hooks = tab(tabs, "hooks");
    expect(hooks?.items.map((i) => [i.name, i.text])).toEqual([["demo", "full hook text"]]);
    expect(hooks?.total).toBe(40);
  });

  test("a skill listing with no parts falls back to the whole piece", () => {
    const tabs = buildTabs(
      [
        piece({
          group: "Listings",
          label: "src",
          text: "raw listing",
          listing: "skill",
          parts: [],
        }),
      ],
      new Map(),
    );
    expect(tab(tabs, "skills")?.items.map((i) => i.text)).toEqual(["raw listing"]);
  });

  test("an agent listing with no entries falls back to the whole piece", () => {
    const tabs = buildTabs(
      [piece({ group: "Listings", label: "Agent listing", text: "none here", parts: [] })],
      new Map(),
    );
    expect(tab(tabs, "agents")?.items.map((i) => i.text)).toEqual(["none here"]);
  });

  test("the MCP intro header goes to Other, not an MCP group", () => {
    const tabs = buildTabs(
      [
        piece({
          group: "Other context",
          label: "MCP server instructions",
          text: "# intro\n## a\nx",
          parts: [
            { name: "MCP instructions header", source: "MCP server instructions", text: "# intro" },
            { name: "Server instructions", source: "a", text: "## a\nx", lead: true },
          ],
        }),
      ],
      new Map(),
    );
    expect(tab(tabs, "other")?.items.map((i) => i.name)).toEqual(["MCP instructions header"]);
    expect(tab(tabs, "mcp")?.items.map((i) => i.group)).toEqual(["a"]);
  });

  test("a tab total is the counted piece, not the sum of rounded split rows", () => {
    const tabs = buildTabs(
      [
        piece({
          group: "Listings",
          label: "src",
          text: "aaa",
          listing: "skill",
          parts: ["x", "y", "z"].map((name) => ({ name, source: "src", text: "a" })),
        }),
      ],
      new Map([[key("skill", "src"), 100]]),
    );
    expect(tab(tabs, "skills")?.total).toBe(100);
  });

  test("an uncounted piece contributes its estimate to the tab total", () => {
    const tabs = buildTabs(
      [piece({ group: "Other context", label: "Date", text: "x".repeat(35) })],
      new Map(),
    );
    expect(tab(tabs, "other")?.total).toBe(10);
  });

  test("tabs report whether any item is estimated", () => {
    const tabs = buildTabs(
      [
        piece({ group: "Other context", label: "Date", text: "abc" }),
        piece({ group: "Instructions", label: "CLAUDE.md", text: "abc" }),
      ],
      new Map([[key("Other context", "Date"), 3]]),
    );
    expect([tab(tabs, "other")?.estimated, tab(tabs, "instructions")?.estimated]).toEqual([
      false,
      true,
    ]);
  });
});

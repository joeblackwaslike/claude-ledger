import { describe, expect, test } from "bun:test";
import type { HookRecord } from "../src/startup/hooks";
import {
  hookName,
  listingParts,
  outputLabel,
  splitAgentListing,
  splitHookMessage,
  splitMcpInstructions,
} from "../src/startup/parts";

describe("outputLabel", () => {
  test("labels a hook piece from its first line after the success prefix", () => {
    expect(outputLabel("SessionStart:startup hook success: [bd prime] ready\nmore")).toBe(
      "[bd prime] ready",
    );
  });
  test("strips an additional-context prefix too", () => {
    expect(outputLabel("SubagentStart hook additional context: <note>\nx")).toBe("note");
  });
  test("is undefined when nothing follows the prefix", () => {
    expect(outputLabel("SessionStart:startup hook success:   \n  ")).toBeUndefined();
  });
});

describe("splitMcpInstructions", () => {
  test("splits by server heading and strips the plugin prefix", () => {
    const parts = splitMcpInstructions(
      "## serena\nuse symbols\n\n## plugin:claude-mem:mcp-search\nsearch first\n",
    );
    expect(parts.map((p) => [p.source, p.name, p.lead])).toEqual([
      ["serena", "Server instructions", true],
      ["mcp-search", "Server instructions", true],
    ]);
    expect(parts[1]?.text).toBe("## plugin:claude-mem:mcp-search\nsearch first");
  });

  test("keeps a known server's own subheadings inside its part", () => {
    const text =
      "## serena\nuse symbols\n## Usage\nmore\n\n## plugin:my_plugin:srv\nbody\n## Notes\nx";
    const known = new Set(["serena", "plugin_my_plugin_srv"]);
    const parts = splitMcpInstructions(text, known);
    expect(parts.map((p) => p.source)).toEqual(["serena", "srv"]);
    expect(parts[0]?.text).toContain("## Usage");
    expect(parts[1]?.text).toContain("## Notes");
  });

  test("without known servers every heading starts a section", () => {
    const text = "## serena\nuse\n## Usage\nmore";
    expect(splitMcpInstructions(text).map((p) => p.source)).toEqual(["serena", "Usage"]);
    expect(splitMcpInstructions(text, new Set()).map((p) => p.source)).toEqual(["serena", "Usage"]);
  });

  test("drops blank text before the first heading but names other text the MCP instructions header", () => {
    expect(splitMcpInstructions("\n\n## a\nx")).toHaveLength(1);
    const parts = splitMcpInstructions("stray\n## a\nx");
    expect(parts.map((p) => [p.name, p.lead ?? false])).toEqual([
      ["MCP instructions header", false],
      ["Server instructions", true],
    ]);
    expect(parts[1]?.source).toBe("a");
  });
});

describe("splitAgentListing", () => {
  test("splits the agent listing and sources each agent", () => {
    const text =
      "Available agent types:\n- Explore: read-only\n- code-reviewer: reviews\n  more\n- claude-security:scan-loader: loads";
    const parts = splitAgentListing(text, new Set(["code-reviewer"]));
    expect(parts.map((p) => [p.name, p.source])).toEqual([
      ["Explore", "built into Claude Code"],
      ["code-reviewer", "your agents · ~/.claude/agents"],
      ["claude-security:scan-loader", "plugin · claude-security"],
    ]);
    expect(parts[1]?.text).toBe("- code-reviewer: reviews\n  more");
  });
});

describe("splitAgentListing without a header", () => {
  test("keeps the first agent when there is no header line", () => {
    const parts = splitAgentListing("- a: x", new Set());
    expect(parts.map((p) => p.name)).toEqual(["a"]);
  });
});

describe("listingParts", () => {
  test("maps entries to parts", () => {
    expect(
      listingParts([{ name: "tdd", kind: "skill", source: "plugin · x", text: "- tdd: t" }]),
    ).toEqual([{ name: "tdd", source: "plugin · x", text: "- tdd: t" }]);
  });

  test("names each part from its text, keeping every colon segment", () => {
    const text = "- cc-recall:recall:backfill: Backfill discoverability records.";
    const [part] = listingParts([
      { name: "cc-recall:recall", kind: "command", source: "plugin · cc-recall", text },
    ]);
    expect(part?.name).toBe("cc-recall:recall:backfill");
  });
});

const idx = Object.assign(
  new Map([
    [
      `SessionStart\0node \${CLAUDE_PLUGIN_ROOT}/hooks/start.js`,
      "superpowers@superpowers-marketplace",
    ],
  ]),
  { complete: true },
);
const rec = (
  content: string,
  command: string,
  kind: HookRecord["kind"] = "additional_context",
): HookRecord => ({
  event: "SessionStart",
  hookName: "SessionStart:startup",
  command,
  content,
  kind,
});

describe("hookName", () => {
  test("uses the plugin name without its marketplace", () => {
    expect(hookName(rec("x", `node \${CLAUDE_PLUGIN_ROOT}/hooks/start.js`), idx)).toBe(
      "superpowers",
    );
  });

  test("falls back to the script base name without extension", () => {
    expect(hookName(rec("x", "/Users/x/bin/serena-hook.sh --flag"), idx)).toBe("serena-hook");
    expect(hookName(rec("x", "bash -c /opt/h/start.js"), idx)).toBe("start");
  });

  test("never takes a URL or an assignment token as the script path", () => {
    expect(hookName(rec("", "curl https://h/v1?key=SECRET"), idx)).toBe("SessionStart:startup");
    expect(hookName(rec("", "env KEY=a/b run"), idx)).toBe("SessionStart:startup");
    expect(hookName(rec("", "run --flag=a/b"), idx)).toBe("SessionStart:startup");
    expect(hookName(rec("", "curl https://h/v1 /opt/h/real.sh"), idx)).toBe("SessionStart:startup");
  });

  test("takes only the first token, or the one after an interpreter and its flags", () => {
    expect(hookName(rec("", "cat ~/.config/x/token"), idx)).toBe("SessionStart:startup");
    expect(hookName(rec("", "bash -c 'cd /x && ./run.sh'"), idx)).toBe("SessionStart:startup");
    expect(hookName(rec("", "echo $HOME"), idx)).toBe("SessionStart:startup");
    expect(hookName(rec("", "//host/share/x.sh"), idx)).toBe("SessionStart:startup");
    expect(hookName(rec("", 'node "${CLAUDE_PLUGIN_ROOT}/hooks/start.js"'), idx)).toBe("start");
    expect(hookName(rec("", "bun /x/session-start-live-state.ts"), idx)).toBe(
      "session-start-live-state",
    );
  });

  test("caps a script name at 40 characters", () => {
    expect(hookName(rec("", `/x/${"a".repeat(50)}.sh`), idx)).toBe(`${"a".repeat(40)}…`);
  });

  test("accepts quoted and environment-variable script paths", () => {
    expect(hookName(rec("x", 'bash "${CLAUDE_PLUGIN_ROOT}/hooks/x.sh"'), idx)).toBe("x");
    expect(hookName(rec("x", 'bash "$HOME/.claude/hooks/x.sh"'), idx)).toBe("x");
    expect(hookName(rec("x", "bash $HOME/.claude/hooks/x.sh"), idx)).toBe("x");
    expect(hookName(rec("", "curl https://h/v1?key=S"), idx)).toBe("SessionStart:startup");
    expect(hookName(rec("", "KEY=a/b"), idx)).toBe("SessionStart:startup");
  });

  test("falls back to the record hook name when no token is a path", () => {
    expect(hookName(rec("", "echo hi"), idx)).toBe("SessionStart:startup");
  });
});

describe("hookName from content", () => {
  test("uses the tag name of a leading XML-ish tag", () => {
    expect(hookName(rec('\n<live-state project="p">\nx</live-state>', ""), idx)).toBe("live-state");
    expect(hookName(rec("<EXTREMELY_IMPORTANT>\nx", ""), idx)).toBe("EXTREMELY_IMPORTANT");
  });
  test("drops bold and code markers inside the first line", () => {
    expect(hookName(rec("**IMPORTANT**: use `serena` first", ""), idx)).toBe(
      "IMPORTANT: use serena first",
    );
  });

  test("strips markdown markers from the first non-blank line", () => {
    expect(hookName(rec("\n\n## **Serena** ready**", ""), idx)).toBe("Serena ready");
    expect(hookName(rec("> - Plain line", ""), idx)).toBe("Plain line");
  });

  test("cuts a long first line to 40 characters with an ellipsis", () => {
    const name = hookName(rec("a".repeat(60), ""), idx);
    expect(name).toBe(`${"a".repeat(40)}…`);
  });

  test("falls back to the record hook name when content is blank", () => {
    expect(hookName(rec("  \n ", "echo hi"), idx)).toBe("SessionStart:startup");
  });

  test("never uses the command text", () => {
    expect(hookName(rec("", "echo SECRET"), idx)).toBe("SessionStart:startup");
  });
});

describe("splitHookMessage", () => {
  test("keeps all text when records are out of order or missing", () => {
    const body = "AAA first block\n\nBBB second block";
    const parts = splitHookMessage(
      `SessionStart hook additional context: ${body}`,
      [rec("BBB second block", ""), rec("AAA first block", ""), rec("ZZZ absent", "")],
      idx,
    );
    const strip = (t: string) => t.replace(/\s+/g, "");
    expect(strip(parts.map((p) => p.text).join(""))).toBe(strip(body));
  });

  test("names parts of a split array-content record from their text", () => {
    const items = [
      "Serena is ready for this project.",
      "<EXTREMELY_IMPORTANT>\nUse skills.\n</EXTREMELY_IMPORTANT>",
      '<live-state project="p">\nstate\n</live-state>',
    ];
    const records = items.map((c) => rec(c, ""));
    const parts = splitHookMessage(
      `SessionStart hook additional context: ${items.join("\n\n")}`,
      records,
      idx,
    );
    expect(parts.map((p) => p.name)).toEqual([
      "Serena is ready for this project.",
      "EXTREMELY_IMPORTANT",
      "live-state",
    ]);
  });

  test("splits the shared hook message by recorded content and names each part", () => {
    const text =
      "SessionStart hook additional context: reminder line\n<SP>superpowers body</SP>\nmem rules\n<mem>timeline</mem>";
    const parts = splitHookMessage(
      text,
      [
        rec("reminder line", "/Users/x/bin/serena-hook.sh"),
        rec("<SP>superpowers body</SP>", `node \${CLAUDE_PLUGIN_ROOT}/hooks/start.js`),
      ],
      idx,
    );
    expect(parts.map((p) => p.name)).toEqual(["serena-hook", "superpowers", "unrecognized hook"]);
    expect(parts[2]?.text).toBe("mem rules\n<mem>timeline</mem>");
    expect(parts.every((p) => p.source === "shared hook message")).toBe(true);
  });

  test("strips the header when a newline follows the colon", () => {
    const parts = splitHookMessage(
      "SessionStart hook additional context:\nalpha",
      [rec("alpha", "/a/a.sh")],
      idx,
    );
    expect(parts.map((p) => [p.name, p.text])).toEqual([["a", "alpha"]]);
  });

  test("gives two records of identical content their own occurrence in order", () => {
    const parts = splitHookMessage(
      "same\nmid\nsame",
      [rec("same", "/a/one.sh"), rec("same", "/a/two.sh")],
      idx,
    );
    expect(parts.map((p) => [p.name, p.text])).toEqual([
      ["one", "same"],
      ["unrecognized hook", "mid"],
      ["two", "same"],
    ]);
  });

  test("keeps all text when no record matches", () => {
    const parts = splitHookMessage("SessionStart hook additional context: only text", [], idx);
    expect(parts).toEqual([
      { name: "unrecognized hook", source: "shared hook message", text: "only text" },
    ]);
  });

  test("ignores success records and skips records whose content is absent", () => {
    const parts = splitHookMessage(
      "alpha\nbeta",
      [rec("alpha", "/a/ok.sh", "success"), rec("missing", "/a/gone.sh"), rec("beta", "/a/b.sh")],
      idx,
    );
    expect(parts.map((p) => [p.name, p.text])).toEqual([
      ["unrecognized hook", "alpha"],
      ["b", "beta"],
    ]);
  });
});

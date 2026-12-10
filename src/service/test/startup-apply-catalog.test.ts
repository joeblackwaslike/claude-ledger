import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import deniable from "../src/startup/deniable-tools.json";
import type { OutputPiece } from "../src/startup/output";
import type { SettingsFile } from "../src/startup/settings";
import { buildTips, type TipsInput } from "../src/startup/tips";

const FIXTURE = new URL("../src/startup/apply-catalog.fixture.json", import.meta.url);

const piece = (group: OutputPiece["group"], label: string, text = "x"): OutputPiece => ({
  group,
  label,
  hash: group === "Listings" && label !== "Skill listing" ? null : `h-${label}`,
  text,
  stale: false,
});

const hookCommand = "echo representative";

const file = (
  scope: SettingsFile["scope"],
  values: Record<string, unknown> = {},
): SettingsFile => ({
  scope,
  path: `/cfg/${scope}.json`,
  state: scope === "user" ? "ok" : "missing",
  symlink: false,
  parentSymlink: false,
  mtimeMs: null,
  blocked: [],
  blockedLeaves: [],
  values,
});

function representative(): TipsInput {
  const hookLabel = "SessionStart:startup hook 1";
  return {
    pieces: [
      ...[...deniable, "Bash", "mcp__github__list", "mcp__claude_ai_Notion__search"].map((n) =>
        piece("Tool definitions", n),
      ),
      piece("System prompt", "System prompt · block 0"),
      piece("Listings", "Skill listing"),
      piece("Listings", "Agent listing"),
      piece("Listings", "Deferred tool list"),
      piece("Listings", "your skills", "- alpha: a\n- beta: b"),
      piece("Listings", "plugin · tool"),
      piece("Instructions", "~/.claude/projects/p/memory/MEMORY.md"),
      piece("Instructions", "~/CLAUDE.md"),
      piece("Hook output", hookLabel),
    ],
    hooks: new Map([
      [
        hookLabel,
        {
          event: "SessionStart",
          hookName: "SessionStart:startup",
          command: hookCommand,
          content: "c",
          kind: "success",
        },
      ],
    ]),
    pluginHooks: new Map(),
    files: [
      file("managed"),
      file("local"),
      file("project"),
      file("user", {
        "enabledPlugins.tool@market": true,
        hooks: [{ event: "SessionStart", matcher: "", command: hookCommand }],
      }),
    ],
    tokens: new Map(),
    home: "/home/u",
    sessionStart: "2026-12-01T10:00:00.000Z",
  };
}

function appliable() {
  return buildTips(representative())
    .filter((t) => t.view.scopes.length > 0)
    .map((t) => ({ tipId: t.view.id, scopes: t.view.scopes, change: t.change }));
}

describe("apply catalog fixture", () => {
  test("lists every change the app must accept, and is not stale", () => {
    const actual = `${JSON.stringify(appliable(), null, 2)}\n`;
    if (process.env.UPDATE_APPLY_CATALOG === "1") writeFileSync(FIXTURE, actual);
    const committed = JSON.parse(readFileSync(FIXTURE, "utf8"));
    expect(committed).toEqual(JSON.parse(actual));
  });

  test("the representative context reaches every kind of change", () => {
    const kinds = new Set(
      appliable().map((a) => {
        const c = a.change;
        if (c.op === "removeHook") return "removeHook";
        return c.op === "info" ? "info" : `${c.op}:${c.keyPath.join(".")}`;
      }),
    );
    for (const expected of [
      "append:permissions.deny",
      "append:disabledMcpjsonServers",
      "set:disableClaudeAiConnectors",
      "set:includeGitInstructions",
      "set:autoMemoryEnabled",
      "set:skillListingBudgetFraction",
      "set:skillListingMaxDescChars",
      "set:enabledPlugins.tool@market",
      "set:skillOverrides.alpha",
      "removeHook",
    ])
      expect(kinds).toContain(expected);
    expect([...kinds].some((k) => k.startsWith("set:env."))).toBe(true);
  });
});

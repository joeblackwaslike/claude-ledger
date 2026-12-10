import { describe, expect, test } from "bun:test";
import deniable from "../src/startup/deniable-tools.json";
import type { HookRecord } from "../src/startup/hooks";
import type { OutputPiece } from "../src/startup/output";
import type { Scope, SettingsFile } from "../src/startup/settings";
import { buildTips, type TipsInput, tipsFor, tokenMap } from "../src/startup/tips";
import type { Breakdown } from "../src/startup/types";

const START = "2026-12-01T10:00:00.000Z";
const BEFORE = Date.parse(START) - 1000;
const AFTER = Date.parse(START) + 1000;

const piece = (group: OutputPiece["group"], label: string, text = "x"): OutputPiece => ({
  group,
  label,
  hash: group === "Listings" && label !== "Skill listing" ? null : `h-${label}`,
  text,
  stale: false,
});

const SCOPES: Scope[] = ["managed", "local", "project", "user"];

function files(over: Partial<Record<Scope, Partial<SettingsFile>>> = {}): SettingsFile[] {
  return SCOPES.map((scope) => ({
    scope,
    path: `/cfg/${scope}.json`,
    state: "missing",
    symlink: false,
    parentSymlink: false,
    mtimeMs: null,
    blocked: [],
    blockedLeaves: [],
    values: {},
    ...(over[scope] ? { state: "ok" as const, mtimeMs: BEFORE, ...over[scope] } : {}),
  }));
}

function input(over: Partial<TipsInput> = {}): TipsInput {
  return {
    pieces: [],
    hooks: new Map(),
    pluginHooks: new Map(),
    files: files(),
    tokens: new Map(),
    home: "/home/u",
    sessionStart: START,
    ...over,
  };
}

const tip = (i: TipsInput, id: string) => tipsFor(i).find((t) => t.id === id);
const tools = (...names: string[]) => names.map((n) => piece("Tool definitions", n));

describe("tool tips", () => {
  test("offers no tip for Bash, Read, Edit or Write", () => {
    const ids = tipsFor(input({ pieces: tools("Bash", "Read", "Edit", "Write", "Grep") })).map(
      (t) => t.id,
    );
    expect(ids).toContain("deny-tool-Grep");
    expect(ids.some((id) => /deny-tool-(Bash|Read|Edit|Write)$/.test(id))).toBe(false);
  });

  test("warns that denying Agent turns off every subagent", () => {
    expect(tip(input({ pieces: tools("Agent") }), "deny-tool-Agent")?.warning).toContain(
      "subagent",
    );
  });

  test("marks a deny already present as set", () => {
    const i = input({
      pieces: tools("WebFetch"),
      files: files({ user: { values: { "permissions.deny": ["WebFetch"] } } }),
    });
    const t = tip(i, "deny-tool-WebFetch");
    expect(t?.state).toBe("set");
    expect(t?.apply).toBe(false);
  });

  test("marks a deny set only by managed settings as admin", () => {
    const i = input({
      pieces: tools("WebFetch"),
      files: files({ managed: { values: { "permissions.deny": ["WebFetch"] } } }),
    });
    expect(tip(i, "deny-tool-WebFetch")?.state).toBe("admin");
  });

  test("marks set-after-session when the row exists but the tip was set since", () => {
    const i = input({
      pieces: tools("WebFetch"),
      files: files({ user: { mtimeMs: AFTER, values: { "permissions.deny": ["WebFetch"] } } }),
    });
    expect(tip(i, "deny-tool-WebFetch")?.state).toBe("set-after-session");
  });

  test("offers the env alternative with a string value", () => {
    const t = buildTips(input({ pieces: tools("WebFetch") })).find(
      (b) => b.view.id === "env-disable-web-fetch",
    );
    expect(t?.change).toEqual({
      op: "set",
      keyPath: ["env", "CLAUDE_CODE_DISABLE_WEB_FETCH"],
      value: "1",
    });
  });

  test("offers the attribution header tip with value 0", () => {
    const t = buildTips(
      input({ pieces: [piece("System prompt", "System prompt · block 0")] }),
    ).find((b) => b.view.id === "attribution-header");
    expect(t?.change).toEqual({
      op: "set",
      keyPath: ["env", "CLAUDE_CODE_ATTRIBUTION_HEADER"],
      value: "0",
    });
  });
});

describe("state", () => {
  const sys = [piece("System prompt", "System prompt · block 0")];

  test("marks a scalar overridden by a higher file", () => {
    const i = input({
      pieces: sys,
      files: files({
        user: { values: { includeGitInstructions: false } },
        local: { values: { includeGitInstructions: true } },
      }),
    });
    expect(tip(i, "include-git-instructions")?.state).toBe("overridden");
    expect(tip(i, "include-git-instructions")?.overriddenBy).toBe("local");
  });

  test("a wrong-typed scalar counts as not set", () => {
    const i = input({
      pieces: sys,
      files: files({ user: { values: { includeGitInstructions: "false" } } }),
    });
    const t = tip(i, "include-git-instructions");
    expect(t?.state).toBe("not-set");
    expect(t?.scopes).toEqual(["local"]);
  });

  test("a wrong-typed deny list counts as not set and has no Apply for that file", () => {
    const wrong = { values: { "permissions.deny": { x: 1 } } };
    const one = tip(
      input({ pieces: tools("WebFetch"), files: files({ user: wrong }) }),
      "deny-tool-WebFetch",
    );
    expect(one?.state).toBe("not-set");
    expect(one?.scopes).toEqual(["local"]);
    expect(one?.apply).toBe(true);
    const both = tip(
      input({ pieces: tools("WebFetch"), files: files({ user: wrong, local: wrong }) }),
      "deny-tool-WebFetch",
    );
    expect(both?.apply).toBe(false);
  });

  test("a wrong-typed parent blocks Apply for that file", () => {
    const blocked = (b: string) => ({ blocked: [b] });
    const deny = tip(
      input({
        pieces: tools("WebFetch"),
        files: files({ user: blocked("permissions"), local: blocked("permissions") }),
      }),
      "deny-tool-WebFetch",
    );
    expect(deny?.scopes).toEqual([]);
    expect(deny?.apply).toBe(false);
    const env = tip(
      input({ pieces: tools("WebFetch"), files: files({ user: blocked("env") }) }),
      "env-disable-web-fetch",
    );
    expect(env?.scopes).toEqual(["local"]);
    const both = tip(
      input({
        pieces: tools("WebFetch"),
        files: files({ user: blocked("env"), local: blocked("env") }),
      }),
      "env-disable-web-fetch",
    );
    expect(both?.apply).toBe(false);
  });

  test("an invalid or symlinked target has no Apply for that scope", () => {
    const i = input({
      pieces: tools("WebFetch"),
      files: files({ user: { state: "invalid" }, local: { symlink: true } }),
    });
    const t = tip(i, "deny-tool-WebFetch");
    expect(t?.scopes).toEqual([]);
    expect(t?.apply).toBe(false);
  });
});

describe("apply eligibility", () => {
  const listing = (source: string, text: string) => piece("Listings", source, text);

  test("offers Apply to a deny tip only for the fixed deniable tool list", () => {
    const i = input({ pieces: tools(...deniable, "Frobnicate") });
    for (const name of deniable)
      expect(tip(i, `deny-tool-${name}`)?.scopes).toEqual(["user", "local"]);
    expect(tip(i, "deny-tool-Frobnicate")?.scopes).toEqual([]);
    expect(tip(i, "deny-tool-Frobnicate")?.apply).toBe(false);
  });

  test("builds key paths as arrays so dots in names are never split", () => {
    const i = input({
      pieces: [
        piece("Listings", "Skill listing"),
        listing("your skills", "- foo.bar: x"),
        listing("plugin · my.plug", "- y"),
      ],
      files: files({ user: { values: { "enabledPlugins.my.plug@mk.x": true } } }),
    });
    const built = buildTips(i);
    const change = (id: string) => built.find((b) => b.view.id === id)?.change;
    expect(change("skill-off-foo.bar")).toEqual({
      op: "set",
      keyPath: ["skillOverrides", "foo.bar"],
      value: "off",
    });
    expect(change("plugin-off-my.plug@mk.x")).toEqual({
      op: "set",
      keyPath: ["enabledPlugins", "my.plug@mk.x"],
      value: false,
    });
    expect(tip(i, "skill-off-foo.bar")?.scopes).toEqual(["user", "local"]);
    expect(tip(i, "plugin-off-my.plug@mk.x")?.scopes).toEqual(["user", "local"]);
  });

  test("a skill name longer than the app accepts is info only", () => {
    const name = "a".repeat(129);
    const t = tip(
      input({
        pieces: [piece("Listings", "Skill listing"), listing("your skills", `- ${name}: x`)],
      }),
      `skill-off-${name}`,
    );
    expect(t?.scopes).toEqual([]);
  });

  test("no Apply-able tip id can exceed the app's id pattern", () => {
    const pattern = /^[A-Za-z0-9][A-Za-z0-9@._:-]{0,255}$/;
    const skill = "s".repeat(128);
    const plugin = `${"p".repeat(100)}@${"m".repeat(27)}`;
    const i = input({
      pieces: [
        ...tools("mcp__".concat("x".repeat(300), "__a"), "mcp__sp ace__a"),
        piece("Listings", "Skill listing"),
        listing("your skills", `- ${skill}: x`),
        listing(`plugin · ${"p".repeat(100)}`, "- y"),
        piece("Hook output", `SessionStart:${"h".repeat(300)} hook 1`),
      ],
      files: files({ user: { values: { [`enabledPlugins.${plugin}`]: true } } }),
      hooks: new Map([
        [
          `SessionStart:${"h".repeat(300)} hook 1`,
          { event: "SessionStart", hookName: "x", command: "c", content: "c", kind: "success" },
        ],
      ]),
    });
    const all = tipsFor(i);
    expect(all.some((t) => t.id === `skill-off-${skill}`)).toBe(true);
    for (const t of all.filter((x) => x.scopes.length > 0)) expect(pattern.test(t.id)).toBe(true);
    expect(
      all.filter((t) => t.id.startsWith("mcpjson-off-")).every((t) => t.scopes.length === 0),
    ).toBe(true);
  });
});

describe("precedence", () => {
  const sys = [piece("System prompt", "System prompt · block 0")];
  const git = (v: boolean) => ({ values: { includeGitInstructions: v } });
  const scopesOf = (over: Partial<Record<Scope, Partial<SettingsFile>>>) =>
    tip(input({ pieces: sys, files: files(over) }), "include-git-instructions")?.scopes;

  test("offers both scopes when nothing higher disagrees", () => {
    expect(scopesOf({})).toEqual(["user", "local"]);
    expect(scopesOf({ user: git(true) })).toEqual(["user", "local"]);
  });

  test("drops user when the project file sets a different value", () => {
    expect(scopesOf({ project: git(true) })).toEqual(["local"]);
  });

  test("drops user when the local file sets a different value but keeps local", () => {
    const t = tip(
      input({ pieces: sys, files: files({ local: git(true), user: git(false) }) }),
      "include-git-instructions",
    );
    expect(t?.state).toBe("overridden");
    expect(t?.scopes).toEqual(["local"]);
    expect(t?.apply).toBe(true);
  });

  test("offers no scope when managed settings set a different value", () => {
    const t = tip(
      input({ pieces: sys, files: files({ managed: git(true) }) }),
      "include-git-instructions",
    );
    expect(t?.scopes).toEqual([]);
    expect(t?.apply).toBe(false);
  });

  test("a higher file with the same value does not restrict scopes", () => {
    expect(scopesOf({ project: git(false) })).toEqual(["user", "local"]);
  });
});

describe("hooks", () => {
  const record = (command: string): HookRecord => ({
    event: "SessionStart",
    hookName: "SessionStart:startup",
    command,
    content: "c",
    kind: "success",
  });
  const label = "SessionStart:startup hook 1";
  const hookPiece = [piece("Hook output", label)];
  const entry = (command: string) => ({ event: "SessionStart", matcher: "", command });

  test("offers plugin-off for a plugin hook", () => {
    const command = `\${CLAUDE_PLUGIN_ROOT}/hooks/start.sh`;
    const i = input({
      pieces: hookPiece,
      hooks: new Map([[label, record(command)]]),
      pluginHooks: new Map([[`SessionStart\0${command}`, "tool@market"]]),
    });
    const [t] = buildTips(i);
    expect(t?.view.id).toBe("hook-plugin-off-sessionstart-startup-hook-1");
    expect(t?.change).toEqual({
      op: "set",
      keyPath: ["enabledPlugins", "tool@market"],
      value: false,
    });
    expect(t?.view.warning).toContain("whole plugin");
  });

  test("offers hook-remove with both locations when the same command is in user and local", () => {
    const i = input({
      pieces: hookPiece,
      hooks: new Map([[label, record("echo hi")]]),
      files: files({
        user: { values: { hooks: [entry("echo hi")] } },
        local: { values: { hooks: [entry("echo hi")] } },
      }),
    });
    const t = tip(i, "hook-remove-sessionstart-startup-hook-1");
    expect(t?.locations).toEqual([
      { scope: "user", applicable: true },
      { scope: "local", applicable: true },
    ]);
    expect(t?.scopes).toEqual(["user", "local"]);
    expect(t?.apply).toBe(true);
    expect(t?.warning).toContain("every copy");
  });

  test("lists a managed copy as not applicable and warns about every copy", () => {
    const i = input({
      pieces: hookPiece,
      hooks: new Map([[label, record("echo hi")]]),
      files: files({
        managed: { values: { hooks: [entry("echo hi")] } },
        user: { values: { hooks: [entry("echo hi")] } },
      }),
    });
    const t = tip(i, "hook-remove-sessionstart-startup-hook-1");
    expect(t?.locations).toEqual([
      { scope: "managed", applicable: false },
      { scope: "user", applicable: true },
    ]);
    expect(t?.scopes).toEqual(["user"]);
    expect(t?.warning).toContain("every copy");
  });

  test("marks a file with the same hook in two matcher groups as not applicable", () => {
    const i = input({
      pieces: hookPiece,
      hooks: new Map([[label, record("echo hi")]]),
      files: files({
        user: {
          values: {
            hooks: [
              { event: "SessionStart", matcher: "startup", command: "echo hi" },
              { event: "SessionStart", matcher: "resume", command: "echo hi" },
            ],
          },
        },
      }),
    });
    const t = tip(i, "hook-remove-sessionstart-startup-hook-1");
    expect(t?.locations).toEqual([{ scope: "user", applicable: false }]);
    expect(t?.scopes).toEqual([]);
    expect(t?.apply).toBe(false);
  });

  test("keeps the plugin as a non-applicable location beside a settings copy", () => {
    const command = "echo hi";
    const i = input({
      pieces: hookPiece,
      hooks: new Map([[label, record(command)]]),
      pluginHooks: new Map([[`SessionStart\0${command}`, "tool@market"]]),
      files: files({ user: { values: { hooks: [entry(command)] } } }),
    });
    const t = tip(i, "hook-remove-sessionstart-startup-hook-1");
    expect(t?.locations).toEqual([
      { scope: "user", applicable: true },
      { scope: "plugin", applicable: false },
    ]);
    expect(t?.scopes).toEqual(["user"]);
    expect(t?.warning).toContain("every copy");
    expect(t?.warning).toContain("tool@market");
  });

  test("has no Apply for a hook only in project settings.json", () => {
    const i = input({
      pieces: hookPiece,
      hooks: new Map([[label, record("echo hi")]]),
      files: files({ project: { values: { hooks: [entry("echo hi")] } } }),
    });
    const t = tip(i, "hook-remove-sessionstart-startup-hook-1");
    expect(t?.locations).toEqual([{ scope: "project", applicable: false }]);
    expect(t?.apply).toBe(false);
  });

  test("has no Apply for disableAllHooks, which is an info tip", () => {
    const i = input({ pieces: hookPiece, hooks: new Map([[label, record("echo hi")]]) });
    const t = tip(i, "hooks-disable-all");
    expect(t?.rows).toEqual([label]);
    expect(t?.apply).toBe(false);
    expect(t?.state).toBe("not-set");
    const set = input({
      pieces: hookPiece,
      files: files({ user: { values: { disableAllHooks: true } } }),
    });
    expect(tip(set, "hooks-disable-all")?.state).toBe("set");
  });

  test("a non-object hooks block in a file gives no hook-remove for it", () => {
    const i = input({
      pieces: hookPiece,
      hooks: new Map([[label, record("echo hi")]]),
      files: files({ user: { blocked: ["hooks"], values: { hooks: [] } } }),
    });
    expect(tip(i, "hook-remove-sessionstart-startup-hook-1")).toBeUndefined();
    expect(tip(i, "hooks-disable-all")?.rows).toEqual([label]);
  });

  test("an unmatched hook piece falls to the disable-all info tip", () => {
    expect(tip(input({ pieces: hookPiece }), "hooks-disable-all")?.rows).toEqual([label]);
  });

  test("the unresolved-hook tip says the hook can't be found and keeps the disableAllHooks note", () => {
    const t = tip(input({ pieces: hookPiece }), "hooks-disable-all");
    expect(t?.removes).toBe(
      "Claude Ledger can't find this hook in your settings files or plugins. If you removed it, new sessions won't run it.",
    );
    expect(t?.warning).toContain("disableAllHooks");
  });
});

describe("listings, memory and mcp", () => {
  const listing = (source: string, text: string) => piece("Listings", source, text);

  test("offers per-skill off and name-only tips, but not for plugin skills", () => {
    const i = input({
      pieces: [
        piece("Listings", "Skill listing"),
        listing("your skills", "- alpha: does a\n- beta: does b"),
        listing("plugin · tool", "- tool:gamma: g"),
      ],
      files: files({ user: { values: { "enabledPlugins.tool@market": true } } }),
    });
    const ids = tipsFor(i).map((t) => t.id);
    expect(ids).toContain("skill-off-alpha");
    expect(ids).toContain("skill-name-only-beta");
    expect(ids).not.toContain("skill-off-tool:gamma");
    expect(ids).toContain("plugin-off-tool@market");
    const c = buildTips(i).find((b) => b.view.id === "skill-name-only-alpha");
    expect(c?.change).toEqual({
      op: "set",
      keyPath: ["skillOverrides", "alpha"],
      value: "name-only",
    });
  });

  test("treats an effective off override as already satisfying name-only", () => {
    const i = input({
      pieces: [listing("your skills", "- alpha: a")],
      files: files({ user: { values: { "skillOverrides.alpha": "off" } } }),
    });
    const t = tip(i, "skill-name-only-alpha");
    expect(t?.state).toBe("set");
    expect(t?.apply).toBe(false);
    expect(tip(i, "skill-off-alpha")?.state).toBe("set");
  });

  test("lists a skill once when two listing sources carry the same name", () => {
    const i = input({
      pieces: [
        piece("Listings", "Skill listing"),
        listing("your skills", "- alpha: a"),
        listing("project skills", "- alpha: a again"),
      ],
    });
    const ids = tipsFor(i).map((t) => t.id);
    expect(ids.filter((id) => id === "skill-off-alpha")).toHaveLength(1);
    expect(ids.filter((id) => id === "skill-name-only-alpha")).toHaveLength(1);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("sums whole-row savings and gives null for per-skill and partial tips", () => {
    const i = input({
      pieces: [
        ...tools("WebFetch"),
        piece("Listings", "Skill listing"),
        listing("your skills", "- alpha: a"),
        piece("System prompt", "System prompt · block 0"),
      ],
      tokens: new Map([
        ["WebFetch", 300],
        ["Skill listing", 5000],
        ["your skills", 900],
        ["System prompt · block 0", 4000],
      ]),
    });
    expect(tip(i, "deny-tool-WebFetch")?.saving).toBe(300);
    expect(tip(i, "skill-off-alpha")?.saving).toBeNull();
    expect(tip(i, "skill-listing-budget")?.saving).toBeNull();
    expect(tip(i, "include-git-instructions")?.saving).toBeNull();
  });

  test("savings are null for every tip when nothing was counted", () => {
    const i = input({ pieces: tools("WebFetch") });
    expect(tip(i, "deny-tool-WebFetch")?.saving).toBeNull();
  });

  test("sums the rows of a multi-row tip and is null when one is uncounted", () => {
    const pieces = tools("CronCreate", "CronList");
    const counted = tip(
      input({
        pieces,
        tokens: new Map([
          ["CronCreate", 10],
          ["CronList", 5],
        ]),
      }),
      "env-disable-cron",
    );
    expect(counted?.saving).toBe(15);
    const partial = tip(
      input({ pieces, tokens: new Map([["CronCreate", 10]]) }),
      "env-disable-cron",
    );
    expect(partial?.saving).toBeNull();
  });

  test("builds the claude-md-exclude change from an absolute path and skips managed files", () => {
    const i = input({
      pieces: [
        piece("Instructions", "~/.claude/AGENTS.md"),
        piece("Instructions", "/Library/Application Support/ClaudeCode/CLAUDE.md"),
        piece("Instructions", "/repo/a*b/CLAUDE.md"),
        piece("Instructions", "Instructions wrapper"),
        piece("Instructions", "~/.claude/projects/x/memory/MEMORY.md"),
      ],
    });
    const built = buildTips(i);
    const ids = built.map((b) => b.view.id);
    expect(ids).toEqual(["claude-md-exclude-claude-agents-md", "auto-memory"]);
    expect(built[0]?.change).toEqual({
      op: "append",
      keyPath: ["claudeMdExcludes"],
      value: "/home/u/.claude/AGENTS.md",
    });
  });

  test("claude-md-exclude is info only because symlinked files report a resolved path", () => {
    const t = tip(
      input({ pieces: [piece("Instructions", "~/.claude/AGENTS.md")] }),
      "claude-md-exclude-claude-agents-md",
    );
    expect(t?.scopes).toEqual([]);
    expect(t?.apply).toBe(false);
  });

  test("offers mcp tips per server and a connectors tip, plus an info tip for deferred tools", () => {
    const i = input({
      pieces: [
        ...tools("mcp__srv__a", "mcp__srv__b", "mcp__claude_ai_Mail__send", "mcp__plugin_x_y__z"),
        piece("Listings", "Deferred tool list"),
      ],
      tokens: new Map([
        ["mcp__srv__a", 7],
        ["mcp__srv__b", 8],
      ]),
    });
    const ids = tipsFor(i).map((t) => t.id);
    expect(ids).toContain("mcpjson-off-srv");
    expect(ids).toContain("claude-ai-connectors");
    expect(ids).not.toContain("mcpjson-off-plugin_x_y");
    expect(ids.some((id) => id.startsWith("deny-tool-mcp__"))).toBe(false);
    expect(tip(i, "mcpjson-off-srv")?.saving).toBe(15);
    expect(tip(i, "mcp-description-length")?.apply).toBe(false);
  });
});

describe("mcp description length", () => {
  const withValue = (value: unknown) =>
    input({
      pieces: [piece("Listings", "Deferred tool list")],
      files: files({
        user: { values: { "env.CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH": value } },
      }),
    });

  test.each([[null], ["abc"], ["0"], [0], [-5], [1.5], [""]])("%p does not count as set", (v) => {
    expect(tip(withValue(v), "mcp-description-length")?.state).toBe("not-set");
  });

  test.each([["2000"], [2000]])("%p counts as set", (v) => {
    expect(tip(withValue(v), "mcp-description-length")?.state).toBe("set");
  });
});

describe("auto memory tip", () => {
  const memory = (label: string) =>
    tipsFor(input({ pieces: [piece("Instructions", label)] })).map((t) => t.id);

  test("offers it for a MEMORY.md under the config dir's projects memory folder", () => {
    expect(memory("~/.claude/projects/-Users-u-repo/memory/MEMORY.md")).toEqual(["auto-memory"]);
    expect(memory("/home/u/.claude/projects/x/memory/MEMORY.md")).toEqual(["auto-memory"]);
  });

  test("uses the exclude tip for any other MEMORY.md", () => {
    expect(memory("/repo/MEMORY.md")).toEqual(["claude-md-exclude-repo-memory-md"]);
    expect(memory("~/.claude/MEMORY.md")).toEqual(["claude-md-exclude-claude-memory-md"]);
    expect(memory("/home/u/.claude/projects/x/notes/MEMORY.md")).toEqual([
      "claude-md-exclude-home-u-claude-projects-x-notes-memory-md",
    ]);
  });

  test("honours a custom config dir", () => {
    const i = input({
      configDir: "/cfg",
      pieces: [piece("Instructions", "/cfg/projects/x/memory/MEMORY.md")],
    });
    expect(tipsFor(i).map((t) => t.id)).toEqual(["auto-memory"]);
  });
});

describe("catalog", () => {
  test("every tip carries the verified version and a code.claude.com docs URL", () => {
    const i = input({
      pieces: [
        ...tools("WebFetch", "Agent", "mcp__srv__a"),
        piece("System prompt", "System prompt · block 0"),
        piece("Listings", "Skill listing"),
        piece("Listings", "Agent listing"),
        piece("Listings", "Deferred tool list"),
        piece("Listings", "your skills", "- alpha: a"),
        piece("Instructions", "~/.claude/CLAUDE.md"),
        piece("Hook output", "SessionStart:startup hook 1"),
      ],
    });
    const all = tipsFor(i);
    expect(all.length).toBeGreaterThan(10);
    for (const t of all) {
      expect(t.verifiedVersion).toBe("2.1.337");
      expect(t.docUrl.startsWith("https://code.claude.com/docs/")).toBe(true);
    }
  });

  test("tokenMap adds a plugin's skill and command listing rows under one label", () => {
    const b = {
      groups: [],
      listings: {
        rows: [],
        header: 0,
        bySource: [
          { listing: "skill", rows: [{ source: "plugin · p", entries: 1, tokens: 40 }] },
          { listing: "command", rows: [{ source: "plugin · p", entries: 1, tokens: 10 }] },
        ],
      },
    } as unknown as Breakdown;
    expect(tokenMap(b).get("plugin · p")).toBe(50);
  });

  test("tokenMap keys rows and listing sources by label", () => {
    const b = {
      groups: [{ group: "Tool definitions", tokens: 5, rows: [{ label: "Grep", tokens: 5 }] }],
      listings: {
        rows: [],
        header: 0,
        bySource: [{ listing: "skill", rows: [{ source: "your skills", entries: 1, tokens: 9 }] }],
      },
    } as unknown as Breakdown;
    expect([...tokenMap(b)]).toEqual([
      ["Grep", 5],
      ["your skills", 9],
    ]);
    expect(tokenMap(null).size).toBe(0);
  });
});

describe("strictness-directional listing tips", () => {
  const pieces = [piece("Listings", "Skill listing")];
  const cases: [string, string, number, number, number][] = [
    ["skill-listing-budget", "skillListingBudgetFraction", 0.001, 0.005, 0.01],
    ["skill-listing-desc-chars", "skillListingMaxDescChars", 128, 512, 1024],
  ];

  for (const [id, key, below, equal, above] of cases) {
    const at = (value: number, scope: Scope = "user") =>
      tip(input({ pieces, files: files({ [scope]: { values: { [key]: value } } }) }), id);

    test(`${id} is set and has no Apply when the effective value is stricter`, () => {
      const t = at(below);
      expect(t?.state).toBe("set");
      expect(t?.apply).toBe(false);
    });

    test(`${id} is set when the effective value equals the proposed one`, () => {
      const t = at(equal);
      expect(t?.state).toBe("set");
      expect(t?.apply).toBe(false);
    });

    test(`${id} stays not-set with Apply when the effective value is looser`, () => {
      const t = at(above);
      expect(t?.state).toBe("not-set");
    });

    test(`${id} judges only the highest-precedence file`, () => {
      const t = tip(
        input({
          pieces,
          files: files({
            local: { values: { [key]: above } },
            user: { values: { [key]: below } },
          }),
        }),
        id,
      );
      expect(t?.state).not.toBe("set");
    });
  }
});

describe("check-based info tips follow precedence", () => {
  const label = "SessionStart:startup hook 1";
  const hookPiece = [piece("Hook output", label)];
  const disable = (v: boolean) => ({ values: { disableAllHooks: v } });

  test("a local false overrides a user true", () => {
    const t = tip(
      input({ pieces: hookPiece, files: files({ user: disable(true), local: disable(false) }) }),
      "hooks-disable-all",
    );
    expect(t?.state).toBe("overridden");
    expect(t?.overriddenBy).toBe("local");
  });

  test("a local true with a user false is set", () => {
    const t = tip(
      input({ pieces: hookPiece, files: files({ user: disable(false), local: disable(true) }) }),
      "hooks-disable-all",
    );
    expect(t?.state).toBe("set");
  });
});

describe("plugin tip target resolution", () => {
  const pieces = [piece("Listings", "plugin · tool", "- tool:gamma: g")];
  const withFiles = (over: Partial<Record<Scope, Partial<SettingsFile>>>) =>
    buildTips(input({ pieces, files: files(over) }));

  test("targets the enabled id when another id of the same name is off", () => {
    const built = withFiles({
      local: { values: { "enabledPlugins.tool@old": false } },
      user: { values: { "enabledPlugins.tool@current": true } },
    });
    const b = built.find((x) => x.view.id.startsWith("plugin-off-"));
    expect(b?.view.id).toBe("plugin-off-tool@current");
    expect(b?.change).toEqual({
      op: "set",
      keyPath: ["enabledPlugins", "tool@current"],
      value: false,
    });
  });

  test("an id already off everywhere is state set with no Apply", () => {
    const b = withFiles({
      user: { values: { "enabledPlugins.tool@old": false } },
    }).find((x) => x.view.id.startsWith("plugin-off-"));
    expect(b?.view.state).toBe("set");
    expect(b?.view.apply).toBe(false);
  });

  test("an id switched off in a higher file does not count as enabled", () => {
    const b = withFiles({
      local: { values: { "enabledPlugins.tool@a": false } },
      user: { values: { "enabledPlugins.tool@a": true, "enabledPlugins.tool@b": true } },
    }).find((x) => x.view.id.startsWith("plugin-off-"));
    expect(b?.view.id).toBe("plugin-off-tool@b");
  });

  test("two enabled ids make the tip info-only", () => {
    const b = withFiles({
      user: { values: { "enabledPlugins.tool@a": true, "enabledPlugins.tool@b": true } },
    }).find((x) => x.view.id.startsWith("plugin-off-"));
    expect(b?.change).toEqual({ op: "info" });
    expect(b?.view.scopes).toEqual([]);
    expect(b?.view.apply).toBe(false);
  });
});

describe("malformed leaves", () => {
  const pieces = [piece("Listings", "your skills", "- alpha: a")];

  test("a scope whose skillOverrides leaf is malformed gets no Apply and is not set", () => {
    const t = tip(
      input({
        pieces,
        files: files({ user: { blockedLeaves: ["skillOverrides.alpha"] } }),
      }),
      "skill-off-alpha",
    );
    expect(t?.state).toBe("not-set");
    expect(t?.scopes).toEqual(["local"]);
  });

  test("a malformed leaf in every writable scope leaves no scope", () => {
    const blockedLeaves = ["skillOverrides.alpha"];
    const t = tip(
      input({ pieces, files: files({ user: { blockedLeaves }, local: { blockedLeaves } }) }),
      "skill-off-alpha",
    );
    expect(t?.scopes).toEqual([]);
    expect(t?.apply).toBe(false);
  });
});

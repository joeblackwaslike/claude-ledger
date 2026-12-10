import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HookRecord,
  matchHooks,
  pluginHookIndex,
  pluginOfHook,
  readHookRecords,
} from "../src/startup/hooks";
import type { OutputPiece } from "../src/startup/output";

const file = `${import.meta.dir}/fixtures/startup/hooks.jsonl`;

function hookPiece(label: string, text: string): OutputPiece {
  return { group: "Hook output", label, hash: "h", text, stale: false };
}

const record = (content: string, command = "cmd"): HookRecord => ({
  event: "SessionStart",
  hookName: "SessionStart:startup",
  command,
  content,
  kind: "success",
});

describe("readHookRecords", () => {
  test("reads SessionStart hook records in order", async () => {
    const records = await readHookRecords(file, false);
    expect(records.map((r) => r.content)).toEqual([
      "ALPHA synthetic text.",
      "BETA synthetic text.",
      "SAME synthetic text.",
      "SAME synthetic text.",
    ]);
    expect(records[0]?.command).toContain("alpha/1.0");
    expect(records[0]?.hookName).toBe("SessionStart:startup");
  });

  test("ignores other events and non-hook attachments", async () => {
    const records = await readHookRecords(file, false);
    const all = JSON.stringify(records);
    expect(all).not.toContain("PROMPT");
    expect(all).not.toContain("ERR synthetic");
    expect(all).not.toContain("LISTING");
    expect(all).not.toContain("SUB synthetic");
  });

  test("tags each record with its attachment kind", async () => {
    const records = await readHookRecords(file, false);
    expect(records.map((r) => r.kind)).toEqual([
      "success",
      "additional_context",
      "success",
      "success",
    ]);
  });

  test("records with no command get an empty command", async () => {
    const records = await readHookRecords(file, false);
    expect(records[1]?.command).toBe("");
  });

  test("emits one record per string of an array content and skips other elements", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hook-array-"));
    try {
      const attachment = (a: object) =>
        JSON.stringify({ type: "attachment", attachment: { hookEvent: "SessionStart", ...a } });
      const path = join(dir, "s.jsonl");
      writeFileSync(
        path,
        [
          attachment({
            type: "hook_additional_context",
            hookName: "SessionStart",
            content: ["one", 7, "two"],
          }),
          attachment({
            type: "hook_additional_context",
            hookName: "SessionStart",
            content: "solo",
          }),
        ].join("\n"),
      );
      const records = await readHookRecords(path, false);
      expect(records).toEqual([
        {
          event: "SessionStart",
          hookName: "SessionStart",
          command: "",
          content: "one",
          kind: "additional_context",
        },
        {
          event: "SessionStart",
          hookName: "SessionStart",
          command: "",
          content: "two",
          kind: "additional_context",
        },
        {
          event: "SessionStart",
          hookName: "SessionStart",
          command: "",
          content: "solo",
          kind: "additional_context",
        },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("uses SubagentStart for subagents", async () => {
    const records = await readHookRecords(file, true);
    expect(records).toEqual([
      {
        event: "SubagentStart",
        hookName: "SubagentStart:Explore",
        command: "echo sub",
        content: "SUB synthetic text.",
        kind: "success",
      },
    ]);
  });
});

describe("matchHooks", () => {
  test("matches hook pieces by content, bare or wrapped", () => {
    const pieces = [
      hookPiece("SessionStart:startup hook 1", "SessionStart:startup hook success: ALPHA\n"),
      hookPiece(
        "SessionStart:startup hook 2",
        "SessionStart:startup hook additional context: BETA",
      ),
      hookPiece("SessionStart:startup hook 3", "GAMMA"),
      { ...hookPiece("Other", "ALPHA"), group: "Other context" as const },
    ];
    const records = [record("ALPHA", "a"), record("BETA", "b"), record("GAMMA", "g")];
    const m = matchHooks(pieces, records);
    expect(m.get("SessionStart:startup hook 1")?.command).toBe("a");
    expect(m.get("SessionStart:startup hook 2")?.command).toBe("b");
    expect(m.get("SessionStart:startup hook 3")?.command).toBe("g");
    expect(m.has("Other")).toBe(false);
  });

  test("pairs equal contents in order", () => {
    const pieces = [
      hookPiece("SessionStart:startup hook 1", "SAME"),
      hookPiece("SessionStart:startup hook 2", "SAME"),
    ];
    const m = matchHooks(pieces, [record("SAME", "one"), record("SAME", "two")]);
    expect(m.get("SessionStart:startup hook 1")?.command).toBe("one");
    expect(m.get("SessionStart:startup hook 2")?.command).toBe("two");
  });

  test("leaves a piece unmatched when no record has its text", () => {
    const m = matchHooks([hookPiece("SessionStart hook 1", "NOPE")], [record("ALPHA")]);
    expect(m.size).toBe(0);
  });
});

describe("matchHooks prefix anchoring", () => {
  test("does not match a wrapper phrase in the middle of the text", () => {
    const piece = hookPiece(
      "SessionStart:startup hook 1",
      "intro SessionStart:startup hook success: ALPHA",
    );
    expect(matchHooks([piece], [record("ALPHA")]).size).toBe(0);
  });

  test("uses the record's own hookName", () => {
    const piece = hookPiece(
      "SessionStart:startup hook 1",
      "SessionStart:resume hook success: ALPHA",
    );
    expect(matchHooks([piece], [record("ALPHA")]).size).toBe(0);
  });
});

describe("plugin hook index", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ql-hooks-"));
    mkdirSync(`${home}/.claude/plugins`, { recursive: true });
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function plugin(dir: string, hooks: unknown): string {
    const path = `${home}/${dir}`;
    mkdirSync(`${path}/hooks`, { recursive: true });
    writeFileSync(
      `${path}/hooks/hooks.json`,
      typeof hooks === "string" ? hooks : JSON.stringify(hooks),
    );
    return path;
  }
  const cmd = `\${CLAUDE_PLUGIN_ROOT}/hooks/x.sh`;
  const declared = {
    hooks: { SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: cmd }] }] },
  };
  const rec = (event: string, command: string): HookRecord => ({
    event,
    hookName: event,
    command,
    content: "",
    kind: "success",
  });

  test("finds the plugin for an unexpanded plugin-root command", async () => {
    const a = plugin("a", declared);
    const b = plugin("b", {
      description: "d",
      hooks: { Stop: [{ hooks: [{ type: "command", command: "echo b" }] }] },
    });
    writeFileSync(
      `${home}/.claude/plugins/installed_plugins.json`,
      JSON.stringify({
        version: 2,
        plugins: { "alpha@mkt": [{ installPath: a }], "beta@mkt": { installPath: b } },
      }),
    );
    const index = await pluginHookIndex(`${home}/.claude`);
    expect(pluginOfHook(index, rec("SessionStart", cmd))).toBe("alpha@mkt");
    expect(pluginOfHook(index, rec("Stop", "echo b"))).toBe("beta@mkt");
  });

  test("returns null when two plugins declare the same command for the same event", async () => {
    const a = plugin("a", declared);
    const b = plugin("b", declared);
    const c = plugin("c", {
      hooks: { Stop: [{ hooks: [{ type: "command", command: "echo c" }] }] },
    });
    writeFileSync(
      `${home}/.claude/plugins/installed_plugins.json`,
      JSON.stringify({
        plugins: {
          "alpha@mkt": [{ installPath: a }],
          "beta@mkt": [{ installPath: b }],
          "gamma@mkt": [{ installPath: c }],
        },
      }),
    );
    const index = await pluginHookIndex(`${home}/.claude`);
    expect(pluginOfHook(index, rec("SessionStart", cmd))).toBeNull();
    expect(pluginOfHook(index, rec("Stop", "echo c"))).toBe("gamma@mkt");
  });

  test("reads installed plugins from the config dir it is given, not from home", async () => {
    const a = plugin("a", declared);
    const custom = `${home}/elsewhere`;
    mkdirSync(`${custom}/plugins`, { recursive: true });
    writeFileSync(
      `${custom}/plugins/installed_plugins.json`,
      JSON.stringify({ plugins: { "alpha@mkt": [{ installPath: a }] } }),
    );
    const index = await pluginHookIndex(custom);
    expect(pluginOfHook(index, rec("SessionStart", cmd))).toBe("alpha@mkt");
  });

  test("returns null for an unknown command or the same command under another event", async () => {
    const a = plugin("a", declared);
    writeFileSync(
      `${home}/.claude/plugins/installed_plugins.json`,
      JSON.stringify({ plugins: { "alpha@mkt": [{ installPath: a }] } }),
    );
    const index = await pluginHookIndex(`${home}/.claude`);
    expect(pluginOfHook(index, rec("SessionStart", "other"))).toBeNull();
    expect(pluginOfHook(index, rec("SubagentStart", cmd))).toBeNull();
  });

  test("skips a missing manifest and treats unreadable installed_plugins.json as no plugins", async () => {
    const b = plugin("b", declared);
    writeFileSync(
      `${home}/.claude/plugins/installed_plugins.json`,
      JSON.stringify({
        plugins: { "beta@mkt": [{ installPath: b }, { installPath: `${home}/missing` }] },
      }),
    );
    const index = await pluginHookIndex(`${home}/.claude`);
    expect(pluginOfHook(index, rec("SessionStart", cmd))).toBe("beta@mkt");
    writeFileSync(`${home}/.claude/plugins/installed_plugins.json`, "garbage");
    expect((await pluginHookIndex(`${home}/.claude`)).size).toBe(0);
  });

  test("resolves nothing when a manifest exists but is invalid JSON", async () => {
    const a = plugin("a", "{nope");
    const b = plugin("b", declared);
    writeFileSync(
      `${home}/.claude/plugins/installed_plugins.json`,
      JSON.stringify({
        plugins: { "alpha@mkt": [{ installPath: a }], "beta@mkt": [{ installPath: b }] },
      }),
    );
    const index = await pluginHookIndex(`${home}/.claude`);
    expect(pluginOfHook(index, rec("SessionStart", cmd))).toBeNull();
  });

  test("resolves nothing when installed_plugins.json is invalid JSON", async () => {
    const b = plugin("b", declared);
    writeFileSync(`${home}/.claude/plugins/installed_plugins.json`, "garbage");
    expect(b).toBeTruthy();
    const index = await pluginHookIndex(`${home}/.claude`);
    expect(pluginOfHook(index, rec("SessionStart", cmd))).toBeNull();
  });

  test("resolves nothing when a manifest is oversized or not a regular file", async () => {
    const a = plugin("a", `${" ".repeat(1_048_577)}{}`);
    const b = plugin("b", declared);
    writeFileSync(
      `${home}/.claude/plugins/installed_plugins.json`,
      JSON.stringify({
        plugins: { "alpha@mkt": [{ installPath: a }], "beta@mkt": [{ installPath: b }] },
      }),
    );
    expect(
      pluginOfHook(await pluginHookIndex(`${home}/.claude`), rec("SessionStart", cmd)),
    ).toBeNull();

    rmSync(`${a}/hooks/hooks.json`);
    mkdirSync(`${a}/hooks/hooks.json`);
    expect(
      pluginOfHook(await pluginHookIndex(`${home}/.claude`), rec("SessionStart", cmd)),
    ).toBeNull();
  });
});

describe("readHookRecords attachment types", () => {
  test("ignores an attachment typed like an Object.prototype member", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ql-hooks-"));
    try {
      const f = join(dir, "t.jsonl");
      writeFileSync(
        f,
        `${JSON.stringify({ type: "attachment", attachment: { type: "constructor", hookEvent: "SessionStart", content: "x" } })}\n`,
      );
      expect(await readHookRecords(f, false)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

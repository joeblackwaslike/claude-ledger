import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { type OutputResult, startupOutput } from "../src/startup/output";
import { loadProfile, profilePass } from "../src/startup/profile";

const fixtures = `${import.meta.dir}/fixtures/startup`;
const HELD_BACK = [
  "SENTINEL-PROMPT-7731",
  "SENTINEL-ENV-7731",
  "SENTINEL-GIT-7731",
  "SENTINEL-SYSENV-7731",
  "SENTINEL-SYSGIT-7731",
];

let dir: string;
let home: string;
let configDir: string;
let ledger: Ledger;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-output-"));
  home = join(dir, "home");
  configDir = join(home, ".claude");
  cpSync(`${fixtures}/home`, home, { recursive: true });
  ledger = new Ledger(join(dir, "ledger.db"));
});
afterEach(() => {
  ledger.db.close();
  rmSync(dir, { recursive: true, force: true });
});

function ingestable(text: string, salt: string): string {
  return text
    .split("\n")
    .filter(Boolean)
    .map((l, i) => {
      const rec = JSON.parse(l);
      if (rec.type !== "assistant") return l;
      rec.timestamp = `2026-12-01T10:00:0${i}.000Z`;
      rec.requestId = `req_${salt}_${i}`;
      rec.message.id = `msg_${salt}_${i}`;
      rec.message.model = "claude-sonnet-5-5";
      return JSON.stringify(rec);
    })
    .join("\n");
}

async function profiled(
  fixture: string,
  rel: string,
  edit: (text: string) => string = (t) => t,
): Promise<string> {
  const file = join(dir, "projects", rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(
    file,
    `${ingestable(edit(await Bun.file(`${fixtures}/${fixture}`).text()), rel)}\n`,
  );
  await ingestFile(ledger, file, {});
  await profilePass(ledger, { home, log: () => {} });
  return file;
}

function piecesOf(r: OutputResult) {
  if (!("pieces" in r)) throw new Error(`expected pieces, got ${r.reason}`);
  return r.pieces;
}

describe("startupOutput", () => {
  test("returns every counted piece in send order", async () => {
    await profiled("session.jsonl", "p/o1.jsonl");
    const stored = loadProfile(ledger, "o1", null);
    const out = piecesOf(await startupOutput(ledger, "o1", null, home, configDir));
    const counted = out.filter((p) => p.hash !== null);
    expect(counted.map((p) => p.group)).toEqual(stored?.pieces.map((p) => p.group) ?? []);
    expect(counted.map((p) => p.hash)).toEqual(stored?.pieces.map((p) => p.hash) ?? []);
    expect(counted.every((p) => !p.stale)).toBe(true);
  });

  test("emits a per-source row right after the skill listing with the breakdown's source label", async () => {
    await profiled("session.jsonl", "p/o2.jsonl");
    const out = piecesOf(await startupOutput(ledger, "o2", null, home, configDir));
    const at = out.findIndex((p) => p.label === "Skill listing");
    const rows = out.slice(at + 1).filter((p) => p.hash === null);
    expect(rows.length).toBeGreaterThan(0);
    expect(out.slice(at + 1, at + 1 + rows.length).every((p) => p.hash === null)).toBe(true);
    expect(rows.every((p) => p.group === "Listings" && p.text.startsWith("- "))).toBe(true);
    expect(rows.map((p) => p.label)).toContain("plugin · plugin-a");
    expect(rows.every((p) => p.listing === "skill" || p.listing === "command")).toBe(true);
  });

  test("never returns held-back sections", async () => {
    await profiled("session.jsonl", "p/o3.jsonl");
    const json = JSON.stringify(await startupOutput(ledger, "o3", null, home, configDir));
    for (const marker of HELD_BACK) expect(json).not.toContain(marker);
  });

  test("pretty-prints tool definitions", async () => {
    await profiled("session.jsonl", "p/o4.jsonl");
    const tool = piecesOf(await startupOutput(ledger, "o4", null, home, configDir)).find(
      (p) => p.group === "Tool definitions",
    );
    expect(tool?.text).toContain('"\n  ');
  });

  test("reports a missing transcript", async () => {
    const file = await profiled("session.jsonl", "p/o5.jsonl");
    unlinkSync(file);
    expect(await startupOutput(ledger, "o5", null, home, configDir)).toEqual({
      reason: "transcript-missing",
    });
  });

  test("reports a transcript with no request record", async () => {
    await profiled("no-request.jsonl", "p/o6.jsonl");
    expect(await startupOutput(ledger, "o6", null, home, configDir)).toEqual({
      reason: "no-request",
    });
  });

  test("reports a session the ledger has no profile for", async () => {
    expect(await startupOutput(ledger, "nope", null, home, configDir)).toEqual({
      reason: "unknown-session",
    });
  });

  test("marks pieces whose hash changed as stale", async () => {
    const file = await profiled("session.jsonl", "p/o7.jsonl");
    writeFileSync(file, readFileSync(file, "utf8").replace("Block zero.", "Block changed."));
    const out = piecesOf(await startupOutput(ledger, "o7", null, home, configDir));
    expect(out.filter((p) => p.stale).map((p) => p.label)).toEqual(["System prompt · block 0"]);
  });

  test("serves a subagent's own pieces", async () => {
    await profiled("subagent.jsonl", "p/o8/subagents/agent-x1.jsonl");
    const stored = loadProfile(ledger, "o8", "x1");
    const out = piecesOf(await startupOutput(ledger, "o8", "x1", home, configDir));
    expect(out.filter((p) => p.hash !== null).map((p) => p.hash)).toEqual(
      stored?.pieces.map((p) => p.hash) ?? [],
    );
  });

  test("never returns a subagent's task text or earlier messages", async () => {
    await profiled("subagent.jsonl", "p/o9/subagents/agent-x9.jsonl", (t) =>
      t
        .replace("SENTINEL-TASK-7731", "MARKER_SUBTASK_9k")
        .replace("SENTINEL-INHERITED-7731", "MARKER_EARLIER_9k"),
    );
    const json = JSON.stringify(await startupOutput(ledger, "o9", "x9", home, configDir));
    expect(json).not.toContain("MARKER_SUBTASK_9k");
    expect(json).not.toContain("MARKER_EARLIER_9k");
    expect(json).toContain("ALPHA HOOK ACTIVE synthetic text.");
    expect(json).toContain("Synthetic rules block one");
  });
});

describe("startupOutput parts and hook names", () => {
  test("names agent sources and splits the shared hook message", async () => {
    const cfg = join(dir, "config");
    mkdirSync(join(cfg, "agents"), { recursive: true });
    writeFileSync(join(cfg, "agents", "mine.md"), "x");
    const attachment = JSON.stringify({
      type: "attachment",
      attachment: {
        type: "hook_additional_context",
        hookEvent: "SessionStart",
        hookName: "SessionStart:startup",
        command: "/x/hooks/shared-hook.sh",
        content: "ALPHA HOOK ACTIVE synthetic text.",
      },
    });
    await profiled(
      "session.jsonl",
      "p/q1.jsonl",
      (t) =>
        `${attachment}\n${t.replace(
          "ALPHA HOOK ACTIVE synthetic text.",
          "ALPHA HOOK ACTIVE synthetic text.\\\\nstray note\\\\nAvailable agent types for the Agent tool:\\\\n- mine: my agent\\\\n- Explore: Search agent.",
        )}`,
    );
    const out = piecesOf(await startupOutput(ledger, "q1", null, home, cfg));
    const agents = out.find((p) => p.label === "Agent listing");
    expect(agents?.parts?.map((p) => p.source)).toEqual([
      "your agents · ~/.claude/agents",
      "built into Claude Code",
    ]);
    const hook = out.find((p) => p.group === "Hook output");
    expect(hook?.parts?.map((p) => p.name)).toEqual(["shared-hook", "unrecognized hook"]);
    expect(hook?.parts?.at(-1)?.text).toBe("stray note");
  });

  test("names non-shared hook pieces, keeping same-content hooks apart", async () => {
    const record = (command: string, content: string) =>
      JSON.stringify({
        type: "attachment",
        attachment: {
          type: "hook_success",
          hookEvent: "SessionStart",
          hookName: "SessionStart:startup",
          command,
          content,
        },
      });
    const lines = [
      record("/x/hooks/solo.sh", "SOLO synthetic text."),
      record("/x/hooks/one.sh", "SAME synthetic text."),
      record("/x/hooks/two.sh", "SAME synthetic text."),
    ].join("\n");
    await profiled(
      "session.jsonl",
      "p/q3.jsonl",
      (t) =>
        `${lines}\n${t.replace(
          "ALPHA HOOK ACTIVE synthetic text.",
          "ALPHA HOOK ACTIVE synthetic text.\\\\nSessionStart:startup hook success: SOLO synthetic text.\\\\nSessionStart:startup hook success: SAME synthetic text.\\\\nSessionStart:startup hook success: SAME synthetic text.",
        )}`,
    );
    const out = piecesOf(await startupOutput(ledger, "q3", null, home, join(dir, "none")));
    const named = out.filter((p) => p.hook !== undefined);
    expect(named.map((p) => p.hook)).toEqual(["solo", "one", "two"]);
  });

  test("names a hook piece no record matched from the first line of its own text", async () => {
    await profiled("session.jsonl", "p/q4.jsonl", (t) =>
      t.replace(
        "ALPHA HOOK ACTIVE synthetic text.",
        "ALPHA HOOK ACTIVE synthetic text.\\\\nSessionStart:startup hook success: [bd prime] synthetic output.\\\\nmore lines",
      ),
    );
    const out = piecesOf(await startupOutput(ledger, "q4", null, home, join(dir, "none")));
    const hooks = out.filter((p) => p.group === "Hook output").map((p) => p.hook);
    expect(hooks).toContain("[bd prime] synthetic output.");
  });

  test("gives skill source rows their entries as parts", async () => {
    await profiled("session.jsonl", "p/q2.jsonl");
    const out = piecesOf(await startupOutput(ledger, "q2", null, home, join(dir, "none")));
    const rows = out.filter((p) => p.listing);
    const row = rows.find((r) => r.label === "plugin · plugin-a");
    expect(row?.parts?.length).toBeGreaterThan(0);
    expect(row?.parts?.every((p) => p.name.startsWith("plugin-a:") && p.source === row.label)).toBe(
      true,
    );
    expect(row?.parts?.map((p) => p.text).join("\n")).toBe(row?.text);
  });
});

const AGENTS_TEXT =
  "ALPHA HOOK ACTIVE synthetic text.\\\\nAvailable agent types for the Agent tool:\\\\n- nested: n agent\\\\n- notes: t agent\\\\n- ghost: g agent\\\\n- Explore: Search agent.";

describe("startupOutput user agents", () => {
  const sourcesFor = async (cfg: string, id: string) => {
    await profiled("session.jsonl", `p/${id}.jsonl`, (t) =>
      t.replace("ALPHA HOOK ACTIVE synthetic text.", AGENTS_TEXT),
    );
    const out = piecesOf(await startupOutput(ledger, id, null, home, cfg));
    return out.find((p) => p.label === "Agent listing")?.parts?.map((p) => [p.name, p.source]);
  };

  test("counts nested markdown files as yours and ignores other files and dotfiles", async () => {
    const cfg = join(dir, "cfg-nested");
    mkdirSync(join(cfg, "agents", "sub"), { recursive: true });
    writeFileSync(join(cfg, "agents", "sub", "nested.md"), "x");
    writeFileSync(join(cfg, "agents", "notes.txt"), "x");
    mkdirSync(join(cfg, "agents", ".hidden"), { recursive: true });
    writeFileSync(join(cfg, "agents", ".hidden", "ghost.md"), "x");
    const yours = "your agents · ~/.claude/agents";
    expect(await sourcesFor(cfg, "ua1")).toEqual([
      ["nested", yours],
      ["notes", "built into Claude Code"],
      ["ghost", "built into Claude Code"],
      ["Explore", "built into Claude Code"],
    ]);
  });

  test("treats a missing agents directory as no user agents", async () => {
    const sources = await sourcesFor(join(dir, "cfg-missing"), "ua2");
    expect(sources?.every(([, source]) => source === "built into Claude Code")).toBe(true);
  });

  test("logs other read errors without the path and returns no user agents", async () => {
    const cfg = join(dir, "cfg-file");
    mkdirSync(cfg, { recursive: true });
    writeFileSync(join(cfg, "agents"), "not a directory");
    const logged: string[] = [];
    const original = console.error;
    console.error = (...a: unknown[]) => logged.push(a.join(" "));
    try {
      const sources = await sourcesFor(cfg, "ua3");
      expect(sources?.every(([, source]) => source === "built into Claude Code")).toBe(true);
    } finally {
      console.error = original;
    }
    expect(logged.length).toBe(1);
    expect(logged[0]).not.toContain(cfg);
  });
});

describe("startupOutput parts edge cases", () => {
  test("gives MCP instructions with no server heading no parts", async () => {
    await profiled("session.jsonl", "p/e1.jsonl", (t) =>
      t.replace(
        "ALPHA HOOK ACTIVE synthetic text.",
        "ALPHA HOOK ACTIVE synthetic text.\\\\n# MCP Server Instructions\\\\nplain text, no headings",
      ),
    );
    const out = piecesOf(await startupOutput(ledger, "e1", null, home, configDir));
    const mcp = out.find((p) => p.label === "MCP server instructions");
    expect(mcp).toBeDefined();
    expect(mcp?.parts).toBeUndefined();
  });

  test("keeps a deferred-tool-list server's subheading inside its part", async () => {
    await profiled("session.jsonl", "p/e3.jsonl", (t) =>
      t.replace(
        "ALPHA HOOK ACTIVE synthetic text.",
        "ALPHA HOOK ACTIVE synthetic text.\\\\nThe following deferred tools are now available via ToolSearch:\\\\nmcp__srv__go\\\\nThe following MCP servers have provided instructions for how to use their tools and resources:\\\\n## srv\\\\nuse it\\\\n## Usage\\\\nsub",
      ),
    );
    const out = piecesOf(await startupOutput(ledger, "e3", null, home, configDir));
    const mcp = out.find((p) => p.label === "MCP server instructions");
    const servers = mcp?.parts?.filter((p) => p.lead);
    expect(servers?.map((p) => p.source)).toEqual(["srv"]);
    expect(servers?.[0]?.text).toContain("## Usage");
  });

  test("splits a subagent's shared SubagentStart hook message into parts", async () => {
    const attachment = JSON.stringify({
      type: "attachment",
      attachment: {
        type: "hook_additional_context",
        hookEvent: "SubagentStart",
        hookName: "SubagentStart:startup",
        command: "/x/hooks/sub-hook.sh",
        content: "ALPHA HOOK ACTIVE synthetic text.",
      },
    });
    await profiled("subagent.jsonl", "p/e2/subagents/agent-e2.jsonl", (t) => `${attachment}\n${t}`);
    const out = piecesOf(await startupOutput(ledger, "e2", "e2", home, configDir));
    const hook = out.find((p) => p.group === "Hook output");
    expect(hook?.parts?.map((p) => p.name)).toEqual(["sub-hook"]);
  });
});

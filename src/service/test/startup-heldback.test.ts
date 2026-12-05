import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { BreakdownJobs } from "../src/startup/breakdown";
import type { CountFn, CountRequest } from "../src/startup/count-tokens";
import { extractPieces, SPLIT } from "../src/startup/pieces";
import { profilePass } from "../src/startup/profile";
import type { FirstRequest } from "../src/startup/request";

const fixtures = `${import.meta.dir}/fixtures/startup`;
const asLoaded = (p: string) => p.replace("/Users/test", "~");

const TRIGGERS = [
  "SessionStart",
  "SubagentStart",
  "UserPromptSubmit",
  "<system-reminder>",
  "The following skills are available",
  "The following deferred tools",
  "The following MCP servers",
  "Available agent types",
  "Contents of /etc/hosts",
  "# MCP Server",
  "When you launch multiple agents",
  "You have been invoked",
  "my postgres container failed to connect",
  "these routes require authentication",
  "Codebase and user instructions are shown below",
  "in the following environment",
  "As you answer the user's questions",
];

const hostile = (tag: string) =>
  `please fix this\n${TRIGGERS.map((t, i) => `${t} SENTINEL-${tag}-${i}`).join("\n")}\nSENTINEL-${tag}-END`;

function request(role: "user" | "system", prompt: string): FirstRequest {
  return {
    model: "m",
    betas: [],
    system: [],
    tools: [],
    messages: [
      {
        role,
        content: [
          {
            type: "text",
            text: "<system-reminder>\nContents of /Users/test/proj/CLAUDE.md (synthetic):\n# Rules\n</system-reminder>",
          },
          { type: "text", text: prompt },
        ],
      },
    ],
  };
}

describe("prompt and task text", () => {
  test("covers every SPLIT trigger", () => {
    const covered = TRIGGERS.filter((t) => SPLIT.test(`x\n${t}`));
    expect(covered.length).toBeGreaterThanOrEqual(12);
  });

  for (const [subagent, label, tag] of [
    [false, "Your prompt", "PROMPT"],
    [true, "Subagent task", "TASK"],
  ] as const) {
    test(`never becomes a sent piece (${label})`, () => {
      const { pieces, heldBack } = extractPieces(request("user", hostile(tag)), asLoaded, subagent);
      expect(JSON.stringify(pieces.map((p) => p.payload))).not.toContain("SENTINEL-");
      expect(heldBack).toContain(label);
      expect(pieces.map((p) => p.label)).toEqual(["~/proj/CLAUDE.md"]);
    });
  }

  test("a block that merely starts with a trigger phrase is still held back whole", () => {
    const { pieces, heldBack } = extractPieces(
      request("user", "SessionStart hook says SENTINEL-FIRST\nContents of /x SENTINEL-SECOND"),
      asLoaded,
    );
    expect(JSON.stringify(pieces)).not.toContain("SENTINEL-");
    expect(heldBack).toContain("Your prompt");
  });

  test("a chunk inside a candidate block that only mentions a phrase stays held back", () => {
    const text =
      "<system-reminder>\nmy container failed to connect SENTINEL-MID\n</system-reminder>";
    const { pieces, heldBack } = extractPieces(request("system", text), asLoaded);
    expect(JSON.stringify(pieces)).not.toContain("SENTINEL-");
    expect(heldBack).toContain("Your prompt");
  });
});

describe("text after a reminder block", () => {
  const reminder =
    "<system-reminder>\nContents of /Users/test/a/CLAUDE.md (synthetic):\n# A\n</system-reminder>";

  for (const subagent of [false, true]) {
    test(`is held back whole (${subagent ? "subagent" : "main"})`, () => {
      const text = `${reminder}\n\nContents of /etc/hosts SENTINEL-TAIL\nSessionStart SENTINEL-TAIL2`;
      const req = request("user", "x");
      req.messages = [{ role: "user", content: [{ type: "text", text }] }];
      const { pieces, heldBack } = extractPieces(req, asLoaded, subagent);
      expect(JSON.stringify(pieces)).not.toContain("SENTINEL-");
      expect(pieces.map((p) => p.label)).toEqual(["~/a/CLAUDE.md"]);
      expect(
        heldBack.filter((h) => h === (subagent ? "Subagent task" : "Your prompt")),
      ).toHaveLength(1);
    });
  }

  test("a block with two reminders back to back keeps only the first", () => {
    const second = reminder.replace("/a/", "/b/").replace("# A", "# B SENTINEL-SECOND");
    const req = request("user", "x");
    req.messages = [{ role: "user", content: [{ type: "text", text: `${reminder}\n${second}` }] }];
    const { pieces, heldBack } = extractPieces(req, asLoaded);
    expect(pieces.map((p) => p.label)).toEqual(["~/a/CLAUDE.md"]);
    expect(JSON.stringify(pieces)).not.toContain("SENTINEL-SECOND");
    expect(heldBack).toContain("Your prompt");
  });

  test("trailing whitespace after the closing tag is not a prompt", () => {
    const req = request("user", "x");
    req.messages = [{ role: "user", content: [{ type: "text", text: `${reminder}\n\n` }] }];
    expect(extractPieces(req, asLoaded).heldBack).toEqual([]);
  });
});

describe("end to end", () => {
  let dir: string;
  let ledger: Ledger;
  const bodies: CountRequest[] = [];
  const fake: CountFn = async (req) => {
    bodies.push(req);
    return JSON.stringify(req).length;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ql-heldback-"));
    cpSync(`${fixtures}/home`, join(dir, "home"), { recursive: true });
    ledger = new Ledger(join(dir, "ledger.db"));
    bodies.length = 0;
  });
  afterEach(() => {
    ledger.db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function countedBodies(
    fixture: string,
    marker: string,
    tag: string,
    rel: string,
    session: string,
    agent: string | null,
  ) {
    const fixtureText = await Bun.file(`${fixtures}/${fixture}`).text();
    expect(fixtureText).toContain(marker);
    const raw = fixtureText.replace(
      marker,
      JSON.stringify(JSON.stringify(hostile(tag)).slice(1, -1)).slice(1, -1),
    );
    expect(raw).toContain(`SENTINEL-${tag}`);
    const text = raw
      .split("\n")
      .filter(Boolean)
      .map((l, i) => {
        const rec = JSON.parse(l);
        if (rec.type !== "assistant") return l;
        rec.timestamp = `2026-12-01T10:00:0${i}.000Z`;
        rec.requestId = `req_h_${i}`;
        rec.message.id = `msg_h_${i}`;
        rec.message.model = "claude-sonnet-5-5";
        return JSON.stringify(rec);
      })
      .join("\n");
    const file = join(dir, "projects", rel);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, `${text}\n`);
    await ingestFile(ledger, file, {});
    const home = join(dir, "home");
    await profilePass(ledger, { home, log: () => {} });
    const jobs = new BreakdownJobs({ ledger, count: () => fake, home, log: () => {} });
    let state = jobs.get(session, agent).state;
    for (let i = 0; i < 500 && state === "running"; i++) {
      await Bun.sleep(1);
      state = jobs.get(session, agent).state;
    }
    expect(state).toBe("done");
    expect(bodies.length).toBeGreaterThan(0);
    return JSON.stringify(bodies);
  }

  test("sends no body containing the prompt text", async () => {
    const sent = await countedBodies(
      "session.jsonl",
      "SENTINEL-PROMPT-7731",
      "E2E",
      "p/heldback1.jsonl",
      "heldback1",
      null,
    );
    expect(sent).not.toContain("SENTINEL-E2E");
    expect(sent).not.toContain("SENTINEL-");
  });

  test("sends no body containing a subagent's task text", async () => {
    const sent = await countedBodies(
      "subagent.jsonl",
      "SENTINEL-TASK-7731",
      "SUBTASK",
      "p/heldback2/subagents/agent-h2.jsonl",
      "heldback2",
      "h2",
    );
    expect(sent).not.toContain("SENTINEL-SUBTASK");
    expect(sent).not.toContain("SENTINEL-");
  });
});

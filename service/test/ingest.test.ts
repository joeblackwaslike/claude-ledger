import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backfill, ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { projectOf } from "../src/project";

const line = (n: number, out: number, extra: object = {}) =>
  JSON.stringify({
    type: "assistant",
    timestamp: `2026-11-08T08:45:0${n}.000Z`,
    cwd: "/x/agent-harness/.worktrees/quota-ledger",
    gitBranch: "feat",
    requestId: `req_${n}`,
    message: {
      id: `msg_${n}`,
      model: "claude-sonnet-5-5",
      usage: { input_tokens: 1, output_tokens: out, cache_read_input_tokens: 2 },
      content: [{ type: "tool_use", id: `tu_${n}`, name: "Edit", input: {} }],
      ...extra,
    },
  });

let dir: string;
let ledger: Ledger;
let calls: number;
const opts = {
  prLookup: () => {
    calls++;
    return 42;
  },
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-ingest-"));
  ledger = new Ledger(join(dir, "l.db"));
  calls = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const rows = (where = "1=1") =>
  ledger.db.query(`SELECT * FROM usage WHERE ${where} ORDER BY ts`).all() as Array<
    Record<string, unknown>
  >;

describe("ingestFile", () => {
  test("sums distinct replies, fills project/pr/turn/kind, and resumes with zero new rows", () => {
    const f = join(dir, "sess-1.jsonl");
    writeFileSync(f, `${[line(1, 10), line(2, 20), line(2, 20), line(3, 30)].join("\n")}\n`);
    expect(ingestFile(ledger, f, opts).rows).toBe(3);
    const r = rows();
    expect(r.reduce((s, x) => s + (x.output as number), 0)).toBe(60);
    expect(r.map((x) => x.kind)).toEqual(["startup", "turn", "turn"]);
    expect(r.map((x) => x.turn_index)).toEqual([0, 1, 2]);
    expect(r[0]).toMatchObject({ project: "agent-harness", pr: 42, work_kind: "coding" });
    expect(calls).toBe(1);
    expect(ingestFile(ledger, f, opts).rows).toBe(0);
    expect(rows().length).toBe(3);
  });

  test("partial last line is deferred until completed", () => {
    const f = join(dir, "sess-2.jsonl");
    const last = line(2, 20);
    writeFileSync(f, `${line(1, 10)}\n${last.slice(0, 40)}`);
    expect(ingestFile(ledger, f, opts).rows).toBe(1);
    appendFileSync(f, `${last.slice(40)}\n`);
    expect(ingestFile(ledger, f, opts).rows).toBe(1);
    expect(rows().length).toBe(2);
  });

  test("truncated file restarts from zero", () => {
    const f = join(dir, "sess-3.jsonl");
    writeFileSync(f, `${line(1, 10)}\n${line(2, 20)}\n`);
    ingestFile(ledger, f, opts);
    writeFileSync(f, `${line(4, 40)}\n`);
    expect(ingestFile(ledger, f, opts).rows).toBe(1);
  });

  test("unknown lines and unknown tools are counted", () => {
    const f = join(dir, "sess-4.jsonl");
    const bad = line(1, 10, {
      content: [{ type: "tool_use", name: 5 }],
    });
    writeFileSync(f, `${bad}\n{"type":"weird"}\n`);
    const res = ingestFile(ledger, f, opts);
    expect(res.unknown).toBe(2);
    const shapes = ledger.db.query("SELECT shape FROM unknown_shapes").all();
    expect(shapes.length).toBe(2);
  });

  test("subagent file gets meta, parent session, and its own startup", () => {
    const sub = join(dir, "proj", "sid-1", "subagents");
    mkdirSync(sub, { recursive: true });
    const f = join(sub, "agent-a1.jsonl");
    writeFileSync(f, `${line(1, 10)}\n${line(2, 20)}\n`);
    writeFileSync(
      join(sub, "agent-a1.meta.json"),
      JSON.stringify({ agentType: "skill-reviewer", spawnDepth: 1 }),
    );
    ingestFile(ledger, f, opts);
    const r = rows();
    expect(r.map((x) => x.kind)).toEqual(["startup", "turn"]);
    expect(r[0]).toMatchObject({
      agent_type: "skill-reviewer",
      spawn_depth: 1,
      parent_session_id: "sid-1",
      agent_id: "a1",
      session_id: "sid-1",
    });
  });

  test("missing meta leaves agentType null", () => {
    const sub = join(dir, "proj", "sid-2", "subagents");
    mkdirSync(sub, { recursive: true });
    const f = join(sub, "agent-a2.jsonl");
    writeFileSync(f, `${line(1, 10)}\n`);
    ingestFile(ledger, f, opts);
    expect(rows()[0]).toMatchObject({ agent_type: null, parent_session_id: "sid-2" });
  });
});

describe("backfill", () => {
  test("ingests every jsonl under root", async () => {
    mkdirSync(join(dir, "root", "p"), { recursive: true });
    writeFileSync(join(dir, "root", "p", "a.jsonl"), `${line(1, 10)}\n`);
    writeFileSync(join(dir, "root", "p", "b.jsonl"), `${line(2, 20)}\n`);
    await backfill(ledger, join(dir, "root"), opts);
    expect(rows().length).toBe(2);
  });
});

describe("projectOf", () => {
  test("maps worktree paths to parent repo", () => {
    expect(projectOf("/x/agent-harness/.worktrees/quota-ledger")).toBe("agent-harness");
    expect(projectOf("/x/other")).toBe("other");
  });
});

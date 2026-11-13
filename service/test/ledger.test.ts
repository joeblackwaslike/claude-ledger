import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import type { UsageRow } from "../src/types";

const base: UsageRow = {
  source: "transcript",
  dedupeKey: "m1|r1",
  ts: "2026-11-11T00:00:00Z",
  input: 1,
  output: 5,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  cacheRead: 0,
  model: "claude-sonnet-5-5",
  exact: 1,
  costUsd: null,
  kind: "turn",
  sessionId: "s1",
  agentId: null,
  parentSessionId: null,
  agentType: null,
  spawnDepth: null,
  project: null,
  branch: null,
  pr: null,
  workKind: null,
  turnIndex: 0,
};

const outputs = (l: Ledger) => l.db.query("select output from usage").all() as { output: number }[];

describe("Ledger", () => {
  test("upsertUsage keeps the row with the highest output on key collision", () => {
    for (const order of [
      [5, 9],
      [9, 5],
    ]) {
      const l = new Ledger(":memory:");
      for (const output of order) l.upsertUsage({ ...base, output });
      expect(outputs(l)).toEqual([{ output: 9 }]);
    }
  });

  test("NULL output is lowest: NULL then 5 yields 5, 5 then NULL keeps 5", () => {
    for (const order of [
      [null, 5],
      [5, null],
    ]) {
      const l = new Ledger(":memory:");
      for (const output of order) l.upsertUsage({ ...base, output });
      expect(outputs(l)).toEqual([{ output: 5 }]);
    }
  });

  test("equal output keeps the first row", () => {
    const l = new Ledger(":memory:");
    l.upsertUsage({ ...base, output: 5, model: "first" });
    l.upsertUsage({ ...base, output: 5, model: "second" });
    expect(l.db.query("select model from usage").all()).toEqual([{ model: "first" }]);
  });

  test("file-backed ledger uses WAL", () => {
    const l = new Ledger(join(mkdtempSync(join(tmpdir(), "ql-")), "l.db"));
    expect(l.db.query("pragma journal_mode").get()).toEqual({ journal_mode: "wal" });
  });

  test("meter rows round-trip", () => {
    const l = new Ledger(":memory:");
    l.insertMeter([
      { ts: "t", source: "poll", window: "7d", utilization: 0.4, resetsAt: 100, status: "ok" },
      { ts: "t", source: "poll", window: "5h", utilization: null, resetsAt: null, status: null },
    ]);
    const rows = l.db.query("select * from meter_samples order by window").all();
    expect(rows).toEqual([
      { ts: "t", source: "poll", window: "5h", utilization: null, resets_at: null, status: null },
      { ts: "t", source: "poll", window: "7d", utilization: 0.4, resets_at: 100, status: "ok" },
    ]);
  });

  test("offset round-trip", () => {
    const l = new Ledger(":memory:");
    expect(l.getOffset("f")).toBeNull();
    l.setOffset("f", 10, 99);
    l.setOffset("f", 20, 100);
    expect(l.getOffset("f")).toEqual({ offset: 20, mtime: 100 });
  });

  test("tool uses dedupe and unknown shapes count", () => {
    const l = new Ledger(":memory:");
    const t = {
      sessionId: "s",
      toolUseId: "u",
      tool: "Bash",
      bashClass: "git",
      ts: "t",
      usageDedupeKey: "k",
      inputHash: null,
    };
    l.insertToolUse(t);
    l.insertToolUse(t);
    l.countUnknown("x");
    l.countUnknown("x");
    expect(l.db.query("select count(*) c from tool_uses").get()).toEqual({ c: 1 });
    expect(l.db.query("select count from unknown_shapes where shape='x'").get()).toEqual({
      count: 2,
    });
  });
});

test("pragmas: busy_timeout and synchronous=NORMAL under WAL", () => {
  const l = new Ledger(join(mkdtempSync(join(tmpdir(), "ql-pragma-")), "l.db"));
  expect(l.db.query("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
  expect(l.db.query("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
  expect(l.db.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
});

describe("input_hash", () => {
  const tool = {
    sessionId: "s",
    toolUseId: "u",
    tool: "Read",
    bashClass: null,
    ts: "t",
    usageDedupeKey: "k",
    inputHash: null as string | null,
  };

  test("ledger migration adds input_hash to an existing database", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ql-mig-")), "l.db");
    const old = new Database(path);
    old.exec(
      "CREATE TABLE tool_uses (session_id TEXT NOT NULL, tool_use_id TEXT NOT NULL, tool TEXT NOT NULL, bash_class TEXT, ts TEXT NOT NULL, usage_dedupe_key TEXT NOT NULL, PRIMARY KEY (session_id, tool_use_id))",
    );
    old.exec("INSERT INTO tool_uses VALUES ('s','u','Read',NULL,'t','k')");
    old.close();
    for (const _ of [1, 2]) {
      const l = new Ledger(path);
      expect(l.db.query("SELECT tool, input_hash FROM tool_uses").all()).toEqual([
        { tool: "Read", input_hash: null },
      ]);
      l.db.close();
    }
  });

  test("re-inserting a tool use fills a null input_hash", () => {
    const l = new Ledger(":memory:");
    l.insertToolUse(tool);
    l.insertToolUse({ ...tool, inputHash: "abcdef0123456789" });
    expect(l.db.query("SELECT input_hash FROM tool_uses").all()).toEqual([
      { input_hash: "abcdef0123456789" },
    ]);
  });
});

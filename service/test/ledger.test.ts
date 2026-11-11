import { describe, expect, test } from "bun:test";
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

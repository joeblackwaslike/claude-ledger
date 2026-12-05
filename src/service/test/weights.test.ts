import { describe, expect, test } from "bun:test";
import { Ledger } from "../src/ledger";
import type { UsageRow } from "../src/types";
import {
  type CountedRow,
  countedRows,
  norm19,
  rowWeight,
  WEIGHTINGS,
  weightedTokens,
} from "../src/weights";

const base: UsageRow = {
  source: "transcript",
  dedupeKey: "k0",
  ts: "2026-11-11T10:00:00.123Z",
  input: 1000,
  output: 500,
  cacheWrite5m: 2000,
  cacheWrite1h: 3000,
  cacheRead: 10000,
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

const FROM = "2026-11-11T00:00:00Z";
const TO = "2026-11-12T00:00:00Z";

function ledgerWith(...rows: Partial<UsageRow>[]): Ledger {
  const l = new Ledger(":memory:");
  rows.forEach((r, i) => {
    l.upsertUsage({ ...base, dedupeKey: `k${i}`, ...r });
  });
  return l;
}

describe("weights", () => {
  test("cost weight matches the calib.py formula for sonnet-5-5", () => {
    const r = one(ledgerWith({}), FROM, TO);
    expect(rowWeight(r)).toBe((1000 * 2 + 2000 * 2.5 + 3000 * 4 + 10000 * 0.2 + 500 * 10) / 2);
    expect(rowWeight(r)).toBe(13000);
  });

  test("all five weightings on one row", () => {
    const r = one(ledgerWith({}), FROM, TO);
    expect(WEIGHTINGS).toEqual(["fresh", "all_raw", "fresh+cr/10", "cost", "cost_no_cr"]);
    expect(rowWeight(r, "fresh")).toBe(6500);
    expect(rowWeight(r, "all_raw")).toBe(16500);
    expect(rowWeight(r, "fresh+cr/10")).toBe(7500);
    expect(rowWeight(r, "cost")).toBe(13000);
    expect(rowWeight(r, "cost_no_cr")).toBe(12000);
  });

  test("claude-mem and mistake-mining rows are never counted", () => {
    const l = ledgerWith({ source: "claude-mem" }, { source: "mistake-mining" }, {});
    expect(countedRows(l, FROM, TO)).toHaveLength(1);
  });

  test("spawn row is dropped when its session has transcript rows", () => {
    const l = ledgerWith({ sessionId: "s1" }, { source: "spawn:codex", sessionId: "s1" });
    expect(countedRows(l, FROM, TO).map((r) => r.source)).toEqual(["transcript"]);
  });

  test("spawn row is kept when its session has none", () => {
    const l = ledgerWith({ sessionId: "s1" }, { source: "spawn:codex", sessionId: "s2" });
    expect(
      countedRows(l, FROM, TO)
        .map((r) => r.source)
        .sort(),
    ).toEqual(["spawn:codex", "transcript"]);
  });

  test("mixed precision bounds: seconds-precision from and millisecond rows compare correctly", () => {
    const l = ledgerWith({ ts: "2026-11-11T00:00:00.500Z" });
    expect(countedRows(l, "2026-11-11T00:00:00Z", TO)).toHaveLength(1);
    expect(countedRows(l, "2026-11-11T00:00:00.900Z", TO)).toHaveLength(1);
    expect(norm19("2026-11-11T00:00:00.900Z")).toBe("2026-11-11T00:00:00");
  });

  test("half-open range excludes the upper bound", () => {
    const l = ledgerWith({ ts: "2026-11-12T00:00:00.000Z" }, { ts: "2026-11-11T23:59:59.999Z" });
    expect(countedRows(l, FROM, TO)).toHaveLength(1);
  });

  test("second boundaries behave the same for seconds and millisecond timestamps", () => {
    const l = ledgerWith(
      { ts: "2026-11-11T19:00:00Z" },
      { ts: "2026-11-11T19:00:00.500Z" },
      { ts: "2026-11-11T20:00:00Z" },
      { ts: "2026-11-11T20:00:00.500Z" },
    );
    const got = countedRows(l, "2026-11-11T19:00:00Z", "2026-11-11T20:00:00Z").map((r) => r.ts);
    expect(got.sort()).toEqual(["2026-11-11T19:00:00.500Z", "2026-11-11T19:00:00Z"]);
    const ms = countedRows(l, "2026-11-11T19:00:00.250Z", "2026-11-11T20:00:00.750Z");
    expect(ms).toHaveLength(2);
  });

  test("the range filter searches usage through the ts index", () => {
    const l = ledgerWith({});
    const plan = l.db
      .query(
        `EXPLAIN QUERY PLAN SELECT 1 FROM usage WHERE source = 'transcript' AND ts >= ? AND ts < ?`,
      )
      .all("a", "b") as { detail: string }[];
    expect(plan.map((p) => p.detail).join(" ")).toContain("SEARCH usage");
  });

  test("unknown model is priced as sonnet-5-5 and reported", () => {
    const l = ledgerWith({ model: "claude-mystery-9" }, { model: "claude-sonnet-5-5" });
    const { total, unpricedModels } = weightedTokens(l, FROM, TO);
    expect(total).toBe(26000);
    expect(unpricedModels).toEqual(["claude-mystery-9"]);
  });

  test("a model named like an inherited property is unpriced, not looked up", () => {
    const l = ledgerWith({ model: "constructor" });
    const r = one(l, FROM, TO);
    expect(rowWeight(r)).toBe(13000);
    expect(weightedTokens(l, FROM, TO).unpricedModels).toEqual(["constructor"]);
  });

  test("null token fields count as zero", () => {
    const l = ledgerWith({
      input: null,
      output: null,
      cacheWrite5m: null,
      cacheWrite1h: null,
      cacheRead: null,
    } as unknown as Partial<UsageRow>);
    const r = one(l, FROM, TO);
    expect(r).toMatchObject({
      input: 0,
      output: 0,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      cacheRead: 0,
    });
    expect(weightedTokens(l, FROM, TO).total).toBe(0);
  });
});

function one(l: Ledger, from: string, to: string) {
  const rows = countedRows(l, from, to);
  if (rows.length !== 1) throw new Error(`expected 1 row, got ${rows.length}`);
  return rows[0] as CountedRow;
}

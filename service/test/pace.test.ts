import { describe, expect, test } from "bun:test";
import { Ledger } from "../src/ledger";
import { burnSeries, targetPercent, targetRatePerHour } from "../src/pace";
import type { UsageRow } from "../src/types";

const base: UsageRow = {
  source: "transcript",
  dedupeKey: "k0",
  ts: "2026-11-11T10:00:00.000Z",
  input: 1000,
  output: 0,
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

const NOW = new Date("2026-11-11T12:00:00Z");

function ledgerAt(...rows: { ts: string; input: number }[]): Ledger {
  const l = new Ledger(":memory:");
  rows.forEach((r, i) => {
    l.upsertUsage({ ...base, dedupeKey: `k${i}`, ...r });
  });
  return l;
}

describe("targetPercent", () => {
  const reset = new Date("2026-11-18T00:00:00Z");
  const before = (h: number) => new Date(reset.getTime() - h * 36e5);

  test("holds 95 until 24 hours before reset", () => {
    expect(targetPercent(before(48), reset)).toBe(95);
  });
  test("ramps linearly to 100 at reset", () => {
    expect(targetPercent(before(12), reset)).toBe(97.5);
    expect(targetPercent(reset, reset)).toBe(100);
  });
});

describe("targetRatePerHour", () => {
  const resetsAt = new Date("2026-11-15T12:00:00Z");

  test("spreads the remaining percent over the hours left", () => {
    expect(targetRatePerHour({ percentUsed: 27, resetsAt, tpp: 6.2e6, now: NOW })).toBeCloseTo(
      ((95 - 27) * 6.2e6) / 96,
      6,
    );
  });
  test("floors at zero when already past target", () => {
    expect(targetRatePerHour({ percentUsed: 99, resetsAt, tpp: 6.2e6, now: NOW })).toBe(0);
  });
  test("is null after reset or without tpp", () => {
    expect(targetRatePerHour({ percentUsed: 1, resetsAt: NOW, tpp: 6.2e6, now: NOW })).toBeNull();
    expect(targetRatePerHour({ percentUsed: 1, resetsAt, tpp: Number.NaN, now: NOW })).toBeNull();
  });
});

describe("burnSeries", () => {
  test("returns 24 points for 6h and 96 for 24h", () => {
    const l = ledgerAt();
    expect(burnSeries(l, NOW, 6).points).toHaveLength(24);
    expect(burnSeries(l, NOW, 24).points).toHaveLength(96);
  });

  test("sums each 15-minute bucket times four", () => {
    const l = ledgerAt(
      { ts: "2026-11-11T11:50:00.000Z", input: 1000 },
      { ts: "2026-11-11T11:46:00.000Z", input: 500 },
      { ts: "2026-11-11T11:20:00.000Z", input: 250 },
    );
    const { points } = burnSeries(l, NOW, 6);
    const last = points[23];
    expect(last?.t0).toBe("2026-11-11T11:45:00.000Z");
    expect(last?.t1).toBe("2026-11-11T12:00:00.000Z");
    expect(last?.perHour).toBe(1500 * 4);
    expect(points[21]?.perHour).toBe(250 * 4);
    expect(points[22]?.perHour).toBe(0);
  });

  test("rate is the mean of the last two buckets and deltas compare earlier windows", () => {
    const l = ledgerAt(
      { ts: "2026-11-11T11:50:00.000Z", input: 1000 },
      { ts: "2026-11-11T11:35:00.000Z", input: 1000 },
      { ts: "2026-11-11T11:05:00.000Z", input: 4000 },
      { ts: "2026-11-11T10:35:00.000Z", input: 1000 },
    );
    const s = burnSeries(l, NOW, 6);
    expect(s.ratePerHour).toBe(4000);
    expect(s.delta30m).toBeCloseTo(-0.5, 9);
    expect(s.delta1h).toBeCloseTo(4000 / 2000 - 1, 9);
  });

  test("empty ledger yields zeros, null deltas, no NaN", () => {
    const s = burnSeries(ledgerAt(), NOW, 24);
    expect(s.ratePerHour).toBe(0);
    expect(s.delta30m).toBeNull();
    expect(s.delta1h).toBeNull();
    expect(s.points.every((p) => Number.isFinite(p.perHour))).toBe(true);
  });
});

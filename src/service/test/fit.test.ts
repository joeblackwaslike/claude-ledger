import { describe, expect, test } from "bun:test";
import { DEFAULT_TPP, fitTpp, type Interval, mergeSamples, runFit } from "../src/fit";
import { Ledger } from "../src/ledger";
import type { UsageRow } from "../src/types";
import { WEIGHTINGS, type Weighting } from "../src/weights";

function interval(dPct: number, tpp: number, seed = 0, weighting: Weighting = "cost"): Interval {
  const tokens = {} as Record<Weighting, number>;
  WEIGHTINGS.forEach((w, k) => {
    tokens[w] = w === weighting ? dPct * tpp : dPct * tpp * (1 + 0.6 * Math.sin(seed * 1.7 + k));
  });
  return { dPct, tokens };
}

function synthetic(n: number, tpp: number, noise: number): Interval[] {
  return Array.from({ length: n }, (_, i) => {
    const jitter = 1 + noise * Math.sin(i * 2.3);
    return interval(1 + (i % 4), tpp * jitter, i);
  });
}

describe("mergeSamples", () => {
  test("folds sub-step moves into the next span", () => {
    const spans = mergeSamples([
      { ts: "2026-11-11T10:00:00Z", utilization: 0.1 },
      { ts: "2026-11-11T10:05:00Z", utilization: 0.1 },
      { ts: "2026-11-11T10:10:00Z", utilization: 0.105 },
      { ts: "2026-11-11T10:15:00Z", utilization: 0.12 },
      { ts: "2026-11-11T10:20:00Z", utilization: 0.13 },
    ]);
    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({ from: "2026-11-11T10:00:00Z", to: "2026-11-11T10:15:00Z" });
    expect(spans[0]?.dPct).toBeCloseTo(2, 6);
    expect(spans[1]).toMatchObject({ from: "2026-11-11T10:15:00Z", to: "2026-11-11T10:20:00Z" });
    expect(spans[1]?.dPct).toBeCloseTo(1, 6);
  });

  test("ignores a decrease at week rollover", () => {
    const spans = mergeSamples([
      { ts: "2026-11-11T10:00:00Z", utilization: 0.9 },
      { ts: "2026-11-11T11:00:00Z", utilization: 0.95 },
      { ts: "2026-11-11T12:00:00Z", utilization: 0.01 },
      { ts: "2026-11-11T13:00:00Z", utilization: 0.03 },
    ]);
    expect(spans.map((s) => [s.from, s.to])).toEqual([
      ["2026-11-11T10:00:00Z", "2026-11-11T11:00:00Z"],
      ["2026-11-11T12:00:00Z", "2026-11-11T13:00:00Z"],
    ]);
    expect(spans[1]?.dPct).toBeCloseTo(2, 6);
  });
});

describe("fitTpp", () => {
  test("recovers a known tpp from synthetic intervals", () => {
    const r = fitTpp(synthetic(16, 7_000_000, 0.04));
    expect(r.label).toBe("fitted");
    expect(r.weighting).toBe("cost");
    expect(Math.abs(r.tpp - 7_000_000) / 7_000_000).toBeLessThan(0.03);
    expect(r.intervals).toBe(16);
  });

  test("recovers tpp when only the meter percent is noisy", () => {
    const tpp = 7_000_000;
    const intervals = Array.from({ length: 16 }, (_, i) => {
      const truePct = 1 + (i % 4);
      const tokens = {} as Record<Weighting, number>;
      WEIGHTINGS.forEach((w, k) => {
        tokens[w] = truePct * tpp * (w === "cost" ? 1 : 1 + 0.6 * Math.sin(i * 1.7 + k));
      });
      return { dPct: truePct * (1 + 0.05 * Math.sin(i * 2.9)), tokens };
    });
    const r = fitTpp(intervals);
    expect(r.weighting).toBe("cost");
    expect(Math.abs(r.tpp - tpp) / tpp).toBeLessThan(0.05);
  });

  test("labels estimate under 8 intervals and returns DEFAULT_TPP", () => {
    const r = fitTpp(synthetic(7, 7_000_000, 0));
    expect(r).toMatchObject({ label: "estimate", tpp: DEFAULT_TPP, intervals: 7 });
  });

  test("an estimate fit reports the cost weighting even when another scored best", () => {
    const r = fitTpp(Array.from({ length: 4 }, (_, i) => interval(2, 7_000_000, i, "fresh")));
    expect(r.label).toBe("estimate");
    expect(r.weighting).toBe("cost");
  });

  test("labels estimate when held-out error is 20% or more", () => {
    const noisy = Array.from({ length: 12 }, (_, i) => interval(2, i % 2 ? 3_000_000 : 12_000_000));
    const r = fitTpp(noisy);
    expect(r.label).toBe("estimate");
    expect(r.tpp).toBe(DEFAULT_TPP);
    expect(r.error).toBeGreaterThanOrEqual(0.2);
  });

  test("scores on the newer half and fits on the older half", () => {
    const older = Array.from({ length: 6 }, () => interval(2, 4_000_000));
    const newer = Array.from({ length: 6 }, () => interval(2, 8_000_000));
    const r = fitTpp([...older, ...newer]);
    expect(r.error).toBeCloseTo(1, 6);
    expect(r.label).toBe("estimate");
  });
});

describe("runFit", () => {
  test("stores a fit_runs row", () => {
    const l = new Ledger(":memory:");
    const resetsAt = Date.parse("2026-11-14T00:00:00Z") / 1000;
    const start = Date.parse("2026-11-07T00:00:00Z");
    const usage = (i: number): UsageRow => ({
      source: "transcript",
      dedupeKey: `k${i}`,
      ts: new Date(start + i * 3_600_000 + 1800_000).toISOString(),
      input: 1_000_000,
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
      turnIndex: i,
    });
    const meter = [];
    for (let i = 0; i <= 10; i++) {
      meter.push({
        ts: new Date(start + i * 3_600_000).toISOString().replace(/\.\d+Z$/, "Z"),
        source: "poll" as const,
        window: "7d",
        utilization: i * 0.01,
        resetsAt,
        status: "allowed",
      });
      if (i < 10) l.upsertUsage(usage(i));
    }
    l.insertMeter(meter);
    const r = runFit(l, new Date("2026-11-07T11:00:00Z"));
    expect(r.intervals).toBe(10);
    expect(r.weighting).not.toBeNull();
    const row = l.db.query("SELECT * FROM fit_runs").all() as Record<string, unknown>[];
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({
      window_start: "2026-11-07T00:00:00.000Z",
      intervals: 10,
      label: r.label,
      weighting: r.weighting,
    });
  });

  test("an empty meter inserts an estimate row with no window", () => {
    const l = new Ledger(":memory:");
    const r = runFit(l, new Date("2026-11-07T11:00:00Z"));
    expect(r).toMatchObject({ label: "estimate", tpp: DEFAULT_TPP, intervals: 0 });
    expect(l.db.query("SELECT window_start, intervals, label FROM fit_runs").all()).toEqual([
      { window_start: null, intervals: 0, label: "estimate" },
    ]);
  });

  test("only the latest resets_at week feeds the fit", () => {
    const l = new Ledger(":memory:");
    const newReset = Date.parse("2026-11-14T00:00:00Z") / 1000;
    const row = (ts: string, utilization: number, resetsAt: number) => ({
      ts,
      source: "poll" as const,
      window: "7d",
      utilization,
      resetsAt,
      status: "allowed",
    });
    l.insertMeter([
      row("2026-11-01T00:00:00Z", 0.5, newReset - 7 * 86400),
      row("2026-11-02T00:00:00Z", 0.6, newReset - 7 * 86400),
      row("2026-11-03T00:00:00Z", 0.7, newReset - 7 * 86400),
      row("2026-11-08T00:00:00Z", 0.01, newReset),
      row("2026-11-09T00:00:00Z", 0.03, newReset),
      row("2026-11-10T00:00:00Z", 0.05, newReset),
    ]);
    const r = runFit(l, new Date("2026-11-10T01:00:00Z"));
    expect(r.intervals).toBe(2);
  });
});

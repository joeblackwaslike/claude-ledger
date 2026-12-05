import { describe, expect, test } from "bun:test";
import { burnVerdict, incidents, insights } from "../src/insights";
import { Ledger } from "../src/ledger";
import type { UsageRow } from "../src/types";

const NOW = new Date("2026-12-01T17:00:00Z");
const MIN = 60_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

let seq = 0;
const row = (over: Partial<UsageRow>): UsageRow => ({
  source: "transcript",
  dedupeKey: `k${seq++}`,
  ts: ago(MIN),
  input: 0,
  output: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  cacheRead: 0,
  model: "claude-sonnet-5-5",
  exact: 1,
  costUsd: null,
  kind: "turn",
  sessionId: "s",
  agentId: null,
  parentSessionId: null,
  agentType: null,
  spawnDepth: null,
  project: "alpha",
  branch: "main",
  pr: null,
  workKind: null,
  turnIndex: 0,
  ...over,
});

const alert = (l: Ledger, kind: string, key: string, detail: object, lastTs = ago(MIN)) =>
  l.db
    .query(
      "INSERT INTO alerts (kind, key, state, first_ts, last_ts, notified_ts, detail) VALUES (?, ?, 'active', ?, ?, ?, ?)",
    )
    .run(kind, key, lastTs, lastTs, lastTs, JSON.stringify(detail));

describe("insights", () => {
  test("an empty ledger has no insights", () => {
    expect(insights(new Ledger(":memory:"), NOW)).toEqual([]);
  });

  test("a fan_out alert becomes a fanout insight naming the subagent count", () => {
    const l = new Ledger(":memory:");
    l.upsertUsage(row({ sessionId: "fan", project: "beta", branch: "feat/x" }));
    alert(l, "fan_out", "fan", { sessionId: "fan", subagents: 29 });
    const [i] = insights(l, NOW);
    expect(i?.kind).toBe("fanout");
    expect(i?.lead).toBe("29 subagents in 10 minutes.");
    expect(i?.body).toContain("beta · feat/x");
  });

  test("one session holding at least 40% of the last 6 hours is a concentration insight", () => {
    const l = new Ledger(":memory:");
    l.upsertUsage(row({ sessionId: "big", input: 6_000_000, ts: ago(2 * 60 * MIN) }));
    l.upsertUsage(row({ sessionId: "small", input: 1_000_000, ts: ago(2 * 60 * MIN) }));
    const c = insights(l, NOW).find((i) => i.kind === "concentration");
    expect(c?.lead).toBe("One session did most of the work.");
    expect(c?.body).toContain("alpha · main");
    expect(c?.body).toMatch(/\d+% of the last 6 h/);
  });

  test("no concentration insight when work is spread evenly", () => {
    const l = new Ledger(":memory:");
    for (const s of ["a", "b", "c", "d"])
      l.upsertUsage(row({ sessionId: s, input: 1_000_000, ts: ago(2 * 60 * MIN) }));
    expect(insights(l, NOW).find((i) => i.kind === "concentration")).toBeUndefined();
  });

  test("a sharp rise in the last 30 minutes is a trend insight", () => {
    const l = new Ledger(":memory:");
    for (const [i, s] of ["a", "b", "c", "d"].entries()) {
      l.upsertUsage(row({ sessionId: s, input: 100_000, ts: ago((35 + i * 5) * MIN) }));
    }
    for (const [i, s] of ["e", "f", "g", "h"].entries()) {
      l.upsertUsage(row({ sessionId: s, input: 1_000_000, ts: ago((2 + i * 5) * MIN) }));
    }
    expect(insights(l, NOW).find((i) => i.kind === "trend")?.lead).toBe("Picking up fast.");
  });

  test("a sharp fall in the last 30 minutes is a quiet-after-burst trend", () => {
    const l = new Ledger(":memory:");
    for (const [i, s] of ["a", "b", "c", "d"].entries()) {
      l.upsertUsage(row({ sessionId: s, input: 1_000_000, ts: ago((35 + i * 5) * MIN) }));
    }
    for (const [i, s] of ["e", "f"].entries()) {
      l.upsertUsage(row({ sessionId: s, input: 10_000, ts: ago((2 + i * 5) * MIN) }));
    }
    expect(insights(l, NOW).find((i) => i.kind === "trend")?.lead).toBe("Quiet after a burst.");
  });

  test("returns at most three insights, newest first", () => {
    const l = new Ledger(":memory:");
    for (let n = 0; n < 5; n++)
      alert(l, "fan_out", `s${n}`, { sessionId: `s${n}`, subagents: 12 + n }, ago((n + 1) * MIN));
    const out = insights(l, NOW);
    expect(out).toHaveLength(3);
    expect(out.map((i) => i.at)).toEqual([...out.map((i) => i.at)].sort().reverse());
  });
});

describe("insights with unreadable alert detail", () => {
  test("a fan_out row whose detail is null or invalid JSON still yields an insight", () => {
    const l = new Ledger(":memory:");
    const raw = (key: string, detail: string) =>
      l.db
        .query(
          "INSERT INTO alerts (kind, key, state, first_ts, last_ts, notified_ts, detail) VALUES ('fan_out', ?, 'active', ?, ?, ?, ?)",
        )
        .run(key, ago(MIN), ago(MIN), ago(MIN), detail);
    raw("a", "null");
    raw("b", "{not json");
    const out = insights(l, NOW);
    expect(out).toHaveLength(2);
    expect(out.every((i) => i.lead === "Many subagents in 10 minutes.")).toBe(true);
  });
});

describe("burnVerdict", () => {
  test("classifies by multiple of the target rate", () => {
    expect(burnVerdict(10, 100)).toBe("quiet right now");
    expect(burnVerdict(100, 100)).toBe("on pace");
    expect(burnVerdict(120, 100)).toBe("on pace");
    expect(burnVerdict(121, 100)).toBe("running hot");
    expect(burnVerdict(5, null)).toBe("not enough data yet");
    expect(burnVerdict(0, 0)).toBe("quiet right now");
    expect(burnVerdict(5, 0)).toBe("running hot");
  });
});

describe("incidents", () => {
  test("no active alerts means zero open, no worst, no summary", () => {
    expect(incidents(new Ledger(":memory:"), NOW)).toEqual({
      open: 0,
      worst: null,
      summary: null,
    });
  });

  test("active alerts count with warning severity and singular or plural copy", () => {
    const l = new Ledger(":memory:");
    alert(l, "pace", "7d", {});
    expect(incidents(l, NOW)).toEqual({ open: 1, worst: "warning", summary: "1 active alert" });
    alert(l, "five_hour", "5h", {});
    expect(incidents(l, NOW).summary).toBe("2 active alerts");
  });

  test("adds when the quota runs out if the projection passes 100% before reset", () => {
    const l = new Ledger(":memory:");
    const reset = Date.parse("2026-12-04T17:00:00Z") / 1000;
    l.insertMeter([
      {
        ts: ago(MIN).slice(0, 19),
        source: "poll",
        window: "7d",
        utilization: 0.5,
        resetsAt: reset,
        status: null,
      },
    ]);
    l.db
      .query(
        "INSERT INTO fit_runs (ts, window_start, tpp, weighting, error, intervals, label) VALUES (?, NULL, 1000000, 'fresh', 0.05, 12, 'fitted')",
      )
      .run(ago(60 * MIN));
    l.upsertUsage(row({ input: 60_000_000, ts: ago(2 * 60 * MIN) }));
    alert(l, "pace", "7d", {});
    expect(incidents(l, NOW).summary).toMatch(/^1 active alert · quota runs out ~\d{1,2} (AM|PM)$/);
  });

  const seed = (utilization: number, tokens: number, resetDays: number): Ledger => {
    const l = new Ledger(":memory:");
    l.insertMeter([
      {
        ts: ago(MIN).slice(0, 19),
        source: "poll",
        window: "7d",
        utilization,
        resetsAt: Date.parse(NOW.toISOString()) / 1000 + resetDays * 86_400,
        status: null,
      },
    ]);
    l.db
      .query(
        "INSERT INTO fit_runs (ts, window_start, tpp, weighting, error, intervals, label) VALUES (?, NULL, 1000000, 'fresh', 0.05, 12, 'fitted')",
      )
      .run(ago(60 * MIN));
    l.upsertUsage(row({ input: tokens, ts: ago(2 * 60 * MIN) }));
    alert(l, "pace", "7d", {});
    return l;
  };

  test("omits the run-out suffix once utilization has reached 100%", () => {
    expect(incidents(seed(1, 60_000_000, 3), NOW).summary).toBe("1 active alert");
    expect(incidents(seed(1.2, 60_000_000, 3), NOW).summary).toBe("1 active alert");
  });

  test("includes the weekday when the quota runs out more than 24 hours away", () => {
    const summary = incidents(seed(0.5, 10_000_000, 6), NOW).summary;
    expect(summary).toMatch(
      /^1 active alert · quota runs out ~(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2} (AM|PM)$/,
    );
  });
});

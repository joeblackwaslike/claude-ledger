import { describe, expect, test } from "bun:test";
import { allowance, nyDayStart, usedSince, weekdayShares } from "../src/budget";
import { Ledger } from "../src/ledger";
import type { UsageRow } from "../src/types";

const FLAT = [1, 1, 1, 1, 1, 1, 1];
const NOW = new Date("2026-11-13T17:00:00Z");
const RESET_4D = Date.parse("2026-11-17T05:00:00Z") / 1000;
const RESET_4_5D = Date.parse("2026-11-17T17:00:00Z") / 1000;
const RESET_TODAY = Date.parse("2026-11-14T05:00:00Z") / 1000;

const input = (over: Partial<Parameters<typeof allowance>[0]> = {}) => ({
  now: NOW,
  utilization: 0.6,
  resetsAt: RESET_4D,
  tpp: 1e6,
  used: 0,
  shares: FLAT,
  ...over,
});

const base: UsageRow = {
  source: "transcript",
  dedupeKey: "k0",
  ts: "2026-11-11T10:00:00.123Z",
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

function ledgerWithDays(days: number, tokensFor: (weekday: number) => number): Ledger {
  const l = new Ledger(":memory:");
  const today = Date.parse("2026-11-13T05:00:00Z");
  for (let k = 1; k <= days; k++) {
    const t = new Date(today - k * 864e5 + 10 * 36e5);
    l.upsertUsage({
      ...base,
      dedupeKey: `d${k}`,
      ts: t.toISOString(),
      sessionId: `s${k}`,
      input: tokensFor(t.getUTCDay()),
    });
  }
  return l;
}

describe("nyDayStart", () => {
  test("is New York midnight, either side of DST", () => {
    expect(nyDayStart(new Date("2026-11-13T17:00:00Z")).toISOString()).toBe(
      "2026-11-13T05:00:00.000Z",
    );
    expect(nyDayStart(new Date("2026-11-01T16:30:00Z")).toISOString()).toBe(
      "2026-11-01T04:00:00.000Z",
    );
    expect(nyDayStart(new Date("2026-07-04T03:00:00Z")).toISOString()).toBe(
      "2026-07-03T04:00:00.000Z",
    );
  });
});

describe("allowance", () => {
  test("flat shares: remaining spread evenly over days left", () => {
    const a = allowance(input());
    expect(a.allowanceToday).toBeCloseTo(((1 - 0.6) * 100 * 1e6) / 4, 3);
    expect(a.remaining).toBeCloseTo((1 - 0.6) * 100 * 1e6, 3);
    expect(a.left).toBeCloseTo(((1 - 0.6) * 100 * 1e6) / 4, 3);
  });

  test("reset day counts by its fraction before the reset time", () => {
    const a = allowance(input({ resetsAt: RESET_4_5D }));
    expect(a.allowanceToday).toBeCloseTo(((1 - 0.6) * 100 * 1e6) / 4.5, 3);
  });

  test("used today shrinks left, allowance unchanged", () => {
    const a = allowance(input({ used: 3e6 }));
    const expected = ((1 - 0.6) * 100 * 1e6 + 3e6) / 4;
    expect(a.allowanceToday).toBeCloseTo(expected, 3);
    expect(a.left).toBeCloseTo(expected - 3e6, 3);
  });

  test("left never goes negative", () => {
    const a = allowance(input({ used: 20e6 }));
    expect(a.left).toBe(0);
    const b = allowance(input({ utilization: 1.2 }));
    expect(b.remaining).toBe(0);
    expect(b.allowanceToday).toBe(0);
    expect(b.left).toBe(0);
  });

  test("weekday shares weight the days", () => {
    const shares = [0, 0, 0, 0, 0, 2, 1];
    const a = allowance(input({ shares, resetsAt: Date.parse("2026-11-15T05:00:00Z") / 1000 }));
    expect(a.allowanceToday).toBeCloseTo(((1 - 0.6) * 100 * 1e6 * 2) / (2 + 1), 3);
  });

  test("pace is unknown before two hours into the day or under 1M used", () => {
    const early = new Date("2026-11-13T06:00:00Z");
    expect(allowance(input({ now: early, used: 5e6 })).pace).toBe("unknown");
    expect(allowance(input({ used: 0.9e6 })).pace).toBe("unknown");
  });

  test("pace on within 10 percent", () => {
    const i = input({ resetsAt: RESET_TODAY, tpp: 1e5 });
    expect(allowance({ ...i, used: 4e6 }).pace).toBe("on");
    expect(allowance({ ...i, used: 4.5e6 }).pace).toBe("on");
  });

  test("pace over and under", () => {
    const i = input({ resetsAt: RESET_TODAY, tpp: 1e5 });
    expect(allowance({ ...i, used: 5e6 }).pace).toBe("over");
    expect(allowance({ ...i, used: 2e6 }).pace).toBe("under");
  });

  test("six-hour slice divides remaining across slices left", () => {
    const a = allowance(input({ sliceHours: 6, shares: [0, 3, 0, 0, 0, 5, 1] }));
    expect(a.allowanceToday).toBeCloseTo(((1 - 0.6) * 100 * 1e6) / ((4 * 24) / 6 - 2), 3);
  });

  test("result has no dependence on a five-hour window", () => {
    expect(Object.keys(allowance(input())).sort()).toEqual([
      "allowanceToday",
      "left",
      "pace",
      "remaining",
      "used",
    ]);
  });

  test("reset today at a partial fraction gives everything left to today", () => {
    const a = allowance(
      input({
        now: new Date("2026-11-13T13:00:00Z"),
        resetsAt: Date.parse("2026-11-13T15:00:00Z") / 1000,
      }),
    );
    expect(a.allowanceToday).toBeCloseTo((1 - 0.6) * 100 * 1e6, 3);
  });

  test("week boundary Saturday to Sunday indexes shares by weekday", () => {
    const a = allowance(
      input({
        now: new Date("2026-11-14T17:00:00Z"),
        resetsAt: Date.parse("2026-11-16T05:00:00Z") / 1000,
        shares: [1, 0, 0, 0, 0, 0, 3],
      }),
    );
    expect(a.allowanceToday).toBeCloseTo(((1 - 0.6) * 100 * 1e6 * 3) / (3 + 1), 3);
  });

  test("DST fall-back day is 25 hours and the elapsed fraction uses it", () => {
    const a = allowance({
      now: new Date("2026-11-01T16:30:00Z"),
      utilization: 0.46,
      resetsAt: Date.parse("2026-11-02T05:00:00Z") / 1000,
      tpp: 1e5,
      used: 4.6e6,
      shares: FLAT,
    });
    expect(a.allowanceToday).toBeCloseTo((1 - 0.46) * 100 * 1e5 + 4.6e6, 3);
    expect(a.pace).toBe("on");
  });

  test("DST spring-forward day is 23 hours and the elapsed fraction uses it", () => {
    const a = allowance({
      now: new Date("2026-03-08T17:00:00Z"),
      utilization: 0.56,
      resetsAt: Date.parse("2026-03-09T04:00:00Z") / 1000,
      tpp: 1e5,
      used: 5.6e6,
      shares: FLAT,
    });
    expect(a.allowanceToday).toBeCloseTo((1 - 0.56) * 100 * 1e5 + 5.6e6, 3);
    expect(a.pace).toBe("on");
  });
});

describe("weekdayShares", () => {
  test("weekdayShares is flat under four complete weeks", () => {
    expect(
      weekdayShares(
        ledgerWithDays(21, () => 1000),
        NOW,
      ),
    ).toEqual(FLAT);
    expect(weekdayShares(new Ledger(":memory:"), NOW)).toEqual(FLAT);
  });

  test("weekdayShares needs four complete weeks, not a partial first day", () => {
    const skew = (d: number) => (d === 1 ? 2000 : 1000);
    expect(weekdayShares(ledgerWithDays(28, skew), NOW)).toEqual(FLAT);
    expect(weekdayShares(ledgerWithDays(29, skew), NOW)[1]).toBeGreaterThan(1);
  });

  test("weekdayShares shrinks halfway toward flat with eight weeks", () => {
    const s = weekdayShares(
      ledgerWithDays(57, (d) => (d === 1 ? 2000 : 1000)),
      NOW,
    );
    expect(s).toHaveLength(7);
    expect(s[1]).toBeCloseTo(0.5 * ((7 * 2000) / 8000) + 0.5, 6);
    expect(s[0]).toBeCloseTo(0.5 * ((7 * 1000) / 8000) + 0.5, 6);
    expect(s.reduce((a, b) => a + b, 0)).toBeCloseTo(7, 6);
  });
});

describe("usedSince", () => {
  test("sums weighted tokens in [from, now)", () => {
    const l = ledgerWithDays(3, () => 1000);
    expect(usedSince(l, new Date("2026-11-11T05:00:00Z"), NOW)).toBe(2 * ((1000 * 2) / 2));
  });
});

import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import type { QuotaSnapshot } from "../src/poller";
import { burnRatePerHour, menuTitle } from "../src/title";

const NOW = new Date("2026-12-01T12:00:00Z");
const HOUR = 36e5;
const inHours = (h: number) => Math.round((NOW.getTime() + h * HOUR) / 1000);
const noRates = { fiveHour: null, weekly: null };

const snap = (over: Partial<QuotaSnapshot> = {}): QuotaSnapshot => ({
  state: "ok",
  reason: null,
  fetchedAt: NOW.toISOString(),
  stale: false,
  fiveHour: null,
  weekly: null,
  nextPollAt: NOW.toISOString(),
  ...over,
});

describe("menuTitle", () => {
  test("shows weekly when there is no five-hour window", () => {
    const t = menuTitle(snap({ weekly: { usedPct: 38, resetsAt: inHours(100) } }), noRates, NOW);
    expect(t).toEqual({ text: "wk 62%", window: "wk", leftPct: 62, level: "normal", badge: 0 });
  });

  test("picks the window that runs out first at the current pace", () => {
    const t = menuTitle(
      snap({
        fiveHour: { usedPct: 60, resetsAt: inHours(3) },
        weekly: { usedPct: 50, resetsAt: inHours(100) },
      }),
      { fiveHour: 20, weekly: 1 },
      NOW,
    );
    expect(t.text).toBe("5h 40%");
  });

  test("a window that resets before it runs out does not win", () => {
    const t = menuTitle(
      snap({
        fiveHour: { usedPct: 60, resetsAt: inHours(1) },
        weekly: { usedPct: 80, resetsAt: inHours(48) },
      }),
      { fiveHour: 20, weekly: 2 },
      NOW,
    );
    expect(t.text).toBe("wk 20%");
    expect(t.level).toBe("amber");
  });

  test("with no pace, the window with less left wins, weekly on ties", () => {
    const five = { usedPct: 70, resetsAt: inHours(3) };
    const week = { usedPct: 50, resetsAt: inHours(100) };
    expect(menuTitle(snap({ fiveHour: five, weekly: week }), noRates, NOW).text).toBe("5h 30%");
    const tie = { usedPct: 70, resetsAt: inHours(100) };
    expect(menuTitle(snap({ fiveHour: five, weekly: tie }), noRates, NOW).text).toBe("wk 30%");
  });

  test.each([
    [75, "normal"],
    [75.1, "amber"],
    [90, "amber"],
    [90.1, "red"],
  ])("thresholds: used %p is %s", (used, level) => {
    const t = menuTitle(snap({ weekly: { usedPct: used, resetsAt: inHours(100) } }), noRates, NOW);
    expect(t.level).toBe(level as "normal");
  });

  test("percent rounds down for display", () => {
    const t = menuTitle(snap({ weekly: { usedPct: 62.4, resetsAt: inHours(100) } }), noRates, NOW);
    expect(t.text).toBe("wk 37%");
  });

  test("state text", () => {
    const none = { window: null, leftPct: null, level: "none" as const, badge: 0 };
    expect(menuTitle(snap({ state: "no-credentials", fetchedAt: null }), noRates, NOW)).toEqual({
      text: "Sign in",
      ...none,
    });
    expect(menuTitle(snap({ state: "expired" }), noRates, NOW).text).toBe("Sign-in expired");
    expect(menuTitle(snap({ state: "starting", fetchedAt: null }), noRates, NOW).text).toBe("…");
    expect(menuTitle(snap({ state: "rate-limited" }), noRates, NOW)).toEqual({
      text: "—",
      ...none,
    });
  });

  test("no-credentials says Sign in even when numbers remain", () => {
    const t = menuTitle(
      snap({ state: "no-credentials", weekly: { usedPct: 38, resetsAt: inHours(100) } }),
      noRates,
      NOW,
    );
    expect(t).toEqual({ text: "Sign in", window: null, leftPct: null, level: "none", badge: 0 });
  });

  test("a rate-limited snapshot with numbers still shows them", () => {
    const t = menuTitle(
      snap({ state: "rate-limited", weekly: { usedPct: 38, resetsAt: inHours(100) } }),
      noRates,
      NOW,
    );
    expect(t.text).toBe("wk 62%");
  });

  test("badge is 0 in phase 1", () => {
    expect(menuTitle(snap(), noRates, NOW).badge).toBe(0);
  });
});

describe("burnRatePerHour", () => {
  const newLedger = () => new Ledger(join(mkdtempSync(join(tmpdir(), "ql-")), "l.db"));
  const sample = (l: Ledger, minAgo: number, utilization: number, resetsAt: number) =>
    l.insertMeter([
      {
        ts: new Date(NOW.getTime() - minAgo * 6e4).toISOString(),
        source: "poll",
        window: "5h",
        utilization,
        resetsAt,
        status: null,
      },
    ]);

  test("ignores samples before the latest reset and returns null with one sample", () => {
    const l = newLedger();
    const resetsAt = inHours(4);
    sample(l, 200, 0.9, resetsAt - 5 * 3600 - 1);
    sample(l, 20, 0.1, resetsAt);
    expect(burnRatePerHour(l, "5h", NOW)).toBeNull();
    sample(l, 0, 0.2, resetsAt);
    expect(burnRatePerHour(l, "5h", NOW)).toBeNull();
  });

  test("returns percent per hour over the usable span", () => {
    const l = newLedger();
    const resetsAt = inHours(2);
    sample(l, 120, 0.1, resetsAt);
    sample(l, 60, 0.2, resetsAt);
    sample(l, 0, 0.3, resetsAt);
    expect(burnRatePerHour(l, "5h", NOW)).toBeCloseTo(10, 6);
  });

  test("returns null when the span is under 30 minutes", () => {
    const l = newLedger();
    sample(l, 10, 0.1, inHours(2));
    sample(l, 0, 0.2, inHours(2));
    expect(burnRatePerHour(l, "5h", NOW)).toBeNull();
  });
});

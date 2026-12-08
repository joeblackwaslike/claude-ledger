import { describe, expect, test } from "bun:test";
import type { QuotaSnapshot } from "../src/poller";
import { type MeterReading, type MeterReadings, menuTitle } from "../src/title";

const NOW = new Date("2026-12-01T12:00:00Z");
const HOUR = 36e5;
const inHours = (h: number) => Math.round((NOW.getTime() + h * HOUR) / 1000);

const titleAt = (s: QuotaSnapshot, m?: MeterReadings, now: Date = NOW) => menuTitle(s, m, now);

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
    const t = titleAt(snap({ weekly: { usedPct: 38, resetsAt: inHours(100) } }));
    expect(t).toEqual({ text: "wk 62%", window: "wk", leftPct: 62, level: "normal", badge: 0 });
  });

  test("shows the window with the least left, even when the other is sooner to run out", () => {
    const t = titleAt(
      snap({
        fiveHour: { usedPct: 68, resetsAt: inHours(1) },
        weekly: { usedPct: 83, resetsAt: inHours(100) },
      }),
    );
    expect(t.text).toBe("wk 17% · 5h 32%");
    expect(t.window).toBe("wk");
  });

  test("shows the five-hour window when it has less left", () => {
    const t = titleAt(
      snap({
        fiveHour: { usedPct: 90, resetsAt: inHours(3) },
        weekly: { usedPct: 50, resetsAt: inHours(100) },
      }),
    );
    expect(t.text).toBe("5h 10% · wk 50%");
    expect(t.level).toBe("amber");
  });

  test("on a tie the five-hour window wins", () => {
    const t = titleAt(
      snap({
        fiveHour: { usedPct: 70, resetsAt: inHours(3) },
        weekly: { usedPct: 70, resetsAt: inHours(100) },
      }),
    );
    expect(t.text).toBe("5h 30% · wk 30%");
  });

  test.each([
    [75, "normal"],
    [75.1, "amber"],
    [90, "amber"],
    [90.1, "red"],
  ])("thresholds: used %p is %s", (used, level) => {
    const t = titleAt(snap({ weekly: { usedPct: used, resetsAt: inHours(100) } }));
    expect(t.level).toBe(level as "normal");
  });

  test("shows the five-hour window when weekly is not reported", () => {
    const t = titleAt(snap({ fiveHour: { usedPct: 62, resetsAt: inHours(3) } }));
    expect(t).toEqual({ text: "5h 38%", window: "5h", leftPct: 38, level: "normal", badge: 0 });
  });

  test("usage over 100% clamps to 0% left and red", () => {
    const t = titleAt(snap({ weekly: { usedPct: 120, resetsAt: inHours(100) } }));
    expect(t.text).toBe("wk 0%");
    expect(t.level).toBe("red");
  });

  test("negative usage clamps to 100% left", () => {
    const t = titleAt(snap({ weekly: { usedPct: -5, resetsAt: inHours(100) } }));
    expect(t.text).toBe("wk 100%");
    expect(t.level).toBe("normal");
  });

  test("percent rounds down for display", () => {
    const t = titleAt(snap({ weekly: { usedPct: 62.4, resetsAt: inHours(100) } }));
    expect(t.text).toBe("wk 37%");
  });

  test("state text", () => {
    const none = { window: null, leftPct: null, level: "none" as const, badge: 0 };
    expect(titleAt(snap({ state: "no-credentials", fetchedAt: null }))).toEqual({
      text: "Sign in",
      ...none,
    });
    expect(titleAt(snap({ state: "expired" })).text).toBe("Sign-in expired");
    expect(titleAt(snap({ state: "starting", fetchedAt: null })).text).toBe("…");
    expect(titleAt(snap({ state: "rate-limited" }))).toEqual({
      text: "—",
      ...none,
    });
  });

  test("no-credentials says Sign in even when numbers remain", () => {
    const t = titleAt(
      snap({ state: "no-credentials", weekly: { usedPct: 38, resetsAt: inHours(100) } }),
    );
    expect(t).toEqual({ text: "Sign in", window: null, leftPct: null, level: "none", badge: 0 });
  });

  test("a rate-limited snapshot with numbers still shows them", () => {
    const t = titleAt(
      snap({ state: "rate-limited", weekly: { usedPct: 38, resetsAt: inHours(100) } }),
    );
    expect(t.text).toBe("wk 62%");
  });

  test("badge is 0 in phase 1", () => {
    expect(titleAt(snap()).badge).toBe(0);
  });

  describe("both windows low", () => {
    const both = (fiveUsed: number | null, weekUsed: number | null) =>
      titleAt(
        snap({
          fiveHour: fiveUsed === null ? null : { usedPct: fiveUsed, resetsAt: inHours(3) },
          weekly: weekUsed === null ? null : { usedPct: weekUsed, resetsAt: inHours(100) },
        }),
      );

    test("shows both when the other window is also below amber", () => {
      expect(both(78, 89)).toEqual({
        text: "wk 11% · 5h 22%",
        window: "wk",
        leftPct: 11,
        level: "amber",
        badge: 0,
        primaryText: "wk 11%",
        second: { window: "5h", leftPct: 22, level: "amber", text: "5h 22%" },
      });
    });

    test("shows both windows even when the other has plenty left", () => {
      const t = both(40, 89);
      expect(t.text).toBe("wk 11% · 5h 60%");
      expect(t.primaryText).toBe("wk 11%");
      expect(t.second).toEqual({ window: "5h", leftPct: 60, level: "normal", text: "5h 60%" });
    });

    test("five-hour first when it has the least left, each part keeps its own level", () => {
      const t = both(92, 80);
      expect(t.text).toBe("5h 8% · wk 20%");
      expect(t.level).toBe("red");
      expect(t.primaryText).toBe("5h 8%");
      expect(t.second).toEqual({ window: "wk", leftPct: 20, level: "amber", text: "wk 20%" });
    });

    test("the other window at exactly 25% left is still shown, as normal", () => {
      expect(both(75, 89).second?.level).toBe("normal");
      expect(both(75.1, 89).second?.level).toBe("amber");
    });

    test("an unknown window gives a single part", () => {
      expect(both(null, 89).text).toBe("wk 11%");
      expect(both(92, null).text).toBe("5h 8%");
      expect(both(null, 89).second).toBeUndefined();
      expect("primaryText" in both(92, null)).toBe(false);
    });

    test("on a tie the five-hour window leads", () => {
      const t = both(80, 80);
      expect(t.text).toBe("5h 20% · wk 20%");
      expect(t.window).toBe("5h");
    });

    test("an expired reading is not shown as the second part", () => {
      const t = titleAt(
        snap({
          fiveHour: { usedPct: 78, resetsAt: inHours(-1) },
          weekly: { usedPct: 89, resetsAt: inHours(100) },
        }),
      );
      expect(t.text).toBe("wk 11%");
    });
  });

  describe("with meter samples", () => {
    const reading = (usedPct: number, ageH: number, resetH: number | null): MeterReading => ({
      usedPct,
      resetsAt: resetH === null ? null : inHours(resetH),
      atMs: NOW.getTime() - ageH * HOUR,
    });
    const stale = snap({
      state: "rate-limited",
      fetchedAt: new Date(NOW.getTime() - 3 * HOUR).toISOString(),
      weekly: { usedPct: 85, resetsAt: inHours(100) },
    });

    test("a fresher meter sample beats a stale poller snapshot", () => {
      const t = titleAt(stale, { fiveHour: reading(99, 1, 2), weekly: null }, NOW);
      expect(t.text).toBe("5h 1% · wk 15%");
      expect(t.window).toBe("5h");
      expect(t.leftPct).toBe(1);
      expect(t.second?.text).toBe("wk 15%");
      expect(t.level).toBe("red");
    });

    test("the poller wins when it is fresher than the meter sample", () => {
      const fresh = snap({
        fiveHour: { usedPct: 20, resetsAt: inHours(2) },
        weekly: { usedPct: 85, resetsAt: inHours(100) },
      });
      const t = titleAt(fresh, { fiveHour: reading(99, 1, 2), weekly: reading(10, 1, 100) }, NOW);
      expect(t.primaryText).toBe("wk 15%");
    });

    test("a meter sample whose reset has passed is ignored", () => {
      const t = titleAt(stale, { fiveHour: reading(99, 1, -0.5), weekly: null }, NOW);
      expect(t.text).toBe("wk 15%");
    });

    test("no meter samples behaves as before", () => {
      expect(titleAt(stale, { fiveHour: null, weekly: null }, NOW)).toEqual(titleAt(stale));
    });

    test("a poller window whose reset has passed counts as unknown", () => {
      const t = titleAt(
        snap({
          fiveHour: { usedPct: 99, resetsAt: inHours(-1) },
          weekly: { usedPct: 50, resetsAt: inHours(100) },
        }),
        { fiveHour: null, weekly: null },
        NOW,
      );
      expect(t.text).toBe("wk 50%");
    });

    test("an expired poller window falls back to a live meter reading", () => {
      const t = titleAt(
        snap({ fiveHour: { usedPct: 99, resetsAt: inHours(-1) } }),
        { fiveHour: reading(40, 5, 2), weekly: null },
        NOW,
      );
      expect(t.text).toBe("5h 60%");
    });

    test("a meter reading exactly as new as the poll keeps the poller value", () => {
      const t = titleAt(
        snap({ fiveHour: { usedPct: 20, resetsAt: inHours(2) } }),
        { fiveHour: { usedPct: 99, resetsAt: inHours(2), atMs: NOW.getTime() }, weekly: null },
        NOW,
      );
      expect(t.text).toBe("5h 80%");
    });

    test("a meter reading with no reset time expires with the sample staleness cap", () => {
      const meters = (ageH: number) => ({ fiveHour: reading(99, ageH, null), weekly: null });
      const base = snap({ weekly: { usedPct: 50, resetsAt: inHours(100) }, fetchedAt: null });
      expect(titleAt(base, meters(0.4), NOW).primaryText).toBe("5h 1%");
      expect(titleAt(base, meters(0.6), NOW).text).toBe("wk 50%");
    });
  });
});

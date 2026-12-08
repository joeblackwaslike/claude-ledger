import { describe, expect, test } from "bun:test";
import type { QuotaSnapshot } from "../src/poller";
import { type MeterReading, menuTitle } from "../src/title";

const NOW = new Date("2026-12-01T12:00:00Z");
const HOUR = 36e5;
const inHours = (h: number) => Math.round((NOW.getTime() + h * HOUR) / 1000);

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
    const t = menuTitle(snap({ weekly: { usedPct: 38, resetsAt: inHours(100) } }));
    expect(t).toEqual({ text: "wk 62%", window: "wk", leftPct: 62, level: "normal", badge: 0 });
  });

  test("shows the window with the least left, even when the other is sooner to run out", () => {
    const t = menuTitle(
      snap({
        fiveHour: { usedPct: 68, resetsAt: inHours(1) },
        weekly: { usedPct: 83, resetsAt: inHours(100) },
      }),
    );
    expect(t.text).toBe("wk 17%");
    expect(t.window).toBe("wk");
  });

  test("shows the five-hour window when it has less left", () => {
    const t = menuTitle(
      snap({
        fiveHour: { usedPct: 90, resetsAt: inHours(3) },
        weekly: { usedPct: 50, resetsAt: inHours(100) },
      }),
    );
    expect(t.text).toBe("5h 10%");
    expect(t.level).toBe("amber");
  });

  test("on a tie the five-hour window wins", () => {
    const t = menuTitle(
      snap({
        fiveHour: { usedPct: 70, resetsAt: inHours(3) },
        weekly: { usedPct: 70, resetsAt: inHours(100) },
      }),
    );
    expect(t.text).toBe("5h 30%");
  });

  test.each([
    [75, "normal"],
    [75.1, "amber"],
    [90, "amber"],
    [90.1, "red"],
  ])("thresholds: used %p is %s", (used, level) => {
    const t = menuTitle(snap({ weekly: { usedPct: used, resetsAt: inHours(100) } }));
    expect(t.level).toBe(level as "normal");
  });

  test("shows the five-hour window when weekly is not reported", () => {
    const t = menuTitle(snap({ fiveHour: { usedPct: 62, resetsAt: inHours(3) } }));
    expect(t).toEqual({ text: "5h 38%", window: "5h", leftPct: 38, level: "normal", badge: 0 });
  });

  test("usage over 100% clamps to 0% left and red", () => {
    const t = menuTitle(snap({ weekly: { usedPct: 120, resetsAt: inHours(100) } }));
    expect(t.text).toBe("wk 0%");
    expect(t.level).toBe("red");
  });

  test("negative usage clamps to 100% left", () => {
    const t = menuTitle(snap({ weekly: { usedPct: -5, resetsAt: inHours(100) } }));
    expect(t.text).toBe("wk 100%");
    expect(t.level).toBe("normal");
  });

  test("percent rounds down for display", () => {
    const t = menuTitle(snap({ weekly: { usedPct: 62.4, resetsAt: inHours(100) } }));
    expect(t.text).toBe("wk 37%");
  });

  test("state text", () => {
    const none = { window: null, leftPct: null, level: "none" as const, badge: 0 };
    expect(menuTitle(snap({ state: "no-credentials", fetchedAt: null }))).toEqual({
      text: "Sign in",
      ...none,
    });
    expect(menuTitle(snap({ state: "expired" })).text).toBe("Sign-in expired");
    expect(menuTitle(snap({ state: "starting", fetchedAt: null })).text).toBe("…");
    expect(menuTitle(snap({ state: "rate-limited" }))).toEqual({
      text: "—",
      ...none,
    });
  });

  test("no-credentials says Sign in even when numbers remain", () => {
    const t = menuTitle(
      snap({ state: "no-credentials", weekly: { usedPct: 38, resetsAt: inHours(100) } }),
    );
    expect(t).toEqual({ text: "Sign in", window: null, leftPct: null, level: "none", badge: 0 });
  });

  test("a rate-limited snapshot with numbers still shows them", () => {
    const t = menuTitle(
      snap({ state: "rate-limited", weekly: { usedPct: 38, resetsAt: inHours(100) } }),
    );
    expect(t.text).toBe("wk 62%");
  });

  test("badge is 0 in phase 1", () => {
    expect(menuTitle(snap()).badge).toBe(0);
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
      const t = menuTitle(stale, { fiveHour: reading(99, 1, 2), weekly: null }, NOW);
      expect(t.text).toBe("5h 1%");
      expect(t.level).toBe("red");
    });

    test("the poller wins when it is fresher than the meter sample", () => {
      const fresh = snap({
        fiveHour: { usedPct: 20, resetsAt: inHours(2) },
        weekly: { usedPct: 85, resetsAt: inHours(100) },
      });
      const t = menuTitle(fresh, { fiveHour: reading(99, 1, 2), weekly: reading(10, 1, 100) }, NOW);
      expect(t.text).toBe("wk 15%");
    });

    test("a meter sample whose reset has passed is ignored", () => {
      const t = menuTitle(stale, { fiveHour: reading(99, 1, -0.5), weekly: null }, NOW);
      expect(t.text).toBe("wk 15%");
    });

    test("no meter samples behaves as before", () => {
      expect(menuTitle(stale, { fiveHour: null, weekly: null }, NOW)).toEqual(menuTitle(stale));
    });
  });
});

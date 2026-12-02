import { describe, expect, test } from "bun:test";
import { Ledger } from "../src/ledger";
import { projects, shortMeter, todayMeter, weekMeter } from "../src/popover-data";
import type { UsageRow } from "../src/types";

const NOW = new Date("2026-11-11T16:00:00Z");
const RESET_AT = Date.parse("2026-11-15T12:00:00Z") / 1000;
const FIVE_RESET_AT = Date.parse("2026-11-11T19:00:00Z") / 1000;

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
  project: "alpha",
  branch: null,
  pr: null,
  workKind: null,
  turnIndex: 0,
};

function ledgerWith(
  rows: { ts: string; input: number; project?: string | null }[],
  opts: { week?: boolean; five?: boolean } = {},
): Ledger {
  const l = new Ledger(":memory:");
  l.db.exec(
    "INSERT INTO fit_runs (ts, window_start, tpp, weighting, error, intervals, label) VALUES ('2026-11-10T00:00:00Z', NULL, 1000000, 'fresh', 0.05, 12, 'fitted')",
  );
  rows.forEach((r, i) => {
    l.upsertUsage({ ...base, dedupeKey: `k${i}`, ...r, project: r.project ?? "alpha" });
  });
  const samples = [];
  if (opts.week)
    samples.push({
      ts: "2026-11-11T15:59:00Z",
      source: "poll" as const,
      window: "7d",
      utilization: 0.27,
      resetsAt: RESET_AT,
      status: null,
    });
  if (opts.five)
    samples.push({
      ts: "2026-11-11T15:59:00Z",
      source: "poll" as const,
      window: "5h",
      utilization: 0.4,
      resetsAt: FIVE_RESET_AT,
      status: null,
    });
  l.insertMeter(samples);
  return l;
}

const noNaN = (v: unknown) => expect(JSON.stringify(v)).not.toContain("NaN");

describe("empty ledger", () => {
  const l = new Ledger(":memory:");
  test("meters report not enough data with null values", () => {
    for (const m of [weekMeter(l, NOW), todayMeter(l, NOW), shortMeter(l, NOW)]) {
      expect(m.verdict).toBe("not enough data yet");
      expect(m.percent).toBeNull();
      expect(m.allowance).toBeNull();
      expect(m.multiple).toBeNull();
      expect(m.used).toBe(0);
      noNaN(m);
    }
    expect(weekMeter(l, NOW).note).toBeNull();
  });
  test("projects is empty", () => {
    expect(projects(l, NOW, "today")).toEqual({ active: 0, rows: [] });
  });
});

describe("weekMeter", () => {
  test("derives used, allowance, meta and a projection note", () => {
    const l = ledgerWith([{ ts: "2026-11-11T12:00:00.000Z", input: 20_000_000 }], { week: true });
    const m = weekMeter(l, NOW);
    expect(m.label).toBe("Week");
    expect(m.percent).toBeCloseTo(27, 6);
    expect(m.used).toBe(20_000_000);
    expect(m.allowance).toBeCloseTo(93_000_000, 0);
    expect(m.meta[0]).toBe("20.0M / 93.0M");
    expect(m.meta[1]).toMatch(/^resets [A-Z][a-z]{2} \d{1,2} [AP]M$/);
    expect(m.projectionPercent).not.toBeNull();
    expect(m.note).toBe(`Heading for ~${Math.round(m.projectionPercent as number)}% at reset.`);
  });
  test("under target when burn is light", () => {
    const l = ledgerWith([{ ts: "2026-11-11T12:00:00.000Z", input: 1_000_000 }], { week: true });
    expect(weekMeter(l, NOW).verdict).toBe("under target");
  });
  test("over target when 6h burn projects past 100", () => {
    const l = ledgerWith([{ ts: "2026-11-11T14:00:00.000Z", input: 30_000_000 }], { week: true });
    expect(weekMeter(l, NOW).verdict).toBe("over target");
  });
});

describe("todayMeter", () => {
  test("has 24 hourly buckets and a multiple of the allowance", () => {
    const l = ledgerWith([{ ts: "2026-11-11T12:00:00.000Z", input: 5_000_000 }], { week: true });
    const m = todayMeter(l, NOW);
    expect(m.label).toBe("Today");
    expect(m.hist).toHaveLength(24);
    expect(m.hist?.reduce((a, b) => a + b.tokens, 0)).toBe(5_000_000);
    expect(m.multiple).toBeCloseTo(5_000_000 / (m.allowance as number), 9);
    expect(m.note).toBeNull();
    noNaN(m);
  });
  test("light day when little is used", () => {
    const l = ledgerWith([{ ts: "2026-11-11T12:00:00.000Z", input: 1000 }], { week: true });
    expect(todayMeter(l, NOW).verdict).toBe("light day");
  });
  test("over budget when far above allowance and the week is over target", () => {
    const l = ledgerWith([{ ts: "2026-11-11T14:00:00.000Z", input: 60_000_000 }], { week: true });
    expect(todayMeter(l, NOW).verdict).toBe("over budget");
  });
});

describe("shortMeter", () => {
  test("uses the 5h window with 20 buckets when a 5h sample exists", () => {
    const l = ledgerWith([{ ts: "2026-11-11T15:00:00.000Z", input: 2_000_000 }], {
      week: true,
      five: true,
    });
    const m = shortMeter(l, NOW);
    expect(m.label).toBe("5h");
    expect(m.hist).toHaveLength(20);
    expect(m.percent).toBeCloseTo(40, 6);
    expect(m.hist?.reduce((a, b) => a + b.tokens, 0)).toBe(2_000_000);
    noNaN(m);
  });
  const fiveSample = (ts: string, utilization: number) => ({
    ts,
    source: "poll" as const,
    window: "5h",
    utilization,
    resetsAt: FIVE_RESET_AT,
    status: null,
  });
  test("says over pace, not that the week absorbs it, when the 5h window runs above 1.2x", () => {
    const l = ledgerWith([{ ts: "2026-11-11T15:00:00.000Z", input: 2_000_000 }], { week: true });
    l.insertMeter([fiveSample("2026-11-11T15:59:00Z", 0.6)]);
    const m = shortMeter(l, NOW);
    expect(m.label).toBe("5h");
    expect(m.multiple).toBeGreaterThan(1.2);
    expect(m.verdict).toBe("over pace");
  });
  test("a 5h sample older than 15 minutes leaves the meter without a verdict", () => {
    const l = ledgerWith([{ ts: "2026-11-11T15:00:00.000Z", input: 2_000_000 }], { week: true });
    l.insertMeter([fiveSample("2026-11-11T15:40:00Z", 0.6)]);
    const m = shortMeter(l, NOW);
    expect(m.label).toBe("5h");
    expect(m.verdict).toBe("not enough data yet");
    expect(m.percent).toBeNull();
    expect(m.multiple).toBeNull();
    noNaN(m);
  });
  test("a 5h sample with an unreadable timestamp is treated as stale", () => {
    const l = ledgerWith([{ ts: "2026-11-11T15:00:00.000Z", input: 2_000_000 }], { week: true });
    l.insertMeter([fiveSample("garbage", 0.6)]);
    const m = shortMeter(l, NOW);
    expect(m.label).toBe("5h");
    expect(m.verdict).toBe("not enough data yet");
    expect(m.percent).toBeNull();
    expect(m.multiple).toBeNull();
  });
  test("falls back to the 6h view with 24 buckets", () => {
    const l = ledgerWith([{ ts: "2026-11-11T15:00:00.000Z", input: 2_000_000 }], { week: true });
    const m = shortMeter(l, NOW);
    expect(m.label).toBe("6h");
    expect(m.hist).toHaveLength(24);
    expect(m.allowance).not.toBeNull();
    noNaN(m);
  });
});

describe("projects", () => {
  const at = (h: number) => `2026-11-11T${String(h).padStart(2, "0")}:30:00.000Z`;

  test("sorts by tokens and shares sum to one", () => {
    const l = ledgerWith([
      { ts: at(10), input: 1000, project: "small" },
      { ts: at(11), input: 3000, project: "big" },
    ]);
    const p = projects(l, NOW, "today");
    expect(p.rows.map((r) => r.name)).toEqual(["big", "small"]);
    expect(p.rows[0]?.share).toBeCloseTo(0.75, 9);
    expect(p.rows[0]?.spark).toHaveLength(24);
    expect(p.active).toBe(0);
  });
  test("an empty project name counts as unattributed", () => {
    const l = ledgerWith([{ ts: at(10), input: 1000, project: "" }]);
    expect(projects(l, NOW, "today").rows.map((r) => r.name)).toEqual(["unattributed"]);
  });
  test("counts projects active in the last 2 hours", () => {
    const l = ledgerWith([
      { ts: "2026-11-11T15:10:00.000Z", input: 1000, project: "now" },
      { ts: at(9), input: 1000, project: "earlier" },
    ]);
    expect(projects(l, NOW, "today").active).toBe(1);
  });
  test("a project named tmp-tools is a real project, not a temp folder", () => {
    const l = ledgerWith([{ ts: at(10), input: 100, project: "tmp-tools" }]);
    const row = projects(l, NOW, "today").rows[0];
    expect(row).toMatchObject({ name: "tmp-tools", temp: false, color: 0 });
  });
  test("active counts the last 2 hours even when the range starts later", () => {
    const early = new Date("2026-11-11T06:00:00Z");
    const l = ledgerWith([{ ts: "2026-11-11T04:30:00.000Z", input: 1000, project: "night" }]);
    const p = projects(l, early, "today");
    expect(p.rows).toEqual([]);
    expect(p.active).toBe(1);
  });
  test("usage with no project becomes one uncolored unattributed row that completes the total", () => {
    const l = ledgerWith([{ ts: at(10), input: 3000, project: "named" }]);
    l.upsertUsage({ ...base, dedupeKey: "n1", ts: at(11), input: 1000, project: null });
    l.upsertUsage({ ...base, dedupeKey: "n2", ts: at(12), input: 4000, project: null });
    const p = projects(l, NOW, "today");
    expect(p.rows.map((r) => r.name)).toEqual(["unattributed", "named"]);
    expect(p.rows[0]).toMatchObject({ color: null, tokens: 5000, temp: false });
    expect(p.rows.reduce((sum, r) => sum + r.share, 0)).toBeCloseTo(1, 9);
  });
  test("collapses temp folders into one row without a color", () => {
    const ulid = (n: number) => `01HZX3K9M2Q7R8S5T6V4W1Y0A${n}`;
    const l = ledgerWith([
      { ts: at(10), input: 100, project: ulid(1) },
      { ts: at(11), input: 100, project: ulid(2) },
      { ts: at(12), input: 100, project: ulid(3) },
      { ts: at(12), input: 50, project: "real" },
    ]);
    const rows = projects(l, NOW, "today").rows;
    const temp = rows.find((r) => r.temp);
    expect(temp).toMatchObject({ name: "temp folders (3)", color: null, tokens: 300, count: 3 });
    expect(rows.filter((r) => r.temp)).toHaveLength(1);
    expect(rows.find((r) => r.name === "real")?.color).toBe(0);
  });
  test("a project keeps its color after another overtakes it", () => {
    const l = ledgerWith([
      { ts: at(10), input: 1000, project: "first" },
      { ts: at(11), input: 10, project: "second" },
    ]);
    const colors = () =>
      Object.fromEntries(projects(l, NOW, "today").rows.map((r) => [r.name, r.color]));
    expect(colors()).toEqual({ first: 0, second: 1 });
    l.upsertUsage({ ...base, dedupeKey: "boost", ts: at(12), input: 9000, project: "second" });
    expect(colors()).toEqual({ first: 0, second: 1 });
    expect(projects(l, NOW, "today").rows[0]?.name).toBe("second");
  });
  test("a color frees up for a new project once an old one is absent from the rows", () => {
    const l = ledgerWith(
      ["a", "b", "c", "d", "e", "f"].map((p, i) => ({
        ts: `2026-11-10T${String(i + 6).padStart(2, "0")}:30:00.000Z`,
        input: 100,
        project: p,
      })),
    );
    const yesterday = new Date("2026-11-10T20:00:00Z");
    projects(l, yesterday, "today");
    l.upsertUsage({ ...base, dedupeKey: "new", ts: at(10), input: 100, project: "newcomer" });
    const rows = projects(l, NOW, "today").rows;
    expect(rows.map((r) => r.name)).toEqual(["newcomer"]);
    expect(rows[0]?.color).toBe(0);
  });
  test("no two projects in one row set share a color", () => {
    const l = ledgerWith(
      ["a", "b", "c", "d", "e", "f", "g", "h"].map((p, i) => ({
        ts: `2026-11-11T${String(i + 6).padStart(2, "0")}:30:00.000Z`,
        input: 100,
        project: p,
      })),
    );
    const colors = projects(l, NOW, "today")
      .rows.map((r) => r.color)
      .filter((c): c is number => c !== null);
    expect(new Set(colors).size).toBe(colors.length);
    expect(colors).toHaveLength(6);
  });
  test("the seventh project gets a null color", () => {
    const l = ledgerWith(
      ["a", "b", "c", "d", "e", "f", "g"].map((p, i) => ({
        ts: `2026-11-11T${String(i + 6).padStart(2, "0")}:30:00.000Z`,
        input: 100,
        project: p,
      })),
    );
    const byName = Object.fromEntries(projects(l, NOW, "today").rows.map((r) => [r.name, r.color]));
    expect(byName.f).toBe(5);
    expect(byName.g).toBeNull();
  });
});

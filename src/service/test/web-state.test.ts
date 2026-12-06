import { describe, expect, test } from "bun:test";
import type { StartupRow } from "../src/startup/list";
import { focusSelector } from "../web/src/focus";
import { esc, int, k, pct } from "../web/src/format";
import { parseRange, shift } from "../web/src/range";
import { applyFilters, decodeHash, encodeHash, rowKey, type ViewState } from "../web/src/state";

const row = (over: Partial<StartupRow>): StartupRow => ({
  sessionId: "s",
  agentId: null,
  agentType: null,
  parentSessionId: null,
  project: "p",
  ts: "2026-12-01T10:00:00.000Z",
  model: "m",
  startup: 1000,
  cacheWrite: 900,
  input: 100,
  cacheReadShare: 0.5,
  output: 10,
  turns: 3,
  status: "ok",
  spike: null,
  ...over,
});

const base = (over: Partial<ViewState> = {}): ViewState => ({
  tab: "startup",
  from: null,
  to: null,
  moving: true,
  project: null,
  kind: "session",
  sort: "tokens",
  filters: {},
  sel: null,
  ...over,
});

describe("view state hash", () => {
  test("hash round-trips every field", () => {
    const s = base({
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-02T00:00:00.000Z",
      moving: false,
      project: "(no project)",
      kind: "subagent",
      sort: "time",
      filters: {
        startup: { min: 1000, max: 90000 },
        cacheWrite: { min: 5 },
        input: { max: 7 },
        output: { min: 0, max: 0 },
        turns: { min: 2 },
      },
      sel: "abc/def",
    });
    expect(decodeHash(encodeHash(s))).toEqual(s);
    expect(decodeHash(`#${encodeHash(s)}`)).toEqual(s);
    expect(decodeHash(encodeHash(base()))).toEqual(base());
  });

  test("bad hash falls back to defaults", () => {
    for (const bad of [
      "",
      "%%%",
      "kind=weird&sort=up&from=nope&to=2026-12-02T00:00:00.000Z&startup=abc&turns=5-1x&tab=x",
    ])
      expect(decodeHash(bad)).toEqual(base());
  });

  test("a moving range keeps its resolved bounds out of the hash", () => {
    const s = base({
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-02T00:00:00.000Z",
      sel: "abc",
    });
    expect(encodeHash(s)).toBe("sel=abc");
    expect(decodeHash(encodeHash(s))).toEqual(base({ sel: "abc" }));
  });

  test("an old hash with fixed bounds still parses as a fixed range", () => {
    expect(decodeHash("from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z&sel=x")).toEqual(
      base({
        from: "2026-12-01T00:00:00.000Z",
        to: "2026-12-02T00:00:00.000Z",
        moving: false,
        sel: "x",
      }),
    );
  });

  test("a project name with separators survives", () => {
    const s = base({ project: "/a b&c=d#e", sel: "x/y" });
    expect(decodeHash(encodeHash(s))).toEqual(s);
  });
});

describe("filter bounds in the hash", () => {
  const hashOf = (b: { min?: number; max?: number }) =>
    new URLSearchParams(encodeHash(base({ filters: { startup: b } }))).get("startup");

  test("tiny values encode without an exponent and survive a round trip", () => {
    expect(hashOf({ min: 1e-7 })).toBe("0.0000001-");
    const s = base({ filters: { startup: { min: 1e-7, max: 0.5 } } });
    expect(decodeHash(encodeHash(s))).toEqual(s);
  });

  test("huge values encode without an exponent", () => {
    expect(hashOf({ max: 1e30 })).toBe(`-${Number.MAX_SAFE_INTEGER}`);
  });

  test("negative values clamp to zero instead of being dropped on decode", () => {
    expect(hashOf({ min: -5, max: 9 })).toBe("0-9");
    expect(decodeHash(encodeHash(base({ filters: { turns: { min: -5 } } }))).filters).toEqual({
      turns: { min: 0 },
    });
  });
});

describe("focusSelector", () => {
  const probe = (dataset: Record<string, string>, matches: string[] = []) => ({
    dataset,
    matches: (sel: string) => matches.includes(sel),
  });

  test("identifies controls by their data attributes", () => {
    expect(focusSelector(probe({ key: "a/b" }))).toBe('[data-key="a/b"]');
    expect(focusSelector(probe({ pop: "range" }))).toBe('[data-pop="range"]');
    expect(focusSelector(probe({ kind: "subagent" }))).toBe('[data-kind="subagent"]');
    expect(focusSelector(probe({ sort: "time" }))).toBe('[data-sort="time"]');
    expect(focusSelector(probe({ shift: "-1" }))).toBe('[data-shift="-1"]');
    expect(focusSelector(probe({ preset: "6h" }))).toBe('[data-preset="6h"]');
    expect(focusSelector(probe({ col: "turns", end: "max" }))).toBe(
      '[data-col="turns"][data-end="max"]',
    );
  });

  test("falls back to the range input and project select, and ignores the rest", () => {
    expect(focusSelector(probe({}, [".range-in"]))).toBe(".range-in");
    expect(focusSelector(probe({}, [".project"]))).toBe(".project");
    expect(focusSelector(probe({}))).toBeNull();
  });

  test("escapes quotes in a key so the selector stays valid", () => {
    expect(focusSelector(probe({ key: 'a"b\\c' }))).toBe('[data-key="a\\"b\\\\c"]');
  });
});

describe("applyFilters", () => {
  test("filters drop null values and sort nulls last", () => {
    const rows = [
      row({ sessionId: "a", startup: 500 }),
      row({ sessionId: "b", startup: null }),
      row({ sessionId: "c", startup: 900 }),
    ];
    expect(applyFilters(rows, base()).map((r) => r.sessionId)).toEqual(["c", "a", "b"]);
    const f = base({ filters: { startup: { min: 600 } } });
    expect(applyFilters(rows, f).map((r) => r.sessionId)).toEqual(["c"]);
    const g = base({ filters: { turns: { max: 2 } } });
    expect(applyFilters([row({ turns: 3 }), row({ turns: 2, sessionId: "t" })], g)).toHaveLength(1);
  });

  test("time sort puts the newest first and keeps the input unchanged", () => {
    const rows = [
      row({ sessionId: "old", ts: "2026-12-01T01:00:00.000Z" }),
      row({ sessionId: "new", ts: "2026-12-01T02:00:00.000Z" }),
    ];
    expect(applyFilters(rows, base({ sort: "time" })).map((r) => r.sessionId)).toEqual([
      "new",
      "old",
    ]);
    expect(rows[0]?.sessionId).toBe("old");
  });

  test("rowKey joins session and agent", () => {
    expect(rowKey(row({ sessionId: "a" }))).toBe("a");
    expect(rowKey(row({ sessionId: "a", agentId: "g" }))).toBe("a/g");
  });
});

describe("parseRange", () => {
  const now = new Date(2026, 11, 5, 15, 30).getTime();
  const H = 3600e3;

  test("parseRange reads 3h, yesterday and Nov 12 9am - 5pm", () => {
    expect(parseRange("3h", now)).toEqual([now - 3 * H, now]);
    expect(parseRange("Past 30 minutes", now)).toEqual([now - 0.5 * H, now]);
    expect(parseRange("yesterday", now)).toEqual([
      new Date(2026, 11, 4).getTime(),
      new Date(2026, 11, 5).getTime(),
    ]);
    expect(parseRange("Nov 12 9am - 5pm", now)).toEqual([
      new Date(2026, 10, 12, 9).getTime(),
      new Date(2026, 10, 12, 17).getTime(),
    ]);
    expect(parseRange("this week", now)).toEqual([new Date(2026, 10, 30).getTime(), now]);
    expect(parseRange("garbage", now)).toBeNull();
    expect(parseRange("", now)).toBeNull();
    expect(parseRange("Nov 12 5pm - 9am", now)).toBeNull();
  });

  test("shift moves a range by its own length", () => {
    expect(shift([1000, 4000], -1)).toEqual([-2000, 1000]);
    expect(shift([1000, 4000], 1)).toEqual([4000, 7000]);
  });
});

describe("format", () => {
  test("esc escapes the five HTML-significant characters once each", () => {
    expect(esc(`<a href="x" title='y'>&amp;</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;amp;&lt;/a&gt;",
    );
  });

  test("int formats thousands and null as a dash", () => {
    expect(int(83455)).toBe("83,455");
    expect(int(0)).toBe("0");
    expect(int(null)).toBe("—");
  });

  test("k and pct abbreviate", () => {
    expect(k(23281)).toBe("23.3K");
    expect(k(512)).toBe("512");
    expect(k(null)).toBe("—");
    expect(pct(0.456)).toBe("46%");
    expect(pct(null)).toBe("—");
  });
});

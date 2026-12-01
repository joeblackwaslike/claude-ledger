import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import { assignColors } from "../src/project-colors";
import type { UsageRow } from "../src/types";

const NOW = new Date("2026-11-11T16:00:00Z");
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

const base: UsageRow = {
  source: "transcript",
  dedupeKey: "k0",
  ts: "2026-11-11T10:00:00.000Z",
  input: 1,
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

const use = (l: Ledger, project: string, hour: number) =>
  l.upsertUsage({
    ...base,
    dedupeKey: `${project}-${hour}`,
    project,
    ts: `2026-11-11T${String(hour).padStart(2, "0")}:00:00.000Z`,
  });

describe("assignColors", () => {
  test("orders first assignments by each project's global first usage", () => {
    const l = new Ledger(":memory:");
    use(l, "late", 9);
    use(l, "early", 3);
    use(l, "mid", 6);
    const colors = assignColors(l, ["late", "early", "mid"], NOW);
    expect([...colors]).toEqual([
      ["late", 2],
      ["early", 0],
      ["mid", 1],
    ]);
  });

  test("reuses the index of the least recently seen project that is absent from the rows", () => {
    const l = new Ledger(":memory:");
    const six = ["a", "b", "c", "d", "e", "f"];
    six.forEach((p, i) => {
      use(l, p, i);
    });
    assignColors(l, six, NOW);
    assignColors(l, ["b", "c", "d", "e", "f"], later(10));
    use(l, "g", 12);
    const colors = assignColors(l, ["b", "g"], later(20));
    expect(colors.get("g")).toBe(0);
    expect(colors.get("b")).toBe(1);
    expect(assignColors(l, ["a"], later(30)).get("a")).toBe(2);
  });

  test("a project in the current rows is never evicted, so a seventh gets null", () => {
    const l = new Ledger(":memory:");
    const seven = ["a", "b", "c", "d", "e", "f", "g"];
    seven.forEach((p, i) => {
      use(l, p, i);
    });
    const colors = assignColors(l, seven, NOW);
    expect(colors.get("g")).toBeNull();
    const taken = [...colors.values()].filter((v): v is number => v !== null);
    expect(new Set(taken).size).toBe(taken.length);
  });

  test("a project keeps its color across a fresh Ledger handle on the same file", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ql-colors-")), "l.db");
    const first = new Ledger(path);
    use(first, "one", 1);
    use(first, "two", 2);
    const before = assignColors(first, ["one", "two"], NOW);
    first.db.close();
    const after = assignColors(new Ledger(path), ["two", "one"], later(5));
    expect(after.get("one")).toBe(before.get("one") as number);
    expect(after.get("two")).toBe(before.get("two") as number);
  });

  test("migrates a project_colors table that predates last_seen", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ql-colors-")), "l.db");
    const old = new Ledger(path);
    old.db.exec("ALTER TABLE project_colors DROP COLUMN last_seen");
    old.db.exec("INSERT INTO project_colors (project, idx) VALUES ('legacy', 3)");
    old.db.close();
    const l = new Ledger(path);
    expect(assignColors(l, ["legacy"], NOW).get("legacy")).toBe(3);
  });
});

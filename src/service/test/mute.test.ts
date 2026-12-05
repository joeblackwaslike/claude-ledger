import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Condition, reconcileAlerts } from "../src/alerts";
import { Ledger } from "../src/ledger";
import { mutedUntil, pauseFor, resumeAlerts } from "../src/mute";

const MIN = 60_000;
const NOW = new Date("2026-12-01T12:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const cond: Condition = { kind: "pace", key: "7d", detail: { projection: 1.2 } };

describe("alert mute", () => {
  test("a 15 minute pause suppresses the notifier but still updates rows, then notifies after expiry", () => {
    const l = new Ledger(":memory:");
    const sent: string[] = [];
    const notify = (t: string) => void sent.push(t);
    pauseFor(l, NOW, { minutes: 15 });
    reconcileAlerts(l, [cond], NOW, notify);
    reconcileAlerts(l, [{ ...cond, detail: { projection: 1.5 } }], at(5 * MIN), notify);
    expect(sent).toEqual([]);
    const row = l.db.query("SELECT detail, last_ts AS lastTs FROM alerts").get() as {
      detail: string;
      lastTs: string;
    };
    expect(JSON.parse(row.detail)).toEqual({ projection: 1.5 });
    expect(row.lastTs).toBe(at(5 * MIN).toISOString());
    reconcileAlerts(l, [{ ...cond, kind: "five_hour", key: "5h" }], at(16 * MIN), notify);
    expect(sent).toHaveLength(1);
  });

  test("forever survives a new Ledger on the same file", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ql-mute-")), "l.db");
    pauseFor(new Ledger(path), NOW, { forever: true });
    expect(mutedUntil(new Ledger(path), at(400 * 24 * 60 * MIN))).toBe("forever");
  });

  test("resume clears the pause", () => {
    const l = new Ledger(":memory:");
    pauseFor(l, NOW, { minutes: 60 });
    expect(mutedUntil(l, NOW)).toBe(at(60 * MIN).toISOString());
    resumeAlerts(l);
    expect(mutedUntil(l, NOW)).toBeNull();
  });

  test("an expired pause reads as null", () => {
    const l = new Ledger(":memory:");
    pauseFor(l, NOW, { minutes: 15 });
    expect(mutedUntil(l, at(16 * MIN))).toBeNull();
  });

  test("pauseFor rejects durations outside the allowed set", () => {
    const l = new Ledger(":memory:");
    expect(() => pauseFor(l, NOW, { minutes: 7 })).toThrow();
  });
});

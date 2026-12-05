import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import { importStatuslineInbox } from "../src/meter";

const TS = "2026-11-11T06:30:34Z";
const newLedger = () => new Ledger(join(mkdtempSync(join(tmpdir(), "ql-")), "l.db"));
const meterRows = (l: Ledger) =>
  l.db.query("SELECT * FROM meter_samples ORDER BY window").all() as Record<string, unknown>[];

describe("importStatuslineInbox", () => {
  const line = (rl: unknown) =>
    `${JSON.stringify({ ts: TS, source: "statusline", session: "s", model: "m", rate_limits: rl })}\n`;
  test("converts, is offset-resumable, ignores null", () => {
    const l = newLedger();
    const p = join(mkdtempSync(join(tmpdir(), "ql-")), "statusline.jsonl");
    writeFileSync(
      p,
      line({
        five_hour: { used_percentage: 31, resets_at: 9 },
        seven_day: { used_percentage: 5, resets_at: 10 },
      }) + line(null),
    );
    expect(importStatuslineInbox(l, p)).toBe(2);
    expect(importStatuslineInbox(l, p)).toBe(0);
    appendFileSync(
      p,
      line({ five_hour: { used_percentage: 40, resets_at: 9 } }).replace(
        TS,
        "2026-11-11T07:00:00Z",
      ),
    );
    expect(importStatuslineInbox(l, p)).toBe(1);
    const rows = meterRows(l);
    expect(rows.find((r) => r.window === "7d")).toMatchObject({
      source: "statusline",
      utilization: 0.05,
      resets_at: 10,
    });
    expect(rows.filter((r) => r.window === "5h")).toHaveLength(2);
  });
  test("missing file returns 0", () => {
    expect(importStatuslineInbox(newLedger(), "/nonexistent/x.jsonl")).toBe(0);
  });
});

describe("importStatuslineInbox robustness", () => {
  const good = (ts: string) =>
    `${JSON.stringify({ ts, rate_limits: { seven_day: { used_percentage: 5, resets_at: 1 } } })}\n`;
  const tmpFile = () => join(mkdtempSync(join(tmpdir(), "ql-")), "s.jsonl");
  test("null, number and garbled lines are skipped and offset advances", () => {
    const l = newLedger();
    const p = tmpFile();
    writeFileSync(
      p,
      `${good("2026-11-11T01:00:00Z")}null\n42\n"str"\n{garbled\n${good("2026-11-11T02:00:00Z")}`,
    );
    expect(importStatuslineInbox(l, p)).toBe(2);
    expect(importStatuslineInbox(l, p)).toBe(0);
    expect(l.getOffset(p)?.offset).toBe(readFileSync(p).length);
  });
  test("shrunk file restarts from 0", () => {
    const l = newLedger();
    const p = tmpFile();
    writeFileSync(p, good("2026-11-11T01:00:00Z") + good("2026-11-11T02:00:00Z"));
    expect(importStatuslineInbox(l, p)).toBe(2);
    writeFileSync(p, good("2026-11-11T03:00:00Z"));
    expect(importStatuslineInbox(l, p)).toBe(1);
  });
});

import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importLegacy } from "../bin/import-legacy";
import { Ledger } from "../src/ledger";

const h = {
  "7d-utilization": "0.42",
  "7d-reset": "1794337200",
  "7d-status": "allowed",
  "5h-utilization": "0.1",
  "5h-reset": "1794300000",
  "5h-status": "allowed",
  status: "allowed",
  reset: "1794300000",
  "representative-claim": "five_hour",
};

test("imports 200 lines with headers, skips the rest, is idempotent, never writes the meter file", () => {
  const dir = mkdtempSync(join(tmpdir(), "legacy-"));
  const meter = join(dir, "meter.jsonl");
  const lines = [
    { ts: "2026-11-10T18:53:21Z", source: "meter", "7d_utilization": 0.99, "5h": null },
    { ts: "2026-11-11T07:15:43Z", source: "meter", http: "HTTP/2 200 ", h },
    { ts: "2026-11-11T07:20:43Z", source: "meter", http: "none" },
    { ts: "2026-11-11T07:21:43Z", source: "meter", http: "HTTP/2 429 ", h },
    { ts: "2026-11-11T07:22:43Z", source: "meter", http: "HTTP/2 200 ", error: "boom", h },
  ];
  writeFileSync(meter, `${lines.map((l) => JSON.stringify(l)).join("\n")}\nnot json\n`);
  const before = readFileSync(meter, "utf8");
  const mtime = statSync(meter).mtimeMs;
  const ledger = new Ledger(join(dir, "l.db"));
  expect(importLegacy(ledger, meter)).toEqual({ imported: 1, skipped: 5 });
  expect(importLegacy(ledger, meter)).toEqual({ imported: 1, skipped: 5 });
  const ws = ledger.db
    .query("SELECT window, utilization, resets_at, ts FROM meter_samples ORDER BY window")
    .all();
  expect(ws).toEqual([
    { window: "5h", utilization: 0.1, resets_at: 1794300000, ts: "2026-11-11T07:15:43Z" },
    { window: "7d", utilization: 0.42, resets_at: 1794337200, ts: "2026-11-11T07:15:43Z" },
    { window: "overall", utilization: null, resets_at: 1794300000, ts: "2026-11-11T07:15:43Z" },
  ]);
  expect(ledger.db.query("SELECT key, value FROM meter_extra").all()).toEqual([
    { key: "representative-claim", value: "five_hour" },
  ]);
  expect(readFileSync(meter, "utf8")).toBe(before);
  expect(statSync(meter).mtimeMs).toBe(mtime);
});

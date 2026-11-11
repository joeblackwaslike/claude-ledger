import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import { parseHeaderEntries } from "../src/meter";

const PREFIX = "anthropic-ratelimit-unified-";

type LegacyLine = { ts?: unknown; http?: unknown; error?: unknown; h?: unknown };

export function importLegacy(
  ledger: Ledger,
  meterPath: string,
): { imported: number; skipped: number } {
  let imported = 0;
  let skipped = 0;
  for (const text of readFileSync(meterPath, "utf8").split("\n")) {
    if (!text.trim()) continue;
    let rec: LegacyLine;
    try {
      rec = JSON.parse(text) as LegacyLine;
    } catch {
      skipped++;
      continue;
    }
    const ok =
      typeof rec.ts === "string" &&
      typeof rec.http === "string" &&
      rec.http.includes(" 200") &&
      rec.error === undefined &&
      typeof rec.h === "object" &&
      rec.h !== null;
    if (!ok) {
      skipped++;
      continue;
    }
    const raw = Object.entries(rec.h as Record<string, unknown>)
      .map(([k, v]) => `${PREFIX}${k}: ${String(v)}`)
      .join("\n");
    const { rows, extras } = parseHeaderEntries(raw);
    const meter = rows(rec.ts as string);
    if (meter.length) ledger.insertMeter(meter);
    if (Object.keys(extras).length) ledger.insertMeterExtra(rec.ts as string, extras);
    imported++;
  }
  return { imported, skipped };
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? (process.argv[i + 1] as string) : fallback;
}

if (import.meta.main) {
  const ql = join(homedir(), ".claude", "quota-ledger");
  const ledger = new Ledger(arg("--db", join(ql, "ledger.db")));
  const r = importLegacy(ledger, arg("--meter", join(ql, "meter.jsonl")));
  console.log(`imported ${r.imported}, skipped ${r.skipped}`);
  ledger.db.close();
}

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import type { MeterRow } from "../src/types";

const PREFIX = "anthropic-ratelimit-unified-";

const num = (v: string | undefined): number | null => {
  if (v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function parseHeaderEntries(raw: string): {
  rows: (ts: string) => MeterRow[];
  extras: Record<string, string>;
} {
  const all: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    if (k.startsWith(PREFIX)) all[k.slice(PREFIX.length)] = line.slice(i + 1).trim();
  }
  const windows = Object.keys(all)
    .filter((k) => k.endsWith("-utilization"))
    .map((k) => k.slice(0, -"-utilization".length));
  const used = new Set<string>();
  for (const w of windows)
    for (const s of ["utilization", "reset", "status"]) used.add(`${w}-${s}`);
  const hasOverall = "status" in all || "reset" in all;
  if (hasOverall) {
    used.add("status");
    used.add("reset");
  }
  const extras = Object.fromEntries(Object.entries(all).filter(([k]) => !used.has(k)));
  const rows = (ts: string): MeterRow[] => {
    const out: MeterRow[] = windows.map((w) => ({
      ts,
      source: "poll",
      window: w,
      utilization: num(all[`${w}-utilization`]),
      resetsAt: num(all[`${w}-reset`]),
      status: all[`${w}-status`] ?? null,
    }));
    if (hasOverall)
      out.push({
        ts,
        source: "poll",
        window: "overall",
        utilization: null,
        resetsAt: num(all.reset),
        status: all.status ?? null,
      });
    return out;
  };
  return { rows, extras };
}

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

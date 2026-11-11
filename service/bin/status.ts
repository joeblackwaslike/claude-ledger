import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { defaultConfig } from "../src/main";

type Db = { db: Database };

export function formatStatus(ledger: Db, now: number, dbPath: string): string {
  const q = <T>(sql: string): T[] => ledger.db.query(sql).all() as T[];
  const lines: string[] = [];

  lines.push("meter (last sample per window)");
  const meter = q<{ window: string; source: string; ts: string; utilization: number | null }>(
    `SELECT window, source, ts, utilization FROM meter_samples m
     WHERE ts = (SELECT max(ts) FROM meter_samples WHERE window = m.window)
     GROUP BY window ORDER BY window LIMIT 20`,
  );
  if (!meter.length) lines.push("  (none)");
  for (const m of meter) {
    const age = Math.round((now - Date.parse(m.ts)) / 1000);
    lines.push(`  ${m.window}  ${m.utilization ?? "-"}  ${m.source}  age ${age}s`);
  }

  lines.push("usage rows by source");
  const sources = q<{ source: string; n: number }>(
    "SELECT source, count(*) AS n FROM usage GROUP BY source ORDER BY source LIMIT 20",
  );
  if (!sources.length) lines.push("  (none)");
  for (const s of sources) lines.push(`  ${s.source.padEnd(14)} ${s.n}`);

  lines.push("unknown shapes");
  const unknown = q<{ shape: string; count: number }>(
    "SELECT shape, count FROM unknown_shapes ORDER BY count DESC LIMIT 10",
  );
  for (const u of unknown) lines.push(`  ${u.shape.padEnd(14)} ${u.count}`);
  const extra = q<{ n: number }>("SELECT count(*) AS n FROM meter_extra")[0]?.n ?? 0;
  lines.push(`  ${"meter_extra".padEnd(14)} ${extra}`);

  const newest = q<{ ts: string | null }>("SELECT max(ts) AS ts FROM usage")[0]?.ts;
  const lag = newest ? Math.round((now - Date.parse(newest)) / 1000) : null;
  lines.push(`ingest lag: ${lag === null ? "n/a" : `${lag}s`}`);

  let size = "?";
  try {
    size = `${(statSync(dbPath).size / 1048576).toFixed(1)} MB`;
  } catch {}
  lines.push(`db: ${dbPath} (${size})`);
  return lines.join("\n");
}

if (import.meta.main) {
  const path = defaultConfig().ledgerPath;
  const db = new Database(path, { readonly: true });
  console.log(formatStatus({ db }, Date.now(), path));
  db.close();
}

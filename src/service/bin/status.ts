import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { defaultConfig } from "../src/main";

type Db = { db: Database };

export function formatStatus(ledger: Db, now: number, dbPath: string): string {
  const q = <T>(sql: string): T[] => ledger.db.query(sql).all() as T[];
  const has = (table: string): boolean =>
    q<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='${table}'`)[0]
      ?.n === 1;
  const lines: string[] = [];

  lines.push("meter (last sample per window)");
  const meter = q<{ window: string; source: string; ts: string; utilization: number | null }>(
    `SELECT window, source, max(ts) AS ts, utilization FROM meter_samples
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

  const fit = has("fit_runs")
    ? q<{ tpp: number | null; label: string | null; error: number | null; weighting: string | null }>(
        "SELECT tpp, label, error, weighting FROM fit_runs ORDER BY ts DESC LIMIT 1",
      )[0]
    : undefined;
  lines.push(
    !has("fit_runs")
      ? "fit: (not created yet)"
      : fit
      ? `fit: tpp ${fit.tpp ?? "-"} ${fit.label ?? "-"} error ${fit.error ?? "-"} ${fit.weighting ?? "-"}`
      : "fit: (none)",
  );
  const alertsExist = has("alerts");
  const alerts = alertsExist
    ? q<{ kind: string; key: string; first_ts: string }>(
        "SELECT kind, key, first_ts FROM alerts WHERE state = 'active' ORDER BY id LIMIT 20",
      )
    : [];
  lines.push(alerts.length ? "alerts:" : alertsExist ? "alerts: (none)" : "alerts: (not created yet)");
  for (const a of alerts) lines.push(`  ${a.kind.padEnd(14)} ${a.key}  ${a.first_ts}`);

  const newest = q<{ ts: string | null }>("SELECT max(ts) AS ts FROM usage WHERE source = 'transcript'")[0]?.ts;
  const lag = newest ? Math.round((now - Date.parse(newest)) / 1000) : null;
  lines.push(`ingest lag: ${lag === null ? "n/a" : `${lag}s`}`);

  let size = "?";
  try {
    size = `${(statSync(dbPath).size / 1048576).toFixed(1)} MB`;
  } catch {}
  lines.push(`db: ${dbPath} (${size})`);
  return lines.join("\n");
}

export function statusMain(path: string, now: number): { text: string; code: number } {
  if (!existsSync(path)) return { text: `no ledger at ${path}`, code: 1 };
  const db = new Database(path, { readonly: true });
  try {
    return { text: formatStatus({ db }, now, path), code: 0 };
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const r = statusMain(defaultConfig().ledgerPath, Date.now());
  console.log(r.text);
  process.exit(r.code);
}

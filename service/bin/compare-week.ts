import { Database } from "bun:sqlite";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";

const REPO = resolve(import.meta.dir, "../../..");
const DAY_MS = 86_400_000;

type Totals = {
  input: number | null;
  output: number | null;
  cacheWrite: number | null;
  cacheRead: number | null;
  core: number;
};

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
}

const start = process.argv[2];
if (!start || !/^\d{4}-\d{2}-\d{2}$/.test(start)) {
  console.error(
    "usage: bun bin/compare-week.ts <YYYY-MM-DD> --db <ledger.db> [--root dir] [--skip-ingest]",
  );
  process.exit(2);
}
const dbPath = arg("--db");
if (!dbPath) {
  console.error("--db is required");
  process.exit(2);
}
if (resolve(dbPath).startsWith(join(homedir(), ".claude/quota-ledger"))) {
  console.error("--db must be a scratch path, not the live ledger under ~/.claude/quota-ledger");
  process.exit(2);
}
const root = arg("--root") ?? join(homedir(), ".claude/projects");
const startMs = Date.parse(`${start}T00:00:00Z`);
const endDay = new Date(startMs + 6 * DAY_MS).toISOString().slice(0, 10);
const endExclusive = new Date(startMs + 7 * DAY_MS).toISOString().slice(0, 10);
const mtimeFloor = startMs - DAY_MS;

function candidateFiles(): string[] {
  return (readdirSync(root, { recursive: true }) as string[])
    .filter((p) => p.endsWith(".jsonl"))
    .map((p) => ({ f: join(root, p), m: statSync(join(root, p)).mtimeMs }))
    .filter((x) => x.m >= mtimeFloor)
    .sort((a, b) => b.m - a.m)
    .map((x) => x.f);
}

const ledger = new Ledger(dbPath);
if (!process.argv.includes("--skip-ingest")) {
  const files = candidateFiles();
  const opts = { prLookup: async () => null };
  let i = 0;
  for (const f of files) {
    await ingestFile(ledger, f, opts);
    if (++i % 200 === 0) console.error(`ingested ${i}/${files.length}`);
  }
  console.error(`ingested ${files.length} files`);
}

const row = ledger.db
  .query(
    `SELECT sum(input) AS input, sum(output) AS output,
            sum(coalesce(cache_write_5m,0) + coalesce(cache_write_1h,0)) AS cw, sum(cache_read) AS cr, count(*) AS n
     FROM usage WHERE source = 'transcript' AND ts >= ? AND ts < ?`,
  )
  .get(`${start}T00:00:00`, `${endExclusive}T00:00:00`) as {
  input: number;
  output: number;
  cw: number;
  cr: number;
  n: number;
};
const mine: Totals = {
  input: row.input,
  output: row.output,
  cacheWrite: row.cw,
  cacheRead: row.cr,
  core: row.input + row.output + row.cw,
};
const unknown = ledger.db.query("SELECT shape, count FROM unknown_shapes").all();

function runBurn(): Totals {
  const r = Bun.spawnSync(
    ["bash", join(REPO, "scripts/quota-burn-report.sh"), "--days", "7", "--json"],
    { env: { ...process.env, QUOTA_TODAY: endDay, CLAUDE_PROJECTS_DIR: root } },
  );
  if (r.exitCode !== 0) {
    throw new Error(`quota-burn-report.sh exited ${r.exitCode}: ${r.stderr.toString().slice(0, 500)}`);
  }
  const json = JSON.parse(r.stdout.toString()) as { days: { day: string; total: number }[] };
  const core = json.days
    .filter((d) => d.day >= start && d.day <= endDay)
    .reduce((n, d) => n + d.total, 0);
  return { input: null, output: null, cacheWrite: null, cacheRead: null, core };
}

function skippedByBurnPrefilter(): number {
  const cutoff = Date.now() - 8 * DAY_MS;
  const days = Array.from({ length: 7 }, (_, i) =>
    new Date(startMs + i * DAY_MS).toISOString().slice(0, 10),
  );
  const marker = new RegExp(`"timestamp":"(${days.join("|")})`);
  return candidateFiles().filter(
    (f) => statSync(f).mtimeMs < cutoff && marker.test(readFileSync(f, "utf8")),
  ).length;
}

function runPython(): Totals {
  const out = `${dbPath}.py.sqlite`;
  const r = Bun.spawnSync([
    "python3",
    join(REPO, "docs/postmortems/evidence/token-ledger/ledger.py"),
    new Date(mtimeFloor).toISOString().slice(0, 10),
    out,
  ]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  const py = new Database(out, { readonly: true });
  const t = py
    .query(
      `SELECT sum(inp) AS i, sum(out) AS o, sum(cw5 + cw1h) AS cw, sum(cr) AS cr
       FROM msgs WHERE substr(ts,1,10) >= ? AND substr(ts,1,10) <= ?`,
    )
    .get(start, endDay) as { i: number; o: number; cw: number; cr: number };
  return { input: t.i, output: t.o, cacheWrite: t.cw, cacheRead: t.cr, core: t.i + t.o + t.cw };
}

const burn = runBurn();
const py = runPython();
const pct = (a: number | null, b: number | null) =>
  a === null || b === null || b === 0 ? "n/a" : `${(((a - b) / b) * 100).toFixed(3)}%`;
const fmt = (n: number | null) => (n === null ? "n/a" : n.toLocaleString("en-US"));

console.log(`window ${start}..${endDay} UTC, ledger rows ${row.n}`);
for (const k of ["input", "output", "cacheWrite", "cacheRead", "core"] as const) {
  console.log(
    `${k.padEnd(10)} ledger=${fmt(mine[k])} burn=${fmt(burn[k])} py=${fmt(py[k])}  ledger/burn=${pct(mine[k], burn[k])} ledger/py=${pct(mine[k], py[k])} burn/py=${pct(burn[k], py[k])}`,
  );
}
console.log("burn input/output/cache columns are n/a: quota-burn-report.sh --json exposes only per-day input + cache_creation + output totals");
console.log(`files skipped by burn-report's -mtime pre-filter that hold in-window messages: ${skippedByBurnPrefilter()}`);
console.log(`unknown_shapes: ${unknown.length === 0 ? "none" : JSON.stringify(unknown)}`);

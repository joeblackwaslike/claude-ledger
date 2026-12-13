import { Database } from "bun:sqlite";
import type { MeterRow, ToolUseRow, UsageRow } from "./types";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meter_samples (
  ts TEXT NOT NULL,
  source TEXT NOT NULL,
  window TEXT NOT NULL,
  utilization REAL,
  resets_at INTEGER,
  status TEXT,
  PRIMARY KEY (ts, source, window)
);
CREATE INDEX IF NOT EXISTS meter_samples_window_ts ON meter_samples (window, ts);
CREATE TABLE IF NOT EXISTS meter_extra (
  ts TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT,
  PRIMARY KEY (ts, key)
);
CREATE TABLE IF NOT EXISTS usage (
  source TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  ts TEXT NOT NULL,
  input INTEGER,
  output INTEGER,
  cache_write_5m INTEGER,
  cache_write_1h INTEGER,
  cache_read INTEGER,
  model TEXT,
  exact INTEGER NOT NULL,
  cost_usd REAL,
  kind TEXT,
  session_id TEXT,
  agent_id TEXT,
  parent_session_id TEXT,
  agent_type TEXT,
  spawn_depth INTEGER,
  project TEXT,
  branch TEXT,
  pr INTEGER,
  work_kind TEXT,
  turn_index INTEGER,
  PRIMARY KEY (source, dedupe_key)
);
CREATE INDEX IF NOT EXISTS usage_ts ON usage (ts);
CREATE INDEX IF NOT EXISTS usage_session ON usage (session_id, agent_id);
CREATE INDEX IF NOT EXISTS usage_kind_ts ON usage (kind, ts);
CREATE TABLE IF NOT EXISTS tool_uses (
  session_id TEXT NOT NULL,
  tool_use_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  bash_class TEXT,
  ts TEXT NOT NULL,
  usage_dedupe_key TEXT NOT NULL,
  PRIMARY KEY (session_id, tool_use_id)
);
CREATE TABLE IF NOT EXISTS fit_runs (
  ts TEXT PRIMARY KEY,
  window_start TEXT,
  tpp REAL,
  weighting TEXT,
  error REAL,
  intervals INTEGER,
  label TEXT
);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  state TEXT NOT NULL,
  first_ts TEXT NOT NULL,
  last_ts TEXT NOT NULL,
  notified_ts TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS alerts_state ON alerts (state, kind, key);
CREATE TABLE IF NOT EXISTS ingest_state (
  file TEXT PRIMARY KEY,
  byte_offset INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  schema_fingerprint TEXT
);
CREATE TABLE IF NOT EXISTS unknown_shapes (
  shape TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pr_cache (
  branch TEXT NOT NULL,
  repo TEXT NOT NULL,
  pr INTEGER,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (branch, repo)
);
CREATE TABLE IF NOT EXISTS project_colors (
  project TEXT PRIMARY KEY,
  idx INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  delivered_ts TEXT
);
CREATE TABLE IF NOT EXISTS startup_profiles (
  session_id TEXT NOT NULL,
  agent_id TEXT NOT NULL DEFAULT '',
  file TEXT,
  status TEXT NOT NULL,
  model TEXT,
  recorded INTEGER,
  ts TEXT,
  profile TEXT,
  version INTEGER NOT NULL,
  built_at TEXT NOT NULL,
  checked_version INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER,
  PRIMARY KEY (session_id, agent_id)
);
CREATE TABLE IF NOT EXISTS block_counts (
  hash TEXT NOT NULL,
  model TEXT NOT NULL,
  tokens INTEGER NOT NULL,
  counted_at TEXT NOT NULL,
  PRIMARY KEY (hash, model)
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
`;

const USAGE_COLS = [
  "source",
  "dedupe_key",
  "ts",
  "input",
  "output",
  "cache_write_5m",
  "cache_write_1h",
  "cache_read",
  "model",
  "exact",
  "cost_usd",
  "kind",
  "session_id",
  "agent_id",
  "parent_session_id",
  "agent_type",
  "spawn_depth",
  "project",
  "branch",
  "pr",
  "work_kind",
  "turn_index",
  "file",
  "line_offset",
];

const UPSERT_USAGE = `INSERT INTO usage (${USAGE_COLS.join(", ")})
VALUES (${USAGE_COLS.map((c) => `$${c}`).join(", ")})
ON CONFLICT (source, dedupe_key) DO UPDATE SET ${USAGE_COLS.slice(2)
  .map((c) => `${c} = excluded.${c}`)
  .join(", ")}
WHERE excluded.output > coalesce(usage.output, -1)`;

const OFFSETS_BACKFILLED_KEY = "timeline.offsetsBackfilled";

export class Ledger {
  readonly db: Database;

  constructor(path: string) {
    this.db = new Database(path);
    this.db.exec("PRAGMA busy_timeout=5000");
    this.db.exec("PRAGMA journal_mode=WAL");
    this.db.exec("PRAGMA synchronous=NORMAL");
    this.db.exec(SCHEMA);
    try {
      this.db.exec("ALTER TABLE tool_uses ADD COLUMN input_hash TEXT");
    } catch (e) {
      if (!(e instanceof Error) || !e.message.includes("duplicate column name")) throw e;
    }
    try {
      this.db.exec("ALTER TABLE project_colors ADD COLUMN last_seen TEXT");
    } catch (e) {
      if (!(e instanceof Error) || !e.message.includes("duplicate column name")) throw e;
    }
    for (const column of ["file TEXT", "line_offset INTEGER"]) {
      try {
        this.db.exec(`ALTER TABLE usage ADD COLUMN ${column}`);
      } catch (e) {
        if (!(e instanceof Error) || !e.message.includes("duplicate column name")) throw e;
      }
    }
    for (const column of ["attempts INTEGER NOT NULL DEFAULT 0", "retry_at INTEGER"]) {
      try {
        this.db.exec(`ALTER TABLE startup_profiles ADD COLUMN ${column}`);
      } catch (e) {
        if (!(e instanceof Error) || !e.message.includes("duplicate column name")) throw e;
      }
    }
  }

  offsetsBackfilled(): boolean {
    return (
      this.db.query("SELECT 1 FROM settings WHERE key = ?").get(OFFSETS_BACKFILLED_KEY) !== null
    );
  }

  markOffsetsBackfilled(): void {
    this.db
      .query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, '1')")
      .run(OFFSETS_BACKFILLED_KEY);
  }

  upsertUsage(r: UsageRow): void {
    this.db.query(UPSERT_USAGE).run({
      $source: r.source,
      $dedupe_key: r.dedupeKey,
      $ts: r.ts,
      $input: r.input,
      $output: r.output,
      $cache_write_5m: r.cacheWrite5m,
      $cache_write_1h: r.cacheWrite1h,
      $cache_read: r.cacheRead,
      $model: r.model,
      $exact: r.exact,
      $cost_usd: r.costUsd,
      $kind: r.kind,
      $session_id: r.sessionId,
      $agent_id: r.agentId,
      $parent_session_id: r.parentSessionId,
      $agent_type: r.agentType,
      $spawn_depth: r.spawnDepth,
      $project: r.project,
      $branch: r.branch,
      $pr: r.pr,
      $work_kind: r.workKind,
      $turn_index: r.turnIndex,
      $file: r.file ?? null,
      $line_offset: r.lineOffset ?? null,
    });
  }

  hasUsage(source: string, dedupeKey: string): boolean {
    return !!this.db
      .query("SELECT 1 FROM usage WHERE source = ? AND dedupe_key = ?")
      .get(source, dedupeKey);
  }

  insertMeter(rows: MeterRow[]): void {
    const stmt = this.db.query(
      "INSERT OR IGNORE INTO meter_samples (ts, source, window, utilization, resets_at, status) VALUES (?, ?, ?, ?, ?, ?)",
    );
    this.transaction(() => {
      for (const r of rows) stmt.run(r.ts, r.source, r.window, r.utilization, r.resetsAt, r.status);
    });
  }

  insertMeterExtra(ts: string, entries: Record<string, string>): void {
    const stmt = this.db.query(
      "INSERT OR IGNORE INTO meter_extra (ts, key, value) VALUES (?, ?, ?)",
    );
    this.transaction(() => {
      for (const [k, v] of Object.entries(entries)) stmt.run(ts, k, v);
    });
  }

  insertToolUse(r: ToolUseRow): void {
    this.db
      .query(
        "INSERT INTO tool_uses (session_id, tool_use_id, tool, bash_class, ts, usage_dedupe_key, input_hash) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (session_id, tool_use_id) DO UPDATE SET input_hash = excluded.input_hash",
      )
      .run(r.sessionId, r.toolUseId, r.tool, r.bashClass, r.ts, r.usageDedupeKey, r.inputHash);
  }

  getOffset(file: string): { offset: number; mtime: number } | null {
    return this.db
      .query("SELECT byte_offset AS offset, mtime FROM ingest_state WHERE file = ?")
      .get(file) as { offset: number; mtime: number } | null;
  }

  setOffset(file: string, offset: number, mtime: number): void {
    this.db
      .query(
        "INSERT INTO ingest_state (file, byte_offset, mtime) VALUES (?, ?, ?) ON CONFLICT (file) DO UPDATE SET byte_offset = excluded.byte_offset, mtime = excluded.mtime",
      )
      .run(file, offset, mtime);
  }

  countUnknown(shape: string): void {
    this.db
      .query(
        "INSERT INTO unknown_shapes (shape, count) VALUES (?, 1) ON CONFLICT (shape) DO UPDATE SET count = count + 1",
      )
      .run(shape);
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }
}

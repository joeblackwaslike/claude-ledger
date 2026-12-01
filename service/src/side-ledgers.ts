import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { Ledger } from "./ledger";
import type { UsageRow } from "./types";

const CLAUDE_MEM_MARK = "claude-mem:id-watermark";
const MODEL_CALLS_MARK = "mistake-mining:watermark";

const sideRow = (
  r: Pick<UsageRow, "source" | "dedupeKey" | "ts"> & Partial<UsageRow>,
): UsageRow => ({
  input: null,
  output: null,
  cacheWrite5m: null,
  cacheWrite1h: null,
  cacheRead: null,
  model: null,
  exact: 0,
  costUsd: null,
  kind: null,
  sessionId: null,
  agentId: null,
  parentSessionId: null,
  agentType: null,
  spawnDepth: null,
  project: null,
  branch: null,
  pr: null,
  workKind: null,
  turnIndex: null,
  ...r,
});

function readOnly(path: string): Database | null {
  try {
    return new Database(path, { readonly: true });
  } catch {
    return null;
  }
}

type Log = (message: string) => void;

const logToStderr: Log = (message) => console.error(message);

function importFailed(ledger: Ledger, name: string, e: unknown, log: Log): 0 {
  log(`claude-ledger: ${name} import failed (${e instanceof Error ? e.name : "unknown"})`);
  ledger.countUnknown(`import:${name}`);
  return 0;
}

/**
 * Estimate rows duplicate the exact transcript rows for claude-mem observer sessions; Phase 2 must
 * exclude source 'claude-mem' from sums (or drop this importer).
 */
export function importClaudeMem(ledger: Ledger, dbPath: string, log: Log = logToStderr): number {
  const src = readOnly(dbPath);
  if (!src) return 0;
  try {
    const mark = ledger.getOffset(CLAUDE_MEM_MARK)?.offset ?? 0;
    const found = src
      .query(
        "SELECT id, discovery_tokens AS tokens, created_at_epoch AS epoch FROM observations WHERE id > ? AND discovery_tokens IS NOT NULL ORDER BY id",
      )
      .all(mark) as { id: number; tokens: number; epoch: number }[];
    if (!found.length) return 0;
    let written = 0;
    ledger.transaction(() => {
      for (const o of found) {
        const d = new Date(o.epoch);
        if (Number.isNaN(d.getTime())) {
          ledger.countUnknown("import:claude-mem:bad-epoch");
          continue;
        }
        ledger.upsertUsage(
          sideRow({
            source: "claude-mem",
            dedupeKey: `obs:${o.id}`,
            ts: d.toISOString(),
            input: o.tokens,
          }),
        );
        written++;
      }
      ledger.setOffset(CLAUDE_MEM_MARK, (found.at(-1) as { id: number }).id, Date.now());
    });
    return written;
  } catch (e) {
    return importFailed(ledger, "claude-mem", e, log);
  } finally {
    src.close();
  }
}

/** Rows carry cost only; Phase 2 prefers `spawn:*` exact rows when both exist for the same period. */
export function importModelCalls(ledger: Ledger, dbPath: string, log: Log = logToStderr): number {
  const src = readOnly(dbPath);
  if (!src) return 0;
  try {
    const mark = ledger.getOffset(MODEL_CALLS_MARK)?.offset ?? 0;
    const found = src
      .query(
        "SELECT rowid AS id, ts, model, cost_usd AS cost FROM model_calls WHERE rowid > ? ORDER BY rowid",
      )
      .all(mark) as { id: number; ts: string; model: string; cost: number | null }[];
    if (!found.length) return 0;
    ledger.transaction(() => {
      for (const c of found)
        ledger.upsertUsage(
          sideRow({
            source: "mistake-mining",
            dedupeKey: `${c.ts}|${c.id}`,
            ts: c.ts,
            model: c.model,
            costUsd: c.cost,
          }),
        );
      ledger.setOffset(MODEL_CALLS_MARK, (found.at(-1) as { id: number }).id, Date.now());
    });
    return found.length;
  } catch (e) {
    return importFailed(ledger, "mistake-mining", e, log);
  } finally {
    src.close();
  }
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

export function recordEnvelope(
  ledger: Ledger,
  envelope: unknown,
  source: string,
  ts: string = new Date().toISOString(),
): boolean {
  try {
    if (!isObj(envelope) || !isObj(envelope.usage)) return false;
    const u = envelope.usage;
    const split = isObj(u.cache_creation) ? u.cache_creation : {};
    const w5 = num(split.ephemeral_5m_input_tokens);
    const w1 = num(split.ephemeral_1h_input_tokens);
    const hasSplit = w5 !== null || w1 !== null;
    const counters = [
      u.input_tokens,
      u.output_tokens,
      u.cache_read_input_tokens,
      u.cache_creation_input_tokens,
      w5,
      w1,
    ];
    if (!counters.some((n) => num(n) !== null)) return false;
    const models = isObj(envelope.modelUsage) ? Object.keys(envelope.modelUsage) : [];
    ledger.upsertUsage(
      sideRow({
        source,
        dedupeKey:
          str(envelope.uuid) ??
          createHash("sha256")
            .update(JSON.stringify([source, ts, envelope]))
            .digest("hex"),
        ts,
        input: num(u.input_tokens),
        output: num(u.output_tokens),
        cacheWrite5m: hasSplit ? (w5 ?? 0) : num(u.cache_creation_input_tokens),
        cacheWrite1h: hasSplit ? (w1 ?? 0) : 0,
        cacheRead: num(u.cache_read_input_tokens),
        model: str(envelope.model) ?? models[0] ?? null,
        exact: 1,
        costUsd: num(envelope.total_cost_usd),
        sessionId: str(envelope.session_id),
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export function importInbox(ledger: Ledger, path: string): number {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return 0;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return 0;
    const stored = ledger.getOffset(path);
    const start = stored && stored.offset <= st.size ? stored.offset : 0;
    const buf = Buffer.alloc(st.size - start);
    readSync(fd, buf, 0, buf.length, start);
    const end = buf.lastIndexOf(0x0a) + 1;
    let written = 0;
    ledger.transaction(() => {
      for (const line of buf.subarray(0, end).toString("utf8").split("\n")) {
        if (!line) continue;
        let rec: unknown;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isObj(rec)) continue;
        const source = str(rec.source);
        if (source && !source.startsWith("spawn:")) {
          ledger.countUnknown("import:inbox:bad-source");
          continue;
        }
        if (source && recordEnvelope(ledger, rec.envelope, source, str(rec.ts) ?? undefined))
          written++;
      }
      ledger.setOffset(path, start + end, Math.floor(st.mtimeMs));
    });
    return written;
  } finally {
    closeSync(fd);
  }
}

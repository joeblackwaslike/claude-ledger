import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { Ledger } from "./ledger";
import type { UsageRow } from "./types";

const CLAUDE_MEM_MARK = "claude-mem:watermark";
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

export function importClaudeMem(ledger: Ledger, dbPath: string): number {
  const src = readOnly(dbPath);
  if (!src) return 0;
  try {
    const mark = ledger.getOffset(CLAUDE_MEM_MARK)?.offset ?? 0;
    const found = src
      .query(
        "SELECT id, discovery_tokens AS tokens, created_at_epoch AS epoch FROM observations WHERE created_at_epoch > ? AND discovery_tokens IS NOT NULL ORDER BY created_at_epoch, id",
      )
      .all(mark) as { id: number; tokens: number; epoch: number }[];
    if (!found.length) return 0;
    ledger.transaction(() => {
      for (const o of found)
        ledger.upsertUsage(
          sideRow({
            source: "claude-mem",
            dedupeKey: `obs:${o.id}`,
            ts: new Date(o.epoch).toISOString(),
            input: o.tokens,
          }),
        );
      ledger.setOffset(CLAUDE_MEM_MARK, Math.max(...found.map((o) => o.epoch)), Date.now());
    });
    return found.length;
  } catch {
    return 0;
  } finally {
    src.close();
  }
}

export function importModelCalls(ledger: Ledger, dbPath: string): number {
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
  } catch {
    return 0;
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
        dedupeKey: str(envelope.uuid) ?? str(envelope.session_id) ?? `${ts}|${randomUUID()}`,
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

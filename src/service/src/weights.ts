import type { Ledger } from "./ledger";

export type Weighting = "fresh" | "all_raw" | "fresh+cr/10" | "cost" | "cost_no_cr";

export const WEIGHTINGS: readonly Weighting[] = [
  "fresh",
  "all_raw",
  "fresh+cr/10",
  "cost",
  "cost_no_cr",
];

export type CountedRow = {
  ts: string;
  source: string;
  sessionId: string | null;
  agentId: string | null;
  model: string | null;
  project: string | null;
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
};

type Price = readonly [input: number, output: number, cacheRead: number];

const PRICE: Record<string, Price> = {
  "claude-sonnet-5-5": [2, 10, 0.2],
  "claude-sonnet-5": [2, 10, 0.2],
  "claude-opus-5-5": [4, 20, 0.2],
  "claude-opus-4-6": [5, 25, 0.5],
  "claude-sonnet-4-6": [3, 15, 0.3],
  "claude-haiku-4-5-20251001": [1, 5, 0.1],
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
  "claude-fable-5-1": [10, 50, 0.25],
};

const DEFAULT_PRICE: Price = [2, 10, 0.2];
const UNIT = 2.0;

export const norm19 = (ts: string): string => ts.slice(0, 19);

export function countedRows(ledger: Ledger, fromIso: string, toIso: string): CountedRow[] {
  return ledger.db
    .query(
      `SELECT ts, source, session_id AS sessionId, agent_id AS agentId, model, project,
              COALESCE(input, 0) AS input, COALESCE(output, 0) AS output,
              COALESCE(cache_write_5m, 0) AS cacheWrite5m, COALESCE(cache_write_1h, 0) AS cacheWrite1h,
              COALESCE(cache_read, 0) AS cacheRead
       FROM usage
       WHERE (source = 'transcript'
              OR (source LIKE 'spawn:%'
                  AND (session_id IS NULL
                       OR session_id NOT IN (SELECT session_id FROM usage WHERE source = 'transcript' AND session_id IS NOT NULL))))
         AND ts >= ? AND ts < ?`,
    )
    .all(norm19(fromIso), norm19(toIso)) as CountedRow[];
}

export function rowWeight(r: CountedRow, w: Weighting = "cost"): number {
  const { input, output, cacheWrite5m: cw5, cacheWrite1h: cw1h, cacheRead: cr } = r;
  if (w === "fresh") return input + cw5 + cw1h + output;
  if (w === "all_raw") return input + cw5 + cw1h + cr + output;
  if (w === "fresh+cr/10") return input + cw5 + cw1h + output + cr / 10;
  const [pi, po, pr] =
    (r.model && Object.hasOwn(PRICE, r.model) ? PRICE[r.model] : undefined) ?? DEFAULT_PRICE;
  const writes = cw5 * 1.25 * pi + cw1h * 2 * pi;
  const reads = w === "cost" ? cr * pr : 0;
  return (input * pi + writes + reads + output * po) / UNIT;
}

export function weightedTokens(
  ledger: Ledger,
  fromIso: string,
  toIso: string,
  w: Weighting = "cost",
): { total: number; unpricedModels: string[] } {
  let total = 0;
  const unpriced = new Set<string>();
  for (const r of countedRows(ledger, fromIso, toIso)) {
    total += rowWeight(r, w);
    if (r.model && !Object.hasOwn(PRICE, r.model)) unpriced.add(r.model);
  }
  return { total, unpricedModels: [...unpriced].sort() };
}

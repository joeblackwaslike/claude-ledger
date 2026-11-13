import type { Ledger } from "./ledger";
import { countedRows, rowWeight, WEIGHTINGS, type Weighting } from "./weights";

export type Interval = { dPct: number; tokens: Record<Weighting, number> };

export type FitResult = {
  tpp: number;
  weighting: Weighting | null;
  error: number | null;
  intervals: number;
  label: "fitted" | "estimate";
};

export const DEFAULT_TPP = 6_200_000;

const MIN_INTERVALS = 8;
const MAX_ERROR = 0.2;
const EPS = 1e-9;
const WEEK_S = 7 * 86_400;

export function mergeSamples(
  samples: { ts: string; utilization: number }[],
  step = 0.01,
): { from: string; to: string; dPct: number }[] {
  const spans: { from: string; to: string; dPct: number }[] = [];
  let anchor = samples[0];
  for (const s of samples.slice(1)) {
    if (!anchor || s.utilization < anchor.utilization) anchor = s;
    else if (s.utilization - anchor.utilization >= step - EPS) {
      spans.push({ from: anchor.ts, to: s.ts, dPct: (s.utilization - anchor.utilization) * 100 });
      anchor = s;
    }
  }
  return spans;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

function scoreWeighting(w: Weighting, older: Interval[], newer: Interval[]) {
  let num = 0;
  let den = 0;
  for (const i of older) {
    num += i.tokens[w] * i.tokens[w];
    den += i.tokens[w] * i.dPct;
  }
  const tpp = den > 0 ? num / den : 0;
  if (!(tpp > 0) || newer.length === 0) return null;
  return { tpp, error: median(newer.map((i) => Math.abs(i.tokens[w] / tpp - i.dPct) / i.dPct)) };
}

export function fitTpp(intervals: Interval[]): FitResult {
  const usable = intervals.filter((i) => i.dPct > 0);
  const half = Math.floor(usable.length / 2);
  const older = usable.slice(0, half);
  const newer = usable.slice(half);
  let best: { w: Weighting; tpp: number; error: number } | null = null;
  for (const w of WEIGHTINGS) {
    const r = scoreWeighting(w, older, newer);
    if (r && (!best || r.error < best.error)) best = { w, ...r };
  }
  const n = usable.length;
  if (!best)
    return { tpp: DEFAULT_TPP, weighting: "cost", error: null, intervals: n, label: "estimate" };
  const fitted = n >= MIN_INTERVALS && best.error < MAX_ERROR;
  return {
    tpp: fitted ? best.tpp : DEFAULT_TPP,
    weighting: fitted ? best.w : "cost",
    error: best.error,
    intervals: n,
    label: fitted ? "fitted" : "estimate",
  };
}

function buildIntervals(ledger: Ledger, resetsAt: number): Interval[] {
  const startIso = new Date((resetsAt - WEEK_S) * 1000).toISOString();
  const endIso = new Date(resetsAt * 1000).toISOString();
  const samples = ledger.db
    .query(
      `SELECT ts, utilization FROM meter_samples
       WHERE window = '7d' AND utilization IS NOT NULL AND resets_at = ?
         AND substr(ts, 1, 19) >= substr(?, 1, 19) AND substr(ts, 1, 19) < substr(?, 1, 19)
       ORDER BY ts`,
    )
    .all(resetsAt, startIso, endIso) as { ts: string; utilization: number }[];
  return mergeSamples(samples).map(({ from, to, dPct }) => {
    const tokens = Object.fromEntries(WEIGHTINGS.map((w) => [w, 0])) as Record<Weighting, number>;
    for (const r of countedRows(ledger, from, to))
      for (const w of WEIGHTINGS) tokens[w] += rowWeight(r, w);
    return { dPct, tokens };
  });
}

export function runFit(ledger: Ledger, now: Date): FitResult {
  const latest = ledger.db
    .query(
      "SELECT resets_at AS resetsAt FROM meter_samples WHERE window = '7d' AND resets_at IS NOT NULL ORDER BY ts DESC LIMIT 1",
    )
    .get() as { resetsAt: number } | null;
  const result = fitTpp(latest ? buildIntervals(ledger, latest.resetsAt) : []);
  const windowStart = latest ? new Date((latest.resetsAt - WEEK_S) * 1000).toISOString() : null;
  ledger.db
    .query(
      "INSERT OR REPLACE INTO fit_runs (ts, window_start, tpp, weighting, error, intervals, label) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      now.toISOString(),
      windowStart,
      result.tpp,
      result.weighting,
      result.error,
      result.intervals,
      result.label,
    );
  return result;
}

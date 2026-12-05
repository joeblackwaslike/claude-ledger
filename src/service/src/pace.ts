import { latestFitUnits } from "./alerts";
import type { Ledger } from "./ledger";
import { countedRows, norm19, rowWeight } from "./weights";

const HOUR = 36e5;
const BUCKET_MS = 15 * 60_000;
const BASE_TARGET = 95;
const RAMP_HOURS = 24;

export type BurnPoint = { t0: string; t1: string; perHour: number };
export type BurnSeries = {
  points: BurnPoint[];
  ratePerHour: number;
  delta30m: number | null;
  delta1h: number | null;
};

/** Budget target: 95% until 24h before reset, then linear to 100% at reset. */
export function targetPercent(now: Date, resetsAt: Date): number {
  const hoursLeft = (resetsAt.getTime() - now.getTime()) / HOUR;
  if (hoursLeft >= RAMP_HOURS) return BASE_TARGET;
  const frac = Math.max(hoursLeft, 0) / RAMP_HOURS;
  return 100 - (100 - BASE_TARGET) * frac;
}

/** Tokens per hour that would land exactly on the target at reset; null when it cannot be computed. */
export function targetRatePerHour(i: {
  percentUsed: number;
  resetsAt: Date;
  tpp: number;
  now: Date;
}): number | null {
  const hoursLeft = (i.resetsAt.getTime() - i.now.getTime()) / HOUR;
  if (hoursLeft <= 0 || !Number.isFinite(i.tpp)) return null;
  return Math.max(0, ((targetPercent(i.now, i.resetsAt) - i.percentUsed) * i.tpp) / hoursLeft);
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

const delta = (current: number, earlier: number): number | null =>
  earlier === 0 ? null : current / earlier - 1;

/** Burn rate in 15-minute buckets ending at `now`, with the recent rate and its change over 30 minutes and 1 hour. */
export function burnSeries(ledger: Ledger, now: Date, hours: 6 | 24): BurnSeries {
  const count = (hours * HOUR) / BUCKET_MS;
  const endMs = now.getTime();
  const startMs = endMs - count * BUCKET_MS;
  const { weighting } = latestFitUnits(ledger);
  const tokens = new Array<number>(count).fill(0);
  const rows = countedRows(ledger, new Date(startMs).toISOString(), new Date(endMs).toISOString());
  for (const r of rows) {
    const idx = Math.floor((Date.parse(`${norm19(r.ts)}Z`) - startMs) / BUCKET_MS);
    if (idx >= 0 && idx < count) tokens[idx] = (tokens[idx] ?? 0) + rowWeight(r, weighting);
  }
  const perHour = tokens.map((t) => t * 4);
  const points = perHour.map((p, i) => ({
    t0: new Date(startMs + i * BUCKET_MS).toISOString(),
    t1: new Date(startMs + (i + 1) * BUCKET_MS).toISOString(),
    perHour: p,
  }));
  const meanEnding = (back: number): number => mean(perHour.slice(count - 2 - back, count - back));
  const ratePerHour = meanEnding(0);
  return {
    points,
    ratePerHour,
    delta30m: delta(ratePerHour, meanEnding(2)),
    delta1h: delta(ratePerHour, meanEnding(4)),
  };
}

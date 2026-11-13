import type { Ledger } from "./ledger";
import { countedRows, norm19, rowWeight, type Weighting } from "./weights";

export type Pace = "under" | "on" | "over" | "unknown";

export type Allowance = {
  allowanceToday: number;
  used: number;
  left: number;
  remaining: number;
  pace: Pace;
};

const HOUR = 36e5;
const DAY = 24 * HOUR;
const FLAT = [1, 1, 1, 1, 1, 1, 1];
const MIN_PACE_HOURS = 2;
const MIN_PACE_USED = 1e6;
const PACE_BAND = 0.1;
const MIN_COMPLETE_WEEKS = 4;
const MAX_WEEKS = 8;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const NY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
  weekday: "short",
});

type NyParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
};

function nyParts(d: Date): NyParts {
  const f: Record<string, string> = {};
  for (const p of NY.formatToParts(d)) f[p.type] = p.value;
  const n = (k: string) => Number(f[k]);
  return {
    year: n("year"),
    month: n("month"),
    day: n("day"),
    hour: n("hour"),
    minute: n("minute"),
    second: n("second"),
    weekday: WEEKDAYS.indexOf(f.weekday ?? ""),
  };
}

function nyOffsetMs(d: Date): number {
  const p = nyParts(d);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(d.getTime() / 1000) * 1000;
}

const nyWeekday = (d: Date): number => nyParts(d).weekday;

export function nyDayStart(now: Date): Date {
  const p = nyParts(now);
  const midnightAsUtc = Date.UTC(p.year, p.month - 1, p.day);
  const guess = midnightAsUtc - nyOffsetMs(new Date(midnightAsUtc));
  return new Date(midnightAsUtc - nyOffsetMs(new Date(guess)));
}

const nextDayStart = (dayStart: Date): Date => nyDayStart(new Date(dayStart.getTime() + 36 * HOUR));

export function usedSince(ledger: Ledger, from: Date, now: Date, w: Weighting = "cost"): number {
  return countedRows(ledger, from.toISOString(), now.toISOString()).reduce(
    (sum, r) => sum + rowWeight(r, w),
    0,
  );
}

export function weekdayShares(ledger: Ledger, now: Date): number[] {
  const today = nyDayStart(now);
  const first = ledger.db
    .query(
      "SELECT min(ts) AS earliest FROM usage WHERE (source = 'transcript' OR source LIKE 'spawn:%') AND ts < ?",
    )
    .get(norm19(today.toISOString())) as { earliest: string | null };
  if (!first.earliest) return FLAT;
  const spanDays = Math.round(
    (today.getTime() - nyDayStart(new Date(`${first.earliest.slice(0, 19)}Z`)).getTime()) / DAY,
  );
  const weeks = Math.min(MAX_WEEKS, Math.floor((spanDays - 1) / 7));
  if (weeks < MIN_COMPLETE_WEEKS) return FLAT;
  const from = nyDayStart(new Date(today.getTime() - weeks * 7 * DAY + 12 * HOUR)).getTime();
  const rows = countedRows(ledger, new Date(from).toISOString(), today.toISOString());
  const sums = new Array<number>(7).fill(0);
  const weekdayByHour = new Map<number, number>();
  for (const r of rows) {
    const t = Date.parse(`${r.ts.slice(0, 19)}Z`);
    if (t < from) continue;
    const hour = Math.floor(t / HOUR);
    let wd = weekdayByHour.get(hour);
    if (wd === undefined) {
      wd = nyWeekday(new Date(t));
      weekdayByHour.set(hour, wd);
    }
    sums[wd] = (sums[wd] ?? 0) + rowWeight(r) / weeks;
  }
  const total = sums.reduce((a, b) => a + b, 0);
  if (total === 0) return FLAT;
  return sums.map((s) => 0.5 * ((7 * s) / total) + 0.5);
}

function verdict(
  used: number,
  elapsedHours: number,
  fraction: number,
  allowanceToday: number,
): Pace {
  if (elapsedHours < MIN_PACE_HOURS || used < MIN_PACE_USED || fraction <= 0) return "unknown";
  const ratio = used / fraction / allowanceToday;
  if (ratio > 1 + PACE_BAND) return "over";
  if (ratio < 1 - PACE_BAND) return "under";
  return "on";
}

function dayWeights(dayStart: Date, resetMs: number, shares: number[]): number {
  let total = 0;
  for (let d = dayStart; ; ) {
    const next = nextDayStart(d);
    const frac = Math.min(1, (resetMs - d.getTime()) / (next.getTime() - d.getTime()));
    if (frac <= 0 && d.getTime() > dayStart.getTime()) break;
    total += (shares[nyWeekday(new Date(d.getTime() + 12 * HOUR))] ?? 1) * Math.max(frac, 0);
    if (frac < 1) break;
    d = next;
  }
  return total;
}

export function allowance(i: {
  now: Date;
  utilization: number;
  resetsAt: number;
  tpp: number;
  /** Weighted tokens used today, or in the current slice when `sliceHours` is not 24. */
  used: number;
  shares: number[];
  sliceHours?: number;
}): Allowance {
  const sliceHours = i.sliceHours ?? 24;
  const remaining = Math.max(0, (1 - i.utilization) * 100 * i.tpp);
  const startOfRemaining = remaining + i.used;
  const dayStart = nyDayStart(i.now);
  const resetMs = i.resetsAt * 1000;
  const nowMs = i.now.getTime();

  let allowanceToday: number;
  let elapsedMs: number;
  let lengthMs: number;
  if (sliceHours === 24) {
    const weights = dayWeights(dayStart, resetMs, i.shares);
    const today = i.shares[nyWeekday(new Date(dayStart.getTime() + 12 * HOUR))] ?? 1;
    const dayEnd = nextDayStart(dayStart).getTime();
    const resetsToday = resetMs <= dayEnd;
    allowanceToday =
      resetsToday || weights <= 0
        ? startOfRemaining
        : Math.min(startOfRemaining, (startOfRemaining * today) / weights);
    elapsedMs = nowMs - dayStart.getTime();
    lengthMs = dayEnd - dayStart.getTime();
  } else {
    lengthMs = sliceHours * HOUR;
    const sliceStart =
      dayStart.getTime() + Math.floor((nowMs - dayStart.getTime()) / lengthMs) * lengthMs;
    const slicesLeft = Math.max(1, (resetMs - sliceStart) / lengthMs);
    allowanceToday = startOfRemaining / slicesLeft;
    elapsedMs = nowMs - sliceStart;
  }

  allowanceToday = Math.max(0, allowanceToday);
  return {
    allowanceToday,
    used: i.used,
    left: Math.max(0, allowanceToday - i.used),
    remaining,
    pace: verdict(i.used, elapsedMs / HOUR, elapsedMs / lengthMs, allowanceToday),
  };
}

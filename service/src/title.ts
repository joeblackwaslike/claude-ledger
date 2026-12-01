import { latestSample } from "./alerts";
import type { Ledger } from "./ledger";
import type { QuotaSnapshot } from "./poller";
import type { Window } from "./quota";
import { norm19 } from "./weights";

const HOUR = 36e5;
const TRAILING_MS = 6 * HOUR;
const MIN_SPAN_MS = 30 * 6e4;
const WINDOW_MS = { "5h": 5 * HOUR, "7d": 7 * 24 * HOUR } as const;
const AMBER_BELOW = 25;
const RED_BELOW = 10;

export type Title = {
  text: string;
  window: "5h" | "wk" | null;
  leftPct: number | null;
  level: "normal" | "amber" | "red" | "none";
  badge: number;
};

export function burnRatePerHour(ledger: Ledger, window: "5h" | "7d", now: Date): number | null {
  const latest = latestSample(ledger, window);
  if (!latest?.resetsAt) return null;
  const nowMs = now.getTime();
  const windowStart = latest.resetsAt * 1000 - WINDOW_MS[window];
  const from = new Date(Math.max(windowStart, nowMs - TRAILING_MS)).toISOString();
  const rows = ledger.db
    .query(
      "SELECT ts, utilization FROM meter_samples WHERE source = 'poll' AND window = ? AND utilization IS NOT NULL AND substr(ts, 1, 19) >= ? AND substr(ts, 1, 19) <= ? ORDER BY ts ASC",
    )
    .all(window, norm19(from), norm19(now.toISOString())) as { ts: string; utilization: number }[];
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (!first || !last || rows.length < 2) return null;
  const spanMs = Date.parse(`${norm19(last.ts)}Z`) - Date.parse(`${norm19(first.ts)}Z`);
  if (spanMs < MIN_SPAN_MS) return null;
  return ((last.utilization - first.utilization) * 100) / (spanMs / HOUR);
}

type Candidate = { label: "5h" | "wk"; leftPct: number; runsOutInHours: number | null };

function candidate(
  label: "5h" | "wk",
  w: Window | null,
  rate: number | null,
  now: Date,
): Candidate | null {
  if (!w) return null;
  const leftPct = Math.max(0, Math.min(100, 100 - w.usedPct));
  const hoursToReset = (w.resetsAt * 1000 - now.getTime()) / HOUR;
  const hoursToEmpty = rate !== null && rate > 0 ? leftPct / rate : null;
  const runsOut = hoursToEmpty !== null && hoursToEmpty < hoursToReset;
  return { label, leftPct, runsOutInHours: runsOut ? hoursToEmpty : null };
}

function pick(five: Candidate | null, week: Candidate | null): Candidate | null {
  if (!five || !week) return five ?? week;
  if (five.runsOutInHours !== null && week.runsOutInHours !== null)
    return five.runsOutInHours < week.runsOutInHours ? five : week;
  if (five.runsOutInHours !== null) return five;
  if (week.runsOutInHours !== null) return week;
  return five.leftPct < week.leftPct ? five : week;
}

const levelFor = (leftPct: number): Title["level"] =>
  leftPct < RED_BELOW ? "red" : leftPct < AMBER_BELOW ? "amber" : "normal";

const textOnly = (text: string): Title => ({
  text,
  window: null,
  leftPct: null,
  level: "none",
  badge: 0,
});

export function menuTitle(
  s: QuotaSnapshot,
  rates: { fiveHour: number | null; weekly: number | null },
  now: Date,
): Title {
  if (s.state === "expired") return textOnly("Sign-in expired");
  const chosen = pick(
    candidate("5h", s.fiveHour, rates.fiveHour, now),
    candidate("wk", s.weekly, rates.weekly, now),
  );
  if (!chosen) {
    if (s.state === "no-credentials") return textOnly("Sign in");
    if (s.state === "starting") return textOnly("…");
    return textOnly("—");
  }
  return {
    text: `${chosen.label} ${Math.floor(chosen.leftPct)}%`,
    window: chosen.label,
    leftPct: chosen.leftPct,
    level: levelFor(chosen.leftPct),
    badge: 0,
  };
}

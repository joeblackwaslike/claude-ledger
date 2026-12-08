import type { QuotaSnapshot } from "./poller";
import type { Window } from "./quota";
import { T } from "./thresholds";

const AMBER_BELOW = 25;
const RED_BELOW = 10;

export type Title = {
  text: string;
  window: "5h" | "wk" | null;
  leftPct: number | null;
  level: "normal" | "amber" | "red" | "none";
  badge: number;
};

type Candidate = { label: "5h" | "wk"; leftPct: number };

export type MeterReading = { usedPct: number; resetsAt: number | null; atMs: number };
export type MeterReadings = { fiveHour: MeterReading | null; weekly: MeterReading | null };

const NO_METERS: MeterReadings = { fiveHour: null, weekly: null };

const meterIsLive = (m: MeterReading, nowMs: number): boolean =>
  m.resetsAt === null ? nowMs - m.atMs <= T.staleSampleMs : m.resetsAt * 1000 > nowMs;

function freshest(
  polled: Window | null,
  fetchedMs: number | null,
  meter: MeterReading | null,
  nowMs: number,
): Pick<Window, "usedPct"> | null {
  const live = meter && meterIsLive(meter, nowMs) ? meter : null;
  const polledLive = polled && polled.resetsAt * 1000 > nowMs ? polled : null;
  if (live && (!polledLive || fetchedMs === null || live.atMs > fetchedMs)) return live;
  return polledLive;
}

function candidate(label: "5h" | "wk", w: Pick<Window, "usedPct"> | null): Candidate | null {
  if (!w) return null;
  return { label, leftPct: Math.max(0, Math.min(100, 100 - w.usedPct)) };
}

function pick(five: Candidate | null, week: Candidate | null): Candidate | null {
  if (!five || !week) return five ?? week;
  return week.leftPct < five.leftPct ? week : five;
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

/**
 * Builds the menu bar title. Per window, the newer of the poller snapshot and the ledger's
 * meter reading wins; a reading whose reset time has passed counts as unknown.
 */
export function menuTitle(
  s: QuotaSnapshot,
  meters: MeterReadings = NO_METERS,
  now: Date = new Date(),
): Title {
  if (s.state === "expired") return textOnly("Sign-in expired");
  if (s.state === "no-credentials") return textOnly("Sign in");
  const fetchedMs = s.fetchedAt === null ? null : Date.parse(s.fetchedAt);
  const nowMs = now.getTime();
  const chosen = pick(
    candidate("5h", freshest(s.fiveHour, fetchedMs, meters.fiveHour, nowMs)),
    candidate("wk", freshest(s.weekly, fetchedMs, meters.weekly, nowMs)),
  );
  if (!chosen) {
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

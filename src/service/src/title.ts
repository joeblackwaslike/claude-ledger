import type { QuotaSnapshot } from "./poller";
import type { Window } from "./quota";
import { T } from "./thresholds";

const AMBER_BELOW = 25;
const RED_BELOW = 10;

export type TitlePart = {
  window: "5h" | "wk";
  leftPct: number;
  level: "normal" | "amber" | "red";
  text: string;
};

export type Title = {
  text: string;
  window: "5h" | "wk" | null;
  leftPct: number | null;
  level: "normal" | "amber" | "red" | "none";
  badge: number;
  primaryText?: string;
  second?: TitlePart;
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

function order(
  five: Candidate | null,
  week: Candidate | null,
): { first: Candidate; other: Candidate | null } | null {
  if (!five || !week) {
    const only = five ?? week;
    return only && { first: only, other: null };
  }
  return week.leftPct < five.leftPct ? { first: week, other: five } : { first: five, other: week };
}

const levelFor = (leftPct: number): TitlePart["level"] =>
  leftPct < RED_BELOW ? "red" : leftPct < AMBER_BELOW ? "amber" : "normal";

const textOnly = (text: string): Title => ({
  text,
  window: null,
  leftPct: null,
  level: "none",
  badge: 0,
});

/**
 * Builds the menu bar title. It leads with the window that has the least left (5h on a tie) and
 * appends the other window as `second` when that one is also below the amber threshold.
 * Per window, the newer of the poller snapshot and the ledger's meter reading wins; a reading
 * whose reset time has passed counts as unknown.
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
  const ordered = order(
    candidate("5h", freshest(s.fiveHour, fetchedMs, meters.fiveHour, nowMs)),
    candidate("wk", freshest(s.weekly, fetchedMs, meters.weekly, nowMs)),
  );
  if (!ordered) {
    if (s.state === "starting") return textOnly("…");
    return textOnly("—");
  }
  const { first, other } = ordered;
  const primary = {
    text: `${first.label} ${Math.floor(first.leftPct)}%`,
    window: first.label,
    leftPct: first.leftPct,
    level: levelFor(first.leftPct),
    badge: 0,
  };
  if (!other || other.leftPct >= AMBER_BELOW) return primary;
  const secondText = `${other.label} ${Math.floor(other.leftPct)}%`;
  return {
    ...primary,
    text: `${primary.text} · ${secondText}`,
    primaryText: primary.text,
    second: {
      window: other.label,
      leftPct: other.leftPct,
      level: levelFor(other.leftPct),
      text: secondText,
    },
  };
}

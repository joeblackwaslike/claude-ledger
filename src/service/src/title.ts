import type { QuotaSnapshot } from "./poller";
import type { Window } from "./quota";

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

function candidate(label: "5h" | "wk", w: Window | null): Candidate | null {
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

export function menuTitle(s: QuotaSnapshot): Title {
  if (s.state === "expired") return textOnly("Sign-in expired");
  if (s.state === "no-credentials") return textOnly("Sign in");
  const chosen = pick(candidate("5h", s.fiveHour), candidate("wk", s.weekly));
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

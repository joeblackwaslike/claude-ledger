import {
  activeAlerts,
  burnProjections,
  latestFitUnits,
  latestResetsAt,
  latestSample,
} from "./alerts";
import type { Ledger } from "./ledger";
import { burnSeries } from "./pace";
import { formatTokens } from "./popover-data";
import { countedRows, norm19, rowWeight } from "./weights";

const HOUR = 36e5;
const MAX_INSIGHTS = 3;
const CONCENTRATION_SHARE = 0.4;
const MIN_CONCENTRATION_TOKENS = 100_000;
const TREND_DELTA = 0.5;
const NO_DATA = "not enough data yet";

export type Insight = {
  kind: "concentration" | "fanout" | "trend";
  lead: string;
  body: string;
  at: string;
};

export type Incidents = {
  open: number;
  worst: "warning" | "critical" | null;
  summary: string | null;
};

const pct = (x: number): number => Math.round(x * 100);

function sessionLabel(ledger: Ledger, sessionId: string): string {
  const r = ledger.db
    .query(
      "SELECT project, branch FROM usage WHERE session_id = ? AND (project IS NOT NULL OR branch IS NOT NULL) ORDER BY ts DESC LIMIT 1",
    )
    .get(sessionId) as { project: string | null; branch: string | null } | null;
  return [r?.project, r?.branch].filter(Boolean).join(" · ") || "an unnamed session";
}

function parseDetail(detail: string | null): Record<string, unknown> {
  try {
    const parsed: unknown = detail ? JSON.parse(detail) : {};
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function fanoutInsights(ledger: Ledger, now: Date): Insight[] {
  const from = new Date(now.getTime() - 6 * HOUR).toISOString();
  const rows = ledger.db
    .query(
      "SELECT key, last_ts AS lastTs, detail FROM alerts WHERE kind = 'fan_out' AND last_ts >= ? ORDER BY last_ts DESC",
    )
    .all(from) as { key: string; lastTs: string; detail: string | null }[];
  return rows.map((r) => {
    const subagents = parseDetail(r.detail).subagents;
    return {
      kind: "fanout",
      lead: `${typeof subagents === "number" ? subagents : "Many"} subagents in 10 minutes.`,
      body: `Spawned from ${sessionLabel(ledger, r.key)}. Check it is not looping.`,
      at: r.lastTs,
    };
  });
}

function concentrationLead(share: number): string {
  if (share >= 0.75) return "One session did most of the work.";
  if (share >= 0.5) return "One session did half the work.";
  return `One session did about ${pct(share)}% of the work.`;
}

function concentrationInsight(
  ledger: Ledger,
  now: Date,
  todayAllowance: number | null,
): Insight | null {
  const { weighting } = latestFitUnits(ledger);
  const from = new Date(now.getTime() - 6 * HOUR).toISOString();
  const bySession = new Map<string, { tokens: number; last: string }>();
  let total = 0;
  for (const r of countedRows(ledger, from, now.toISOString())) {
    const w = rowWeight(r, weighting);
    total += w;
    if (!r.sessionId) continue;
    const cur = bySession.get(r.sessionId) ?? { tokens: 0, last: r.ts };
    cur.tokens += w;
    if (r.ts > cur.last) cur.last = r.ts;
    bySession.set(r.sessionId, cur);
  }
  const top = [...bySession.entries()].sort((a, b) => b[1].tokens - a[1].tokens)[0];
  if (!top || total <= 0 || top[1].tokens < MIN_CONCENTRATION_TOKENS) return null;
  const share = top[1].tokens / total;
  if (share < CONCENTRATION_SHARE) return null;
  const ofToday =
    todayAllowance && todayAllowance > 0
      ? `, ${pct(top[1].tokens / todayAllowance)}% of today's allowance`
      : "";
  return {
    kind: "concentration",
    lead: concentrationLead(share),
    body: `${sessionLabel(ledger, top[0])} used ${formatTokens(top[1].tokens)}, ${pct(share)}% of the last 6 h${ofToday}.`,
    at: new Date(`${norm19(top[1].last)}Z`).toISOString(),
  };
}

function trendInsight(ledger: Ledger, now: Date): Insight | null {
  const s = burnSeries(ledger, now, 6);
  const d = s.delta30m;
  if (d === null || Math.abs(d) < TREND_DELTA) return null;
  const rising = d > 0;
  return {
    kind: "trend",
    lead: rising ? "Picking up fast." : "Quiet after a burst.",
    body: `Burn is ${formatTokens(s.ratePerHour)}/h, ${pct(Math.abs(d))}% ${rising ? "above" : "below"} 30 minutes ago.`,
    at: now.toISOString(),
  };
}

/** Up to three plain-language observations about recent usage, newest first. */
export function insights(
  ledger: Ledger,
  now: Date,
  todayAllowance: number | null = null,
): Insight[] {
  const found = [
    ...fanoutInsights(ledger, now),
    concentrationInsight(ledger, now, todayAllowance),
    trendInsight(ledger, now),
  ].filter((i): i is Insight => i !== null);
  return found.sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_INSIGHTS);
}

/** Verdict on the recent burn rate against the rate that lands on the weekly target. */
export function burnVerdict(ratePerHour: number, target: number | null): string {
  if (target === null) return NO_DATA;
  if (target <= 0) return ratePerHour > 0 ? "running hot" : "quiet right now";
  const multiple = ratePerHour / target;
  if (multiple < 0.5) return "quiet right now";
  return multiple <= 1.2 ? "on pace" : "running hot";
}

const clockText = (d: Date, now: Date): string =>
  d
    .toLocaleString(
      "en-US",
      d.getTime() - now.getTime() > 24 * HOUR
        ? { weekday: "short", hour: "numeric" }
        : { hour: "numeric" },
    )
    .replace(/\s/g, " ");

function runsOutText(ledger: Ledger, now: Date): string | null {
  const s = latestSample(ledger, "7d");
  const resetsAt = s ? (s.resetsAt ?? latestResetsAt(ledger, "7d")) : null;
  if (!s || !resetsAt) return null;
  const { tpp, weighting } = latestFitUnits(ledger);
  const burn = burnProjections(ledger, now, s.utilization, resetsAt, tpp, weighting);
  if (!burn) return null;
  const projection = Math.max(burn.sixHourQualified ? burn.projection6 : 0, burn.projection24);
  if (projection <= 1 || s.utilization >= 1 || projection <= s.utilization) return null;
  const hoursToReset = (resetsAt * 1000 - now.getTime()) / HOUR;
  const hoursToEmpty = ((1 - s.utilization) * hoursToReset) / (projection - s.utilization);
  if (!Number.isFinite(hoursToEmpty) || hoursToEmpty < 0) return null;
  return ` · quota runs out ~${clockText(new Date(now.getTime() + hoursToEmpty * HOUR), now)}`;
}

/** Open alerts as a banner summary. Severity is a flat `warning` until real incidents exist. */
export function incidents(ledger: Ledger, now: Date): Incidents {
  const open = activeAlerts(ledger).length;
  if (open === 0) return { open, worst: null, summary: null };
  const count = `${open} active alert${open === 1 ? "" : "s"}`;
  return { open, worst: "warning", summary: `${count}${runsOutText(ledger, now) ?? ""}` };
}

import { burnProjections, latestFitUnits, latestResetsAt, latestSample } from "./alerts";
import { allowance, nyDayStart, usedSince, weekdayShares } from "./budget";
import type { Ledger } from "./ledger";
import { assignColors } from "./project-colors";
import { countedRows, norm19, rowWeight, type Weighting, weightedTokens } from "./weights";

const MIN = 6e4;
const HOUR = 36e5;
const DAY = 24 * HOUR;
const QUARTER = 15 * MIN;
const NO_DATA = "not enough data yet";
const SPARK_BUCKETS = 24;
const ACTIVE_WINDOW_MS = 2 * HOUR;
const MIN_FIVE_HOUR_FRACTION = 0.05;
const FIVE_HOUR_STALE_MS = 15 * MIN;
const UNATTRIBUTED = "\u0000none";
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/i;

export type HistBucket = { t0: string; t1: string; tokens: number };

export type Meter = {
  label: string;
  used: number;
  allowance: number | null;
  percent: number | null;
  multiple: number | null;
  verdict: string;
  meta: [string, string];
  hist: HistBucket[] | null;
  note: string | null;
  projectionPercent?: number | null;
};

export type ProjectRow = {
  name: string;
  color: number | null;
  tokens: number;
  share: number;
  spark: number[];
  temp: boolean;
  count?: number;
};

export type ProjectsView = { active: number; rows: ProjectRow[] };

type WeekContext = {
  utilization: number;
  resetsAt: number;
  tpp: number;
  weighting: Weighting;
};

function weekContext(ledger: Ledger): WeekContext | null {
  const s = latestSample(ledger, "7d");
  const resetsAt = s ? (s.resetsAt ?? latestResetsAt(ledger, "7d")) : null;
  if (!s || !resetsAt) return null;
  return { utilization: s.utilization, resetsAt, ...latestFitUnits(ledger) };
}

/** Formats a token count as `53.5M`, `0.8M` or `<0.1M`. */
export function formatTokens(n: number): string {
  if (n <= 0) return "0M";
  const m = n / 1e6;
  if (m < 0.1) return "<0.1M";
  return m >= 100 ? `${Math.round(m)}M` : `${m.toFixed(1)}M`;
}

const resetText = (resetsAtSec: number): string =>
  `resets ${new Date(resetsAtSec * 1000).toLocaleString("en-US", { weekday: "short", hour: "numeric" })}`;

function histogram(
  ledger: Ledger,
  startMs: number,
  bucketMs: number,
  count: number,
  weighting: Weighting,
): HistBucket[] {
  const tokens = new Array<number>(count).fill(0);
  const endMs = startMs + count * bucketMs;
  for (const r of countedRows(
    ledger,
    new Date(startMs).toISOString(),
    new Date(endMs).toISOString(),
  )) {
    const idx = Math.floor((Date.parse(`${norm19(r.ts)}Z`) - startMs) / bucketMs);
    if (idx >= 0 && idx < count) tokens[idx] = (tokens[idx] ?? 0) + rowWeight(r, weighting);
  }
  return tokens.map((t, i) => ({
    t0: new Date(startMs + i * bucketMs).toISOString(),
    t1: new Date(startMs + (i + 1) * bucketMs).toISOString(),
    tokens: t,
  }));
}

function paceVerdict(multiple: number | null, weekOver: boolean): string {
  if (multiple === null) return NO_DATA;
  if (multiple < 0.8) return "light day";
  if (multiple <= 1.2) return "on pace";
  return weekOver ? "over budget" : "burst, week absorbs it";
}

function fiveHourVerdict(multiple: number | null): string {
  if (multiple === null) return NO_DATA;
  if (multiple < 0.8) return "light day";
  return multiple <= 1.2 ? "on pace" : "over pace";
}

const emptyMeter = (label: string, hist: HistBucket[] | null = null): Meter => ({
  label,
  used: 0,
  allowance: null,
  percent: null,
  multiple: null,
  verdict: NO_DATA,
  meta: ["", ""],
  hist,
  note: null,
});

function weekProjection(ledger: Ledger, now: Date, c: WeekContext): number | null {
  const burn = burnProjections(ledger, now, c.utilization, c.resetsAt, c.tpp, c.weighting);
  if (!burn) return null;
  return (burn.sixHourQualified ? burn.projection6 : burn.projection24) * 100;
}

const weekVerdict = (projection: number | null): string => {
  if (projection === null) return NO_DATA;
  if (projection < 85) return "under target";
  return projection <= 100 ? "on target" : "over target";
};

/** The 7-day quota meter: used and allowance in tokens, projection at reset, and the verdict against target. */
export function weekMeter(ledger: Ledger, now: Date): Meter {
  const c = weekContext(ledger);
  if (!c) return emptyMeter("Week");
  const used = weightedTokens(
    ledger,
    new Date((c.resetsAt - 7 * 86_400) * 1000).toISOString(),
    now.toISOString(),
    c.weighting,
  ).total;
  const total = used + Math.max(0, (1 - c.utilization) * 100 * c.tpp);
  const projection = weekProjection(ledger, now, c);
  return {
    label: "Week",
    used,
    allowance: total,
    percent: c.utilization * 100,
    multiple: null,
    verdict: weekVerdict(projection),
    meta: [`${formatTokens(used)} / ${formatTokens(total)}`, resetText(c.resetsAt)],
    hist: null,
    note: projection === null ? null : `Heading for ~${Math.round(projection)}% at reset.`,
    projectionPercent: projection,
  };
}

function weekIsOver(ledger: Ledger, now: Date, c: WeekContext): boolean {
  return weekVerdict(weekProjection(ledger, now, c)) === "over target";
}

/** Today's usage against the day's allowance, with 24 hourly buckets since New York midnight. */
export function todayMeter(
  ledger: Ledger,
  now: Date,
  shares: () => number[] = () => weekdayShares(ledger, now),
): Meter {
  const dayStart = nyDayStart(now);
  const c = weekContext(ledger);
  const weighting = c?.weighting ?? latestFitUnits(ledger).weighting;
  const hist = histogram(ledger, dayStart.getTime(), HOUR, 24, weighting);
  const used = usedSince(ledger, dayStart, now, weighting);
  if (!c) return { ...emptyMeter("Today", hist), used };
  const day = allowance({
    now,
    utilization: c.utilization,
    resetsAt: c.resetsAt,
    tpp: c.tpp,
    used,
    shares: shares(),
  });
  const multiple = day.allowanceToday > 0 ? used / day.allowanceToday : null;
  return {
    label: "Today",
    used,
    allowance: day.allowanceToday,
    percent: multiple === null ? null : multiple * 100,
    multiple,
    verdict: paceVerdict(multiple, weekIsOver(ledger, now, c)),
    meta: [
      `${formatTokens(used)} / ${formatTokens(day.allowanceToday)}`,
      `${formatTokens(day.left)} left`,
    ],
    hist,
    note: null,
  };
}

function fiveHourMeter(ledger: Ledger, now: Date, c: WeekContext | null): Meter | null {
  const five = latestSample(ledger, "5h");
  if (!five?.resetsAt || five.resetsAt * 1000 <= now.getTime()) return null;
  const startMs = (five.resetsAt - 5 * 3600) * 1000;
  const weighting = c?.weighting ?? latestFitUnits(ledger).weighting;
  const used = usedSince(ledger, new Date(startMs), now, weighting);
  const elapsed = (now.getTime() - startMs) / (5 * HOUR);
  const stale = !(now.getTime() - Date.parse(`${norm19(five.ts)}Z`) <= FIVE_HOUR_STALE_MS);
  const multiple =
    !stale && elapsed >= MIN_FIVE_HOUR_FRACTION ? five.utilization / Math.min(elapsed, 1) : null;
  return {
    label: "5h",
    used,
    allowance: null,
    percent: stale ? null : five.utilization * 100,
    multiple,
    verdict: fiveHourVerdict(multiple),
    meta: [formatTokens(used), resetText(five.resetsAt)],
    hist: histogram(ledger, startMs, QUARTER, 20, weighting),
    note: null,
  };
}

/** The short-window meter: the 5-hour quota window when sampled, otherwise a rolling 6-hour view. */
export function shortMeter(
  ledger: Ledger,
  now: Date,
  shares: () => number[] = () => weekdayShares(ledger, now),
): Meter {
  const c = weekContext(ledger);
  const five = fiveHourMeter(ledger, now, c);
  if (five) return five;
  const weighting = c?.weighting ?? latestFitUnits(ledger).weighting;
  const hist = histogram(ledger, now.getTime() - 6 * HOUR, QUARTER, 24, weighting);
  const used = hist.reduce((sum, b) => sum + b.tokens, 0);
  if (!c) return { ...emptyMeter("6h", hist), used };
  const slice = allowance({
    now,
    utilization: c.utilization,
    resetsAt: c.resetsAt,
    tpp: c.tpp,
    used,
    shares: shares(),
    sliceHours: 6,
  });
  const multiple = slice.allowanceToday > 0 ? used / slice.allowanceToday : null;
  return {
    label: "6h",
    used,
    allowance: slice.allowanceToday,
    percent: multiple === null ? null : multiple * 100,
    multiple,
    verdict: paceVerdict(multiple, weekIsOver(ledger, now, c)),
    meta: [
      `${formatTokens(used)} / ${formatTokens(slice.allowanceToday)}`,
      `${formatTokens(slice.left)} left`,
    ],
    hist,
    note: null,
  };
}

const isTempFolder = (name: string): boolean => ULID.test(name);

function activeProjectCount(ledger: Ledger, now: Date): number {
  const names = new Set<string>();
  const from = new Date(now.getTime() - ACTIVE_WINDOW_MS).toISOString();
  for (const r of countedRows(ledger, from, now.toISOString())) {
    if (r.project) names.add(isTempFolder(r.project) ? "\u0000temp" : r.project);
  }
  return names.size;
}

function rangeStart(ledger: Ledger, now: Date, range: "6h" | "today" | "week"): Date {
  if (range === "6h") return new Date(now.getTime() - 6 * HOUR);
  if (range === "today") return nyDayStart(now);
  const resetsAt = weekContext(ledger)?.resetsAt;
  return new Date(resetsAt ? (resetsAt - 7 * 86_400) * 1000 : now.getTime() - 7 * DAY);
}

type Acc = { name: string; tokens: number; spark: number[] };

/** Per-project usage over the range, biggest first, with stable colors, temp folders merged into one row and projectless usage as `unattributed`. */
export function projects(ledger: Ledger, now: Date, range: "6h" | "today" | "week"): ProjectsView {
  const from = rangeStart(ledger, now, range);
  const { weighting } = latestFitUnits(ledger);
  const span = Math.max(1, now.getTime() - from.getTime());
  const byName = new Map<string, Acc>();
  const tempNames = new Set<string>();
  for (const r of countedRows(ledger, from.toISOString(), now.toISOString())) {
    const project = r.project || null;
    const temp = project !== null && isTempFolder(project);
    if (temp && project) tempNames.add(project);
    const key = project === null ? UNATTRIBUTED : temp ? "\u0000temp" : project;
    const acc = byName.get(key) ?? {
      name: project ?? "unattributed",
      tokens: 0,
      spark: new Array<number>(SPARK_BUCKETS).fill(0),
    };
    const w = rowWeight(r, weighting);
    acc.tokens += w;
    const idx = Math.min(
      SPARK_BUCKETS - 1,
      Math.floor(((Date.parse(`${norm19(r.ts)}Z`) - from.getTime()) / span) * SPARK_BUCKETS),
    );
    if (idx >= 0) acc.spark[idx] = (acc.spark[idx] ?? 0) + w;
    byName.set(key, acc);
  }
  const total = [...byName.values()].reduce((sum, a) => sum + a.tokens, 0);
  const named = [...byName.entries()]
    .filter(([key]) => !key.startsWith("\u0000"))
    .map(([, a]) => a.name);
  const colors = assignColors(ledger, named, now);
  const rows = [...byName.entries()].map(([key, a]): ProjectRow => {
    const temp = key === "\u0000temp";
    return {
      name: temp ? `temp folders (${tempNames.size})` : a.name,
      color: key.startsWith("\u0000") ? null : (colors.get(a.name) ?? null),
      tokens: a.tokens,
      share: total > 0 ? a.tokens / total : 0,
      spark: a.spark,
      temp,
      ...(temp ? { count: tempNames.size } : {}),
    };
  });
  rows.sort((a, b) => b.tokens - a.tokens);
  return { active: activeProjectCount(ledger, now), rows };
}

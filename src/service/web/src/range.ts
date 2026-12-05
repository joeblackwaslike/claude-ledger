const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export type Range = [number, number];

const REL: [string, string, number][] = [
  ["30m", "Past 30 minutes", 30 * MIN],
  ["1h", "Past 1 hour", HOUR],
  ["4h", "Past 4 hours", 4 * HOUR],
  ["8h", "Past 8 hours", 8 * HOUR],
  ["1d", "Past 1 day", DAY],
  ["2d", "Past 2 days", 2 * DAY],
  ["1w", "Past 1 week", 7 * DAY],
];

const dayStart = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

const prevDayStart = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1).getTime();
};

const weekStart = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime();
};

export type Preset = { key: string; label: string; range: (now: number) => Range };

/** Range presets in menu order: rolling windows, then calendar days and the week so far. */
export const PRESETS: Preset[] = [
  ...REL.map(([key, label, ms]) => ({
    key,
    label,
    range: (now: number): Range => [now - ms, now],
  })),
  { key: "today", label: "Today", range: (now) => [dayStart(now), now] },
  { key: "yesterday", label: "Yesterday", range: (now) => [prevDayStart(now), dayStart(now)] },
  { key: "week", label: "This week", range: (now) => [weekStart(now), now] },
];

const UNIT_MS: Record<string, number> = { m: MIN, h: HOUR, d: DAY, w: 7 * DAY };
const REL_RE =
  /^(?:past\s+|last\s+)?(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|wk|weeks?)$/;
const MONTH_NAMES = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const CLOCK_RE = /^(?:([a-z]{3})\w*\s+(\d{1,2})\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/;

function clock(text: string, base: number): number | null {
  const m = CLOCK_RE.exec(text);
  if (!m) return null;
  const month = m[1] ? MONTH_NAMES.indexOf(m[1]) : null;
  if (month === -1) return null;
  const hourText = Number(m[3]);
  const minute = m[4] ? Number(m[4]) : 0;
  const hour = m[5] ? (hourText % 12) + (m[5] === "pm" ? 12 : 0) : hourText;
  if (hour > 23 || minute > 59 || (m[5] && (hourText < 1 || hourText > 12))) return null;
  const b = new Date(base);
  return new Date(
    b.getFullYear(),
    month ?? b.getMonth(),
    m[2] ? Number(m[2]) : b.getDate(),
    hour,
    minute,
  ).getTime();
}

/** Reads a typed range (`3h`, `Past 4 hours`, `yesterday`, `Nov 12 9am - 5pm`) in local time relative to `now`; returns null when it does not parse. */
export function parseRange(text: string, now: number): Range | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  const rel = REL_RE.exec(t);
  if (rel) {
    const unit = UNIT_MS[(rel[2] ?? "")[0] ?? ""];
    if (unit === undefined) return null;
    const from = now - Number(rel[1]) * unit;
    return Number.isNaN(new Date(from).getTime()) ? null : [from, now];
  }
  const preset = PRESETS.find((p) => p.label.toLowerCase() === t);
  if (preset) return preset.range(now);
  const parts = t.split(/\s+(?:-|–|to)\s+/);
  if (parts.length !== 2) return null;
  const from = clock(parts[0] ?? "", now);
  const to = from === null ? null : clock(parts[1] ?? "", from);
  return from !== null && to !== null && to > from ? [from, to] : null;
}

/** Moves a range one window earlier (`-1`) or later (`1`) by its own length. */
export function shift(r: Range, dir: -1 | 1): Range {
  const span = r[1] - r[0];
  return [r[0] + dir * span, r[1] + dir * span];
}

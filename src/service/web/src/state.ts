import type { StartupRow } from "../../src/startup/list";

export const COLUMNS = ["startup", "cacheWrite", "input", "output", "turns"] as const;
export type Column = (typeof COLUMNS)[number];
export type Bounds = { min?: number; max?: number };

export type ViewState = {
  tab: "startup";
  from: string | null;
  to: string | null;
  /** True while the range follows the service default instead of a user-picked one. It is resolved afresh on every page load, and the window reloads when it is reopened, so a moving range needs no timer. */
  moving: boolean;
  project: string | null;
  kind: "session" | "subagent";
  sort: "tokens" | "time";
  filters: Partial<Record<Column, Bounds>>;
  sel: string | null;
};

const BOUNDS_RE = /^(\d*\.?\d*)-(\d*\.?\d*)$/;

const validIso = (v: string | null): string | null =>
  v !== null && !Number.isNaN(Date.parse(v)) ? v : null;

const num = (s: string | undefined): number | undefined => {
  if (!s || s === ".") return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
};

function decodeBounds(text: string | null): Bounds | null {
  const m = text === null ? null : BOUNDS_RE.exec(text);
  if (!m) return null;
  const min = num(m[1]);
  const max = num(m[2]);
  if (min === undefined && max === undefined) return null;
  return { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
}

const plain = (n: number): string =>
  Math.min(Math.max(0, n), Number.MAX_SAFE_INTEGER).toLocaleString("en-US", {
    useGrouping: false,
    maximumFractionDigits: 20,
  });

/** Encodes view state as a URL hash body (no leading `#`); defaults are omitted, and a moving range leaves its resolved bounds out so the next load picks a fresh window. */
export function encodeHash(s: ViewState): string {
  const p = new URLSearchParams();
  if (!s.moving && s.from !== null && s.to !== null) {
    p.set("from", s.from);
    p.set("to", s.to);
  }
  if (s.project !== null) p.set("project", s.project);
  if (s.kind !== "session") p.set("kind", s.kind);
  if (s.sort !== "tokens") p.set("sort", s.sort);
  for (const c of COLUMNS) {
    const b = s.filters[c];
    if (b && (b.min !== undefined || b.max !== undefined))
      p.set(
        c,
        `${b.min === undefined ? "" : plain(b.min)}-${b.max === undefined ? "" : plain(b.max)}`,
      );
  }
  if (s.sel !== null) p.set("sel", s.sel);
  return p.toString();
}

/** Decodes a hash (with or without `#`); anything unreadable falls back to the default for that field and never throws. */
export function decodeHash(hash: string): ViewState {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const from = validIso(p.get("from"));
  const to = validIso(p.get("to"));
  const both = from !== null && to !== null;
  const filters: ViewState["filters"] = {};
  for (const c of COLUMNS) {
    const b = decodeBounds(p.get(c));
    if (b) filters[c] = b;
  }
  return {
    tab: "startup",
    from: both ? from : null,
    to: both ? to : null,
    moving: !both,
    project: p.get("project"),
    kind: p.get("kind") === "subagent" ? "subagent" : "session",
    sort: p.get("sort") === "time" ? "time" : "tokens",
    filters,
    sel: p.get("sel") || null,
  };
}

/** Identifies a list row: the session id, or `sessionId/agentId` for a subagent. */
export function rowKey(r: Pick<StartupRow, "sessionId" | "agentId">): string {
  return r.agentId === null ? r.sessionId : `${r.sessionId}/${r.agentId}`;
}

const passes = (v: number | null, b: Bounds | undefined): boolean => {
  if (!b || (b.min === undefined && b.max === undefined)) return true;
  if (v === null) return false;
  return (b.min === undefined || v >= b.min) && (b.max === undefined || v <= b.max);
};

/** Applies the numeric filters (a null value fails any filter on its column) and sorts by startup size with nulls last, or by start time, newest first. */
export function applyFilters(rows: StartupRow[], s: ViewState): StartupRow[] {
  const kept = rows.filter((r) => COLUMNS.every((c) => passes(r[c], s.filters[c])));
  if (s.sort === "time") return kept.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  return kept.sort((a, b) => {
    if (a.startup === null || b.startup === null)
      return a.startup === b.startup ? 0 : a.startup === null ? 1 : -1;
    return b.startup - a.startup;
  });
}

import type { Ledger } from "../ledger";
import { T } from "../thresholds";
import type { ProfileStatus } from "./types";

export type StartupRow = {
  sessionId: string;
  agentId: string | null;
  agentType: string | null;
  parentSessionId: string | null;
  project: string | null;
  ts: string;
  model: string | null;
  startup: number | null;
  cacheWrite: number | null;
  input: number | null;
  cacheReadShare: number | null;
  output: number;
  turns: number;
  status: ProfileStatus | "pending" | "no-first-reply";
  spike: number | null;
};

export type StartupQuery = {
  from: string;
  to: string;
  project?: string | null;
  kind: "session" | "subagent";
};

export const NO_PROJECT = "(no project)";

const DAY_MS = 864e5;
const RANGE_MS = DAY_MS;

const sizeOf = (
  t: string,
) => `CASE WHEN ${t}input IS NULL AND ${t}cache_write_5m IS NULL AND ${t}cache_write_1h IS NULL AND ${t}cache_read IS NULL
    THEN NULL
    ELSE coalesce(${t}input, 0) + coalesce(${t}cache_write_5m, 0) + coalesce(${t}cache_write_1h, 0) + coalesce(${t}cache_read, 0)
  END`;

type Raw = {
  session_id: string;
  agent_id: string | null;
  agent_type: string | null;
  parent_session_id: string | null;
  project: string | null;
  first_ts: string;
  startup_ts: string | null;
  model: string | null;
  size: number | null;
  input: number | null;
  cache_write: number | null;
  cache_read: number | null;
  output: number;
  turns: number;
  profile_status: ProfileStatus | null;
};

const LIST = `
SELECT a.*, p.status AS profile_status
FROM (
  SELECT u.session_id, u.agent_id,
    max(u.agent_type) AS agent_type,
    max(u.parent_session_id) AS parent_session_id,
    max(u.project) AS project,
    min(u.ts) AS first_ts,
    max(CASE WHEN u.kind = 'startup' THEN u.ts END) AS startup_ts,
    coalesce(max(CASE WHEN u.kind = 'startup' THEN u.model END), max(u.model)) AS model,
    max(CASE WHEN u.kind = 'startup' THEN ${sizeOf("u.")} END) AS size,
    max(CASE WHEN u.kind = 'startup' THEN u.input END) AS input,
    max(CASE WHEN u.kind = 'startup' THEN coalesce(u.cache_write_5m, 0) + coalesce(u.cache_write_1h, 0) END) AS cache_write,
    max(CASE WHEN u.kind = 'startup' THEN u.cache_read END) AS cache_read,
    coalesce(sum(u.output), 0) AS output,
    count(*) AS turns
  FROM usage u INDEXED BY usage_ts
  WHERE u.source = 'transcript' AND u.session_id IS NOT NULL AND u.ts >= ?1
    AND (u.agent_id IS NULL) = (?3 = 'session')
  GROUP BY u.session_id, coalesce(u.agent_id, '')
  HAVING coalesce(max(CASE WHEN u.kind = 'startup' THEN u.ts END), min(u.ts)) >= ?1
    AND coalesce(max(CASE WHEN u.kind = 'startup' THEN u.ts END), min(u.ts)) < ?2
) a
LEFT JOIN startup_profiles p ON p.session_id = a.session_id AND p.agent_id = coalesce(a.agent_id, '')`;

const EARLIER =
  "SELECT 1 FROM usage WHERE source = 'transcript' AND session_id = ? AND coalesce(agent_id, '') = ? AND ts < ? LIMIT 1";

const BASELINE = `
SELECT ts, agent_type, project, agent_id IS NULL AS main, ${sizeOf("")} AS size
FROM usage
WHERE source = 'transcript' AND kind = 'startup' AND session_id IS NOT NULL
  AND ts >= ? AND ts < ?
ORDER BY ts`;

const iso = (ms: number) => new Date(ms).toISOString();

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

type Baseline = {
  ts: string;
  agent_type: string | null;
  project: string | null;
  main: number;
  size: number | null;
};

type Sample = { ts: string; size: number };

const groupKey = (main: boolean, agentType: string | null, project: string | null) =>
  JSON.stringify([main, main ? null : agentType, project]);

function groupBaseline(rows: Baseline[]): Map<string, Sample[]> {
  const groups = new Map<string, Sample[]>();
  for (const h of rows) {
    if (h.size === null) continue;
    const k = groupKey(h.main === 1, h.agent_type, h.project);
    const g = groups.get(k) ?? [];
    g.push({ ts: h.ts, size: h.size });
    groups.set(k, g);
  }
  return groups;
}

function lowerBound(xs: Sample[], ts: string): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((xs[mid]?.ts ?? "") < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function spikeOf(groups: Map<string, Sample[]>, r: Raw): number | null {
  if (r.size === null || r.size === 0 || !r.startup_ts) return null;
  const same = groups.get(groupKey(r.agent_id === null, r.agent_type, r.project));
  if (!same) return null;
  const since = iso(Date.parse(r.startup_ts) - T.startupSpikeDays * DAY_MS);
  const window = same.slice(lowerBound(same, since), lowerBound(same, r.startup_ts));
  if (window.length < T.startupSpikeMinRows) return null;
  const mid = median(window.map((h) => h.size));
  if (mid <= 0) return null;
  const multiple = r.size / mid;
  return multiple >= T.startupSpikeFactor ? multiple : null;
}

function toRow(r: Raw, history: Map<string, Sample[]>): StartupRow {
  const hasStartup = r.startup_ts !== null;
  return {
    sessionId: r.session_id,
    agentId: r.agent_id,
    agentType: r.agent_type,
    parentSessionId: r.parent_session_id,
    project: r.project,
    ts: r.startup_ts ?? r.first_ts,
    model: r.model,
    startup: hasStartup ? r.size : null,
    cacheWrite: hasStartup ? r.cache_write : null,
    input: hasStartup ? r.input : null,
    cacheReadShare: hasStartup && r.size && r.cache_read !== null ? r.cache_read / r.size : null,
    output: r.output,
    turns: r.turns,
    status: hasStartup ? (r.profile_status ?? "pending") : "no-first-reply",
    spike: hasStartup ? spikeOf(history, r) : null,
  };
}

/** Lists the sessions or subagents that started in `[from, to)`, with startup sizes, totals, profile status and spike multiples, newest first. */
export function startupList(ledger: Ledger, q: StartupQuery): StartupRow[] {
  const earlier = ledger.db.query(EARLIER);
  const raws = (ledger.db.query(LIST).all(q.from, q.to, q.kind) as Raw[]).filter(
    (r) => r.startup_ts !== null || !earlier.get(r.session_id, r.agent_id ?? "", q.from),
  );
  const history = groupBaseline(
    ledger.db
      .query(BASELINE)
      .all(iso(Date.parse(q.from) - T.startupSpikeDays * DAY_MS), q.to) as Baseline[],
  );
  const wantProject = q.project === undefined || q.project === null ? undefined : q.project;
  return raws
    .map((r) => toRow(r, history))
    .filter((r) => r.ts >= q.from && r.ts < q.to)
    .filter(
      (r) =>
        wantProject === undefined ||
        (wantProject === NO_PROJECT ? r.project === null : r.project === wantProject),
    )
    .sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
}

/** Picks a 24-hour range ending just after the newest main session's startup, with that session selected, so the selection is always inside the startup-time listing; an empty ledger gets the last 24 hours and no selection. */
export function defaultRange(ledger: Ledger): {
  from: string;
  to: string;
  selected: { sessionId: string; agentId: null } | null;
} {
  const latest = ledger.db
    .query(
      "SELECT session_id, ts FROM usage WHERE source = 'transcript' AND kind = 'startup' AND session_id IS NOT NULL AND agent_id IS NULL ORDER BY ts DESC LIMIT 1",
    )
    .get() as { session_id: string; ts: string } | null;
  const end = (latest ? Date.parse(latest.ts) : Date.now()) + 1;
  return {
    from: iso(end - RANGE_MS),
    to: iso(end),
    selected: latest ? { sessionId: latest.session_id, agentId: null } : null,
  };
}

import { allowance, nyDayStart, usedSince, weekdayShares } from "./budget";
import { DEFAULT_TPP } from "./fit";
import type { Ledger } from "./ledger";
import { mutedUntil } from "./mute";
import type { Notifier } from "./notify";
import { T } from "./thresholds";
import {
  type CountedRow,
  countedRows,
  norm19,
  rowWeight,
  WEIGHTINGS,
  type Weighting,
} from "./weights";

export type AlertKind =
  | "pace"
  | "five_hour"
  | "runaway_rate"
  | "fan_out"
  | "repeat_tool"
  | "source_spike";

export type Condition = { kind: AlertKind; key: string; detail: Record<string, unknown> };
export type { Notifier };

const MIN = 6e4;
const HOUR = 36e5;
const DAY = 24 * HOUR;
const BUCKET_MS = T.windowMin * MIN;

export type Sample = { ts: string; utilization: number; resetsAt: number | null };

export function latestSample(ledger: Ledger, window: string): Sample | null {
  return ledger.db
    .query(
      "SELECT ts, utilization, resets_at AS resetsAt FROM meter_samples WHERE window = ? AND utilization IS NOT NULL ORDER BY ts DESC LIMIT 1",
    )
    .get(window) as Sample | null;
}

/** The newest known reset time (epoch seconds) for a window, skipping samples that did not carry one. */
export function latestResetsAt(ledger: Ledger, window: string): number | null {
  const r = ledger.db
    .query(
      "SELECT resets_at AS resetsAt FROM meter_samples WHERE window = ? AND utilization IS NOT NULL AND resets_at IS NOT NULL ORDER BY ts DESC LIMIT 1",
    )
    .get(window) as { resetsAt: number } | null;
  return r?.resetsAt ?? null;
}

const isFresh = (s: Sample, now: Date): boolean =>
  now.getTime() - Date.parse(`${norm19(s.ts)}Z`) <= T.staleSampleMs;

export function latestFitUnits(ledger: Ledger): { tpp: number; weighting: Weighting } {
  const r = ledger.db
    .query("SELECT tpp, weighting FROM fit_runs ORDER BY ts DESC LIMIT 1")
    .get() as { tpp: number | null; weighting: string | null } | null;
  const tpp = r?.tpp;
  if (tpp == null || !Number.isFinite(tpp) || tpp <= 0)
    return { tpp: DEFAULT_TPP, weighting: "cost" };
  return { tpp, weighting: WEIGHTINGS.find((x) => x === r?.weighting) ?? "cost" };
}

export function burnProjections(
  ledger: Ledger,
  now: Date,
  utilization: number,
  resetsAt: number,
  tpp: number,
  weighting: Weighting,
): { projection6: number; sixHourQualified: boolean; projection24: number; used24: number } | null {
  const hoursToReset = (resetsAt * 1000 - now.getTime()) / HOUR;
  if (hoursToReset <= 0) return null;
  const used6 = usedSince(ledger, new Date(now.getTime() - 6 * HOUR), now, weighting);
  const used24 = usedSince(ledger, new Date(now.getTime() - DAY), now, weighting);
  const project = (perHour: number) => utilization + (perHour * hoursToReset) / (tpp * 100);
  const sixHourQualified = used6 >= T.sixHourMinTokens;
  return {
    projection6: sixHourQualified ? project(used6 / 6) : 0,
    sixHourQualified,
    projection24: project(used24 / 24),
    used24,
  };
}

function paceCondition(ledger: Ledger, now: Date): Condition[] {
  const s = latestSample(ledger, "7d");
  if (!s?.resetsAt || !isFresh(s, now)) return [];
  const { tpp, weighting } = latestFitUnits(ledger);
  const burn = burnProjections(ledger, now, s.utilization, s.resetsAt, tpp, weighting);
  if (!burn) return [];
  const { projection6, projection24, used24 } = burn;
  const dailyBudget = allowance({
    now,
    utilization: s.utilization,
    resetsAt: s.resetsAt,
    tpp,
    used: 0,
    shares: weekdayShares(ledger, now),
  }).allowanceToday;
  const burnRatio = dailyBudget > 0 ? used24 / dailyBudget : 0;
  const projection = Math.max(projection6, projection24);
  if (projection <= T.paceProjectionLimit && burnRatio <= T.paceBurnRatio) return [];
  return [
    {
      kind: "pace",
      key: "7d",
      detail: {
        projection: Number(projection.toFixed(3)),
        burnRatio: Number(burnRatio.toFixed(3)),
        utilization: s.utilization,
      },
    },
  ];
}

function fiveHourCondition(ledger: Ledger, now: Date): Condition[] {
  const s = latestSample(ledger, "5h");
  if (!s || !isFresh(s, now) || s.utilization < T.fiveHourPct) return [];
  return [{ kind: "five_hour", key: "5h", detail: { utilization: s.utilization } }];
}

const groupKey = (r: CountedRow): string => `${r.sessionId}\u0000${r.agentId ?? "main"}`;
const bucketOf = (ts: string): number => Math.floor(Date.parse(`${norm19(ts)}Z`) / BUCKET_MS);

function p95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)] ?? 0;
}

function runawayConditions(rows: CountedRow[], now: Date): Condition[] {
  const windowStart = norm19(new Date(now.getTime() - BUCKET_MS).toISOString());
  const nowKey = norm19(now.toISOString());
  const recent = new Map<string, { tokens: number; sessionId: string; agentId: string }>();
  const history = new Map<string, Map<number, number>>();
  for (const r of rows) {
    if (!r.sessionId) continue;
    const key = groupKey(r);
    const w = rowWeight(r);
    if (norm19(r.ts) >= windowStart) {
      if (norm19(r.ts) >= nowKey) continue;
      const cur = recent.get(key) ?? {
        tokens: 0,
        sessionId: r.sessionId,
        agentId: r.agentId ?? "main",
      };
      cur.tokens += w;
      recent.set(key, cur);
    } else {
      const buckets = history.get(key) ?? new Map<number, number>();
      const b = bucketOf(r.ts);
      buckets.set(b, (buckets.get(b) ?? 0) + w);
      history.set(key, buckets);
    }
  }
  const out: Condition[] = [];
  for (const [key, cur] of recent) {
    if (cur.tokens <= T.runawayMinTokens10m) continue;
    const peers: number[] = [];
    for (const [k, buckets] of history)
      if (k !== key) for (const v of buckets.values()) peers.push(v / T.windowMin);
    if (peers.length === 0) continue;
    const peerP95 = p95(peers);
    const rate = cur.tokens / T.windowMin;
    if (rate <= T.runawayFactor * peerP95) continue;
    out.push({
      kind: "runaway_rate",
      key: cur.agentId === "main" ? cur.sessionId : `${cur.sessionId}:${cur.agentId}`,
      detail: {
        sessionId: cur.sessionId,
        tokens10m: Math.round(cur.tokens),
        ratePerMin: Math.round(rate),
        p95PerMin: Math.round(peerP95),
      },
    });
  }
  return out;
}

function fanOutConditions(rows: CountedRow[], now: Date): Condition[] {
  const windowStart = norm19(new Date(now.getTime() - BUCKET_MS).toISOString());
  const first = new Map<string, string>();
  for (const r of rows) {
    if (!r.sessionId || !r.agentId) continue;
    const k = `${r.sessionId}\u0000${r.agentId}`;
    const cur = first.get(k);
    if (cur === undefined || r.ts < cur) first.set(k, r.ts);
  }
  const perSession = new Map<string, number>();
  for (const [k, ts] of first) {
    if (norm19(ts) < windowStart) continue;
    const sid = k.split("\u0000")[0] ?? "";
    perSession.set(sid, (perSession.get(sid) ?? 0) + 1);
  }
  return [...perSession]
    .filter(([, n]) => n > T.fanOutCount)
    .map(([sid, n]) => ({
      kind: "fan_out" as const,
      key: sid,
      detail: { sessionId: sid, subagents: n },
    }));
}

function repeatToolConditions(ledger: Ledger, now: Date): Condition[] {
  const from = norm19(new Date(now.getTime() - BUCKET_MS).toISOString());
  const found = ledger.db
    .query(
      `SELECT session_id AS sessionId, tool, input_hash AS hash, COUNT(*) AS n FROM tool_uses
       WHERE input_hash IS NOT NULL AND substr(ts, 1, 19) >= ? AND substr(ts, 1, 19) < ?
       GROUP BY session_id, tool, input_hash HAVING COUNT(*) >= ?`,
    )
    .all(from, norm19(now.toISOString()), T.repeatToolCount) as {
    sessionId: string;
    tool: string;
    hash: string;
    n: number;
  }[];
  return found.map((f) => ({
    kind: "repeat_tool" as const,
    key: `${f.sessionId}:${f.tool}:${f.hash}`,
    detail: { sessionId: f.sessionId, tool: f.tool, repeats: f.n },
  }));
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

function dayBoundaries(now: Date, days: number): string[] {
  const starts = [nyDayStart(now)];
  for (let i = 0; i < days; i++) {
    const last = starts[starts.length - 1] as Date;
    starts.push(nyDayStart(new Date(last.getTime() - 12 * HOUR)));
  }
  return starts.map((d) => norm19(d.toISOString()));
}

function sourceSpikeConditions(ledger: Ledger, now: Date): Condition[] {
  const bounds = dayBoundaries(now, 14);
  const oldest = bounds[bounds.length - 1] as string;
  const to = norm19(now.toISOString());
  const totals = new Map<string, number[]>();
  const add = (source: string, ts: string, w: number) => {
    const day = bounds.findIndex((b) => norm19(ts) >= b);
    if (day < 0) return;
    const arr = totals.get(source) ?? new Array<number>(bounds.length).fill(0);
    arr[day] = (arr[day] ?? 0) + w;
    totals.set(source, arr);
  };
  for (const r of countedRows(ledger, oldest, to)) add(r.source, r.ts, rowWeight(r));
  const mem = ledger.db
    .query(
      `SELECT ts, COALESCE(input,0)+COALESCE(output,0)+COALESCE(cache_write_5m,0)+COALESCE(cache_write_1h,0)+COALESCE(cache_read,0) AS n
       FROM usage WHERE source = 'claude-mem' AND ts >= ? AND ts < ?`,
    )
    .all(norm19(oldest), norm19(to)) as { ts: string; n: number }[];
  // claude-mem rows are summed raw (spec-sanctioned exception) and compared only against their own history.
  for (const r of mem) add("claude-mem", r.ts, r.n);
  const out: Condition[] = [];
  for (const [source, arr] of totals) {
    const today = arr[0] ?? 0;
    const prior = arr.slice(1).filter((x) => x > 0);
    if (prior.length === 0) continue;
    const med = median(prior);
    if (today >= T.sourceSpikeFloor && today > T.sourceSpikeFactor * med)
      out.push({
        kind: "source_spike",
        key: source,
        detail: { dayTotal: Math.round(today), median14d: Math.round(med) },
      });
  }
  return out;
}

export function evaluateConditions(ledger: Ledger, now: Date): Condition[] {
  const from = new Date(now.getTime() - T.p95LookbackDays * DAY).toISOString();
  const rows = countedRows(ledger, from, now.toISOString());
  return [
    ...paceCondition(ledger, now),
    ...fiveHourCondition(ledger, now),
    ...runawayConditions(rows, now),
    ...fanOutConditions(rows, now),
    ...repeatToolConditions(ledger, now),
    ...sourceSpikeConditions(ledger, now),
  ];
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
const times = (x: number): string => `${x.toFixed(1).replace(/\.0$/, "")}×`;
const millions = (n: number): string => `${(n / 1e6).toFixed(1)}M`;
const ratio = (a: unknown, b: unknown): number | null => {
  const x = num(a);
  const y = num(b);
  return x && y ? x / y : null;
};

/** Plain-English notification copy for one alert condition; a missing figure falls back to a generic sentence. */
export function alertMessage(c: Condition): { title: string; body: string } {
  const d = c.detail;
  switch (c.kind) {
    case "pace": {
      const projection = num(d.projection);
      const burn = num(d.burnRatio);
      const atReset = projection
        ? `At this pace you would use ${Math.round(projection * 100)}% of the weekly quota before it resets.`
        : "At this pace the weekly quota may run out before it resets.";
      return {
        title: "Claude Ledger: spending fast",
        body:
          burn && burn > 1
            ? `You're using about ${times(burn)} your daily budget. ${atReset}`
            : `Spending is running faster than your budget. ${atReset}`,
      };
    }
    case "five_hour": {
      const used = num(d.utilization);
      return {
        title: "Claude Ledger: 5 hour limit nearly reached",
        body: used
          ? `You've used ${Math.round(used * 100)}% of the 5 hour window.`
          : "You're close to the limit for the 5 hour window.",
      };
    }
    case "runaway_rate": {
      const tokens = num(d.tokens10m);
      const x = ratio(d.ratePerMin, d.p95PerMin);
      return {
        title: "Claude Ledger: a session is running hot",
        body: tokens
          ? `One session used ${millions(tokens)} tokens in the last 10 minutes${x ? `, about ${times(x)} the usual busy pace` : ""}.`
          : "One session is using tokens much faster than usual.",
      };
    }
    case "fan_out": {
      const n = num(d.subagents);
      return {
        title: "Claude Ledger: many subagents",
        body: n
          ? `One session started ${n} subagents in 10 minutes.`
          : "One session started an unusual number of subagents in 10 minutes.",
      };
    }
    case "repeat_tool": {
      const n = num(d.repeats);
      const tool = typeof d.tool === "string" && d.tool ? d.tool : "tool";
      return {
        title: "Claude Ledger: repeated tool call",
        body: n
          ? `A session ran the same ${tool} call ${n} times in 10 minutes.`
          : `A session keeps repeating the same ${tool} call.`,
      };
    }
    case "source_spike": {
      const total = num(d.dayTotal);
      const x = ratio(d.dayTotal, d.median14d);
      return {
        title: "Claude Ledger: usage spike",
        body: total
          ? `Today's ${c.key} usage is ${millions(total)} tokens${x ? `, about ${times(x)} its 14 day median` : ""}.`
          : `Today's ${c.key} usage is well above its usual level.`,
      };
    }
  }
}

type ActiveRow = { id: number; kind: string; key: string; notifiedTs: string | null };

function holdsPace(ledger: Ledger, now: Date): boolean {
  const s = latestSample(ledger, "7d");
  if (!s) return false;
  const age = now.getTime() - Date.parse(`${norm19(s.ts)}Z`);
  return age > T.staleSampleMs && age <= T.holdStaleMs;
}

export function reconcileAlerts(
  ledger: Ledger,
  conditions: Condition[],
  now: Date,
  notify: Notifier,
  log: (message: string) => void = console.error,
): void {
  const ts = now.toISOString();
  const active = ledger.db
    .query("SELECT id, kind, key, notified_ts AS notifiedTs FROM alerts WHERE state = 'active'")
    .all() as ActiveRow[];
  const live = new Set(conditions.map((c) => `${c.kind}\u0000${c.key}`));
  const holdPace = holdsPace(ledger, now);
  const pending: Condition[] = [];
  ledger.transaction(() => {
    for (const a of active)
      if (!live.has(`${a.kind}\u0000${a.key}`) && !(a.kind === "pace" && holdPace))
        ledger.db
          .query("UPDATE alerts SET state = 'resolved', last_ts = ? WHERE id = ?")
          .run(ts, a.id);
    for (const c of conditions) {
      const row = active.find((a) => a.kind === c.kind && a.key === c.key);
      const detail = JSON.stringify(c.detail);
      if (!row) {
        const prev = ledger.db
          .query(
            "SELECT notified_ts AS notifiedTs FROM alerts WHERE kind = ? AND key = ? ORDER BY id DESC LIMIT 1",
          )
          .get(c.kind, c.key) as { notifiedTs: string | null } | null;
        const recent =
          !!prev?.notifiedTs && now.getTime() - Date.parse(prev.notifiedTs) < T.renotifyMs;
        ledger.db
          .query(
            "INSERT INTO alerts (kind, key, state, first_ts, last_ts, notified_ts, detail) VALUES (?, ?, 'active', ?, ?, ?, ?)",
          )
          .run(c.kind, c.key, ts, ts, recent ? (prev?.notifiedTs ?? ts) : ts, detail);
        if (!recent) pending.push(c);
        continue;
      }
      const due = !row.notifiedTs || now.getTime() - Date.parse(row.notifiedTs) >= T.renotifyMs;
      ledger.db
        .query("UPDATE alerts SET last_ts = ?, detail = ?, notified_ts = ? WHERE id = ?")
        .run(ts, detail, due ? ts : row.notifiedTs, row.id);
      if (due) pending.push(c);
    }
  });
  if (mutedUntil(ledger, now)) return;
  for (const c of pending) {
    const { title, body } = alertMessage(c);
    try {
      notify(title, body, c.kind);
    } catch (e) {
      log(`notifier threw: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** Parses an alert's stored detail JSON, returning an empty object when it is missing, malformed or not an object. */
export function parseDetail(detail: string | null): Record<string, unknown> {
  try {
    const parsed: unknown = detail ? JSON.parse(detail) : {};
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function activeAlerts(
  ledger: Ledger,
): { kind: string; key: string; firstTs: string; detail: Record<string, unknown> }[] {
  const rows = ledger.db
    .query(
      "SELECT kind, key, first_ts AS firstTs, detail FROM alerts WHERE state = 'active' ORDER BY id",
    )
    .all() as { kind: string; key: string; firstTs: string; detail: string | null }[];
  return rows.map((r) => ({
    kind: r.kind,
    key: r.key,
    firstTs: r.firstTs,
    detail: parseDetail(r.detail),
  }));
}

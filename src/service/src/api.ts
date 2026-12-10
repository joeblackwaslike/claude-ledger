import {
  activeAlerts,
  burnProjections,
  latestFitUnits,
  latestResetsAt,
  latestSample,
  type Sample,
} from "./alerts";
import { allowance, nyDayStart, usedSince, weekdayShares } from "./budget";
import { burnVerdict, incidents, insights } from "./insights";
import type { Ledger } from "./ledger";
import { ALLOWED_MINUTES, mutedUntil, pauseFor, resumeAlerts } from "./mute";
import { ackNotifications, dropPending, pendingNotifications } from "./outbox";
import { burnSeries, targetRatePerHour } from "./pace";
import type { QuotaPoller } from "./poller";
import { projects, shortMeter, todayMeter, weekMeter } from "./popover-data";
import type { BreakdownJobs } from "./startup/breakdown";
import { defaultRange, startupList } from "./startup/list";
import { startupOutput } from "./startup/output";
import { planFor } from "./startup/plan";
import { tipsFor } from "./startup/tips";
import { MANAGED_SETTINGS_PATH, type TipsDeps, tipsContext } from "./startup/tips-route";
import { type MeterReading, menuTitle } from "./title";
import { norm19, weightedTokens } from "./weights";

type Pace = "under" | "on" | "over" | "unknown";

type Window = {
  percent: number | null;
  resets_at: number | null;
  used_tokens: number | null;
  remaining_tokens: number | null;
  tokens_per_percent: number;
  tpp_label: string;
  fit_error: number | null;
  weighting: string | null;
  explained_percent: number | null;
};

export type Status = {
  as_of: string;
  sample_age_s: number | null;
  week: Window;
  five_hour?: { percent: number; resets_at: number | null };
  projection: { percent_at_reset_6h: number | null; percent_at_reset_24h: number | null };
  today: { allowance: number | null; used: number; left: number | null; pace: Pace };
  alerts: { kind: string; key: string; first_ts: string; detail: Record<string, unknown> }[];
  unpriced_models: string[];
};

const FIVE_HOUR_GRACE_MS = 30 * 6e4;

const sampleMs = (s: Sample): number => Date.parse(`${norm19(s.ts)}Z`);

function latestFit(ledger: Ledger) {
  const r = ledger.db.query("SELECT label, error FROM fit_runs ORDER BY ts DESC LIMIT 1").get() as {
    label: string | null;
    error: number | null;
  } | null;
  const units = latestFitUnits(ledger);
  return {
    tpp: units.tpp,
    weighting: units.weighting,
    label: r?.label ?? "estimate",
    error: r?.error ?? null,
  };
}

export function buildStatus(ledger: Ledger, now: Date): Status {
  const fit = latestFit(ledger);
  const newest = latestSample(ledger, "7d");
  const five = latestSample(ledger, "5h");
  const resetsAt = newest ? (newest.resetsAt ?? latestResetsAt(ledger, "7d")) : null;

  let used: number | null = null;
  let unpriced: string[] = [];
  if (resetsAt) {
    const w = weightedTokens(
      ledger,
      new Date((resetsAt - 7 * 86_400) * 1000).toISOString(),
      now.toISOString(),
      fit.weighting,
    );
    used = w.total;
    unpriced = w.unpricedModels;
  }
  const week: Window = {
    percent: newest ? newest.utilization * 100 : null,
    resets_at: resetsAt,
    used_tokens: used,
    remaining_tokens: newest ? Math.max(0, (1 - newest.utilization) * 100 * fit.tpp) : null,
    tokens_per_percent: fit.tpp,
    tpp_label: fit.label,
    fit_error: fit.error,
    weighting: fit.weighting,
    explained_percent: used === null ? null : used / fit.tpp,
  };

  const burn =
    newest && resetsAt
      ? burnProjections(ledger, now, newest.utilization, resetsAt, fit.tpp, fit.weighting)
      : null;
  const usedToday = usedSince(ledger, nyDayStart(now), now, fit.weighting);
  const day =
    newest && resetsAt
      ? allowance({
          now,
          utilization: newest.utilization,
          resetsAt,
          tpp: fit.tpp,
          used: usedToday,
          shares: weekdayShares(ledger, now),
        })
      : null;

  const hasFive = five && (!newest || sampleMs(five) > sampleMs(newest) - FIVE_HOUR_GRACE_MS);
  return {
    as_of: now.toISOString(),
    sample_age_s: newest
      ? Math.max(0, Math.round((now.getTime() - sampleMs(newest)) / 1000))
      : null,
    week,
    ...(hasFive
      ? { five_hour: { percent: five.utilization * 100, resets_at: five.resetsAt } }
      : {}),
    projection: {
      percent_at_reset_6h: burn?.sixHourQualified ? burn.projection6 * 100 : null,
      percent_at_reset_24h: burn ? burn.projection24 * 100 : null,
    },
    today: {
      allowance: day?.allowanceToday ?? null,
      used: usedToday,
      left: day?.left ?? null,
      pace: day?.pace ?? "unknown",
    },
    alerts: activeAlerts(ledger).map((a) => ({
      kind: a.kind,
      key: a.key,
      first_ts: a.firstTs,
      detail: a.detail,
    })),
    unpriced_models: [...unpriced].sort(),
  };
}

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

const RANGES = ["6h", "today", "week"] as const;
const BURN_HOURS = { "6": 6, "24": 24 } as const;

function meterReading(ledger: Ledger, window: string, at: Date): MeterReading | null {
  const s = latestSample(ledger, window);
  if (!s) return null;
  const borrowed = s.resetsAt === null ? latestResetsAt(ledger, window) : null;
  return {
    usedPct: s.utilization * 100,
    resetsAt: s.resetsAt ?? (borrowed !== null && borrowed * 1000 > at.getTime() ? borrowed : null),
    atMs: sampleMs(s),
  };
}

const titleFor = (poller: QuotaPoller, ledger: Ledger, at: Date) =>
  menuTitle(
    poller.snapshot(),
    { fiveHour: meterReading(ledger, "5h", at), weekly: meterReading(ledger, "7d", at) },
    at,
  );

function burnView(ledger: Ledger, at: Date, hours: 6 | 24) {
  const series = burnSeries(ledger, at, hours);
  const sample = latestSample(ledger, "7d");
  const resetsAt = sample ? (sample.resetsAt ?? latestResetsAt(ledger, "7d")) : null;
  const targetPerHour =
    sample && resetsAt
      ? targetRatePerHour({
          percentUsed: sample.utilization * 100,
          resetsAt: new Date(resetsAt * 1000),
          tpp: latestFitUnits(ledger).tpp,
          now: at,
        })
      : null;
  return { ...series, targetPerHour, verdict: burnVerdict(series.ratePerHour, targetPerHour) };
}

const SHARES_TTL_MS = 10 * 60_000;

function sharesCache(ledger: Ledger): (at: Date) => () => number[] {
  let cached: { day: number; until: number; value: number[] } | null = null;
  return (at) => () => {
    const day = nyDayStart(at).getTime();
    if (cached && cached.day === day && at.getTime() < cached.until) return cached.value;
    const value = weekdayShares(ledger, at);
    cached = { day, until: at.getTime() + SHARES_TTL_MS, value };
    return value;
  };
}

function popoverBody(
  deps: { ledger: Ledger; poller: QuotaPoller },
  shares: () => number[],
  at: Date,
  range: (typeof RANGES)[number],
  hours: 6 | 24,
) {
  const { ledger, poller } = deps;
  const today = todayMeter(ledger, at, shares);
  return {
    as_of: at.toISOString(),
    quota_state: poller.snapshot().state,
    title: titleFor(poller, ledger, at),
    account: { name: "main", plan: poller.plan() },
    incidents: incidents(ledger, at),
    insights: insights(ledger, at, today.allowance),
    burn: burnView(ledger, at, hours),
    week: weekMeter(ledger, at),
    today,
    short: shortMeter(ledger, at, shares),
    projects: projects(ledger, at, range),
    paused_until: mutedUntil(ledger, at),
  };
}

async function pauseBody(ledger: Ledger, req: Request, at: Date): Promise<Response> {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (body?.resume === true) {
    resumeAlerts(ledger);
    return reply({ paused_until: null });
  }
  if (body?.forever === true) {
    dropPending(ledger, at);
    return reply({ paused_until: pauseFor(ledger, at, { forever: true }) });
  }
  if (
    typeof body?.minutes === "number" &&
    (ALLOWED_MINUTES as readonly number[]).includes(body.minutes)
  ) {
    dropPending(ledger, at);
    return reply({ paused_until: pauseFor(ledger, at, { minutes: body.minutes }) });
  }
  return reply({ error: "expected minutes 15|60|360|1440, forever or resume" }, 400);
}

const MAX_ACK_IDS = 100;

async function ackBody(ledger: Ledger, req: Request, at: Date): Promise<Response> {
  const body = (await req.json().catch(() => null)) as { ids?: unknown } | null;
  const ids = body?.ids;
  if (!Array.isArray(ids) || ids.length > MAX_ACK_IDS || !ids.every((id) => Number.isInteger(id)))
    return reply({ error: `expected up to ${MAX_ACK_IDS} ids as a list of integers` }, 400);
  return reply({ acked: ackNotifications(ledger, ids as number[], at) });
}

const NOT_SIGNED_IN = "Not signed in to Claude Code, so this breakdown can't be measured.";

const isoParam = (v: string | null): string | null | undefined => {
  if (v === null || v === "") return undefined;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

function startupBody(ledger: Ledger, url: URL): Response {
  const from = isoParam(url.searchParams.get("from"));
  const to = isoParam(url.searchParams.get("to"));
  const kind = url.searchParams.get("kind") ?? "session";
  if (
    from === null ||
    to === null ||
    (from === undefined) !== (to === undefined) ||
    (kind !== "session" && kind !== "subagent")
  )
    return reply({ error: "from and to must both be ISO times, and kind session|subagent" }, 400);
  const range = from && to ? { from, to, selected: null } : defaultRange(ledger);
  const project = url.searchParams.get("project");
  const rows = startupList(ledger, { from: range.from, to: range.to, project, kind });
  return reply({ ...range, rows });
}

function breakdownBody(jobs: BreakdownJobs | undefined, url: URL): Response {
  if (!jobs) return reply({ error: "breakdowns unavailable" }, 503);
  const session = url.searchParams.get("session");
  if (!session) return reply({ error: "session is required" }, 400);
  const r = jobs.get(session, url.searchParams.get("agent") || null);
  if (r.state === "done") return reply(r.breakdown);
  if (r.state === "running") return reply(r.progress, 202);
  if (r.state === "unknown") return reply({ error: "unknown session" }, 404);
  if (r.error === "no-token") return reply({ error: NOT_SIGNED_IN }, 503);
  return reply({ error: r.error }, r.error === "internal error" ? 500 : 502);
}

async function outputBody(
  ledger: Ledger,
  home: string | undefined,
  configDir: string,
  url: URL,
): Promise<Response> {
  const session = url.searchParams.get("session");
  if (!session) return reply({ error: "session is required" }, 400);
  if (home === undefined) return reply({ error: "startup text unavailable" }, 503);
  return reply(
    await startupOutput(ledger, session, url.searchParams.get("agent") || null, home, configDir),
  );
}

async function tipsBody(deps: TipsDeps | null, url: URL): Promise<Response> {
  const session = url.searchParams.get("session");
  if (!session) return reply({ error: "session is required" }, 400);
  if (!deps) return reply({ error: "tips unavailable" }, 503);
  const ctx = await tipsContext(deps, session, url.searchParams.get("agent") || null);
  if (!("input" in ctx))
    return reply(
      ctx.status === 404 ? { error: ctx.reason } : { tips: [], reason: ctx.reason },
      ctx.status,
    );
  return reply({ tips: tipsFor(ctx.input) });
}

async function planBody(deps: TipsDeps | null, url: URL): Promise<Response> {
  const session = url.searchParams.get("session");
  const tipId = url.searchParams.get("tip");
  const scope = url.searchParams.get("scope");
  if (!session || !tipId || (scope !== "user" && scope !== "local"))
    return reply({ error: "session, tip and scope (user|local) are required" }, 400);
  if (!deps) return reply({ error: "tips unavailable" }, 503);
  const ctx = await tipsContext(deps, session, url.searchParams.get("agent") || null);
  if (!("input" in ctx)) return reply({ error: ctx.reason }, ctx.status === 200 ? 404 : ctx.status);
  const plan = await planFor({
    ...ctx.input,
    tipId,
    scope,
    configDir: deps.configDir,
    root: ctx.root,
    sessionCwd: ctx.cwd,
  });
  return "error" in plan ? reply({ error: plan.error }, plan.status) : reply(plan);
}

function projectsBody(ledger: Ledger): Response {
  const rows = ledger.db
    .query(
      "SELECT DISTINCT project FROM usage WHERE source = 'transcript' AND session_id IS NOT NULL ORDER BY project IS NULL, project",
    )
    .all() as { project: string | null }[];
  return reply({ projects: rows.map((r) => r.project) });
}

export function apiHandler(deps: {
  ledger: Ledger;
  poller: QuotaPoller;
  breakdowns?: BreakdownJobs;
  home?: string;
  configDir?: string;
  managedPath?: string;
  now?: () => Date;
  version: string;
}): (r: Request) => Promise<Response> {
  const now = deps.now ?? (() => new Date());
  const tipsDeps: TipsDeps | null =
    deps.home === undefined
      ? null
      : {
          ledger: deps.ledger,
          home: deps.home,
          configDir: deps.configDir ?? `${deps.home}/.claude`,
          managedPath: deps.managedPath ?? MANAGED_SETTINGS_PATH,
          ...(deps.breakdowns ? { breakdowns: deps.breakdowns } : {}),
        };
  const sharesFor = sharesCache(deps.ledger);
  const routes: Record<
    string,
    { method: string; run: (req: Request, url: URL) => Response | Promise<Response> }
  > = {
    "/health": { method: "GET", run: () => reply({ ok: true, version: deps.version }) },
    "/status": {
      method: "GET",
      run: () => {
        const at = now();
        return reply({
          ...buildStatus(deps.ledger, at),
          quota: deps.poller.snapshot(),
          title: titleFor(deps.poller, deps.ledger, at),
        });
      },
    },
    "/popover": {
      method: "GET",
      run: (_req, url) => {
        const at = now();
        const range = url.searchParams.get("range") ?? "6h";
        const burn = url.searchParams.get("burn") ?? "6";
        if (!(RANGES as readonly string[]).includes(range) || !Object.hasOwn(BURN_HOURS, burn))
          return reply({ error: "range must be 6h|today|week and burn 6|24" }, 400);
        return reply(
          popoverBody(
            deps,
            sharesFor(at),
            at,
            range as (typeof RANGES)[number],
            BURN_HOURS[burn as keyof typeof BURN_HOURS],
          ),
        );
      },
    },
    "/startup": { method: "GET", run: (_req, url) => startupBody(deps.ledger, url) },
    "/startup/breakdown": {
      method: "GET",
      run: (_req, url) => breakdownBody(deps.breakdowns, url),
    },
    "/startup/output": {
      method: "GET",
      run: (_req, url) =>
        outputBody(deps.ledger, deps.home, deps.configDir ?? `${deps.home}/.claude`, url),
    },
    "/startup/tips": { method: "GET", run: (_req, url) => tipsBody(tipsDeps, url) },
    "/startup/tips/plan": { method: "GET", run: (_req, url) => planBody(tipsDeps, url) },
    "/projects": { method: "GET", run: () => projectsBody(deps.ledger) },
    "/alerts/pause": {
      method: "POST",
      run: (req) => pauseBody(deps.ledger, req, now()),
    },
    "/notifications": {
      method: "GET",
      run: () => reply({ items: pendingNotifications(deps.ledger, now()) }),
    },
    "/notifications/ack": {
      method: "POST",
      run: (req) => ackBody(deps.ledger, req, now()),
    },
    "/quota/refresh": {
      method: "POST",
      run: async () => {
        const r = await deps.poller.refreshNow();
        return r.accepted
          ? reply({ snapshot: r.snapshot }, 202)
          : reply({ retryInS: r.retryInS, snapshot: r.snapshot }, 429);
      },
    },
  };
  return async (req) => {
    const route = routes[new URL(req.url).pathname];
    if (!route) return reply({ error: "not found" }, 404);
    if (req.method !== route.method)
      return reply({ error: "method not allowed" }, 405, { allow: route.method });
    return route.run(req, new URL(req.url));
  };
}

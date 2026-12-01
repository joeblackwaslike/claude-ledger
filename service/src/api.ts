import { activeAlerts, burnProjections, latestFitUnits, latestSample, type Sample } from "./alerts";
import { allowance, nyDayStart, usedSince, weekdayShares } from "./budget";
import type { Ledger } from "./ledger";
import type { QuotaPoller } from "./poller";
import { burnRatePerHour, menuTitle } from "./title";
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

function latestResetsAt(ledger: Ledger, window: string): number | null {
  const r = ledger.db
    .query(
      "SELECT resets_at AS resetsAt FROM meter_samples WHERE window = ? AND utilization IS NOT NULL AND resets_at IS NOT NULL ORDER BY ts DESC LIMIT 1",
    )
    .get(window) as { resetsAt: number } | null;
  return r?.resetsAt ?? null;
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

export function apiHandler(deps: {
  ledger: Ledger;
  poller: QuotaPoller;
  now?: () => Date;
  version: string;
}): (r: Request) => Promise<Response> {
  const now = deps.now ?? (() => new Date());
  const routes: Record<string, { method: string; run: () => Response | Promise<Response> }> = {
    "/health": { method: "GET", run: () => reply({ ok: true, version: deps.version }) },
    "/status": {
      method: "GET",
      run: () => {
        const at = now();
        const rates = {
          fiveHour: burnRatePerHour(deps.ledger, "5h", at),
          weekly: burnRatePerHour(deps.ledger, "7d", at),
        };
        const quota = deps.poller.snapshot();
        return reply({
          ...buildStatus(deps.ledger, at),
          quota,
          title: menuTitle(quota, rates, at),
        });
      },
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
    return route.run();
  };
}

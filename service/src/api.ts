import { activeAlerts, burnProjections, latestSample, type Sample } from "./alerts";
import { allowance, nyDayStart, usedSince, weekdayShares } from "./budget";
import { DEFAULT_TPP } from "./fit";
import type { Ledger } from "./ledger";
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
  five_hour?: Window;
  projection: { percent_at_reset_6h: number | null; percent_at_reset_24h: number | null };
  today: { allowance: number | null; used: number; left: number | null; pace: Pace };
  alerts: { kind: string; key: string; first_ts: string; detail: Record<string, unknown> }[];
  unpriced_models: string[];
};

const FIVE_HOUR_GRACE_MS = 30 * 6e4;

const sampleMs = (s: Sample): number => Date.parse(`${norm19(s.ts)}Z`);

function latestFit(ledger: Ledger) {
  const r = ledger.db
    .query("SELECT tpp, label, error, weighting FROM fit_runs ORDER BY ts DESC LIMIT 1")
    .get() as { tpp: number; label: string; error: number | null; weighting: string | null } | null;
  return r ?? { tpp: DEFAULT_TPP, label: "estimate", error: null, weighting: null };
}

export function buildStatus(ledger: Ledger, now: Date): Status {
  const fit = latestFit(ledger);
  const week = latestSample(ledger, "7d");
  const five = latestSample(ledger, "5h");
  const unpriced = new Set<string>();

  const windowOf = (s: Sample | null, lengthS: number): Window => {
    let used: number | null = null;
    if (s?.resetsAt) {
      const from = new Date((s.resetsAt - lengthS) * 1000).toISOString();
      const w = weightedTokens(ledger, from, now.toISOString());
      used = w.total;
      for (const m of w.unpricedModels) unpriced.add(m);
    }
    return {
      percent: s ? s.utilization * 100 : null,
      resets_at: s?.resetsAt ?? null,
      used_tokens: used,
      remaining_tokens: s ? Math.max(0, (1 - s.utilization) * 100 * fit.tpp) : null,
      tokens_per_percent: fit.tpp,
      tpp_label: fit.label,
      fit_error: fit.error,
      weighting: fit.weighting,
      explained_percent: used === null ? null : used / fit.tpp,
    };
  };

  const burn =
    week?.resetsAt && burnProjections(ledger, now, week.utilization, week.resetsAt, fit.tpp);
  const used = usedSince(ledger, nyDayStart(now), now);
  const day =
    week?.resetsAt != null
      ? allowance({
          now,
          utilization: week.utilization,
          resetsAt: week.resetsAt,
          tpp: fit.tpp,
          used,
          shares: weekdayShares(ledger, now),
        })
      : null;

  const status: Status = {
    as_of: now.toISOString(),
    sample_age_s: week ? Math.round((now.getTime() - sampleMs(week)) / 1000) : null,
    week: windowOf(week, 7 * 86_400),
    projection: {
      percent_at_reset_6h: burn ? burn.projection6 * 100 : null,
      percent_at_reset_24h: burn ? burn.projection24 * 100 : null,
    },
    today: {
      allowance: day?.allowanceToday ?? null,
      used,
      left: day?.left ?? null,
      pace: day?.pace ?? "unknown",
    },
    alerts: activeAlerts(ledger).map((a) => ({
      kind: a.kind,
      key: a.key,
      first_ts: a.firstTs,
      detail: a.detail,
    })),
    unpriced_models: [],
  };
  if (five && (!week || sampleMs(five) > sampleMs(week) - FIVE_HOUR_GRACE_MS))
    status.five_hour = windowOf(five, 5 * 3600);
  status.unpriced_models = [...unpriced].sort();
  return status;
}

export function startServer(
  ledger: Ledger,
  opts: { port: number; now?: () => Date; log?: (m: string) => void },
): { stop: () => void; port: number } | null {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? console.error;
  try {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: opts.port,
      fetch(req) {
        const host = req.headers.get("host");
        const port = server.port;
        if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
          return new Response("forbidden", { status: 403 });
        if (new URL(req.url).pathname !== "/api/status")
          return new Response("not found", { status: 404 });
        if (req.method !== "GET")
          return new Response("method not allowed", { status: 405, headers: { allow: "GET" } });
        return new Response(JSON.stringify(buildStatus(ledger, now())), {
          headers: { "content-type": "application/json", "cache-control": "no-store" },
        });
      },
    });
    return { stop: () => void server.stop(true), port: server.port ?? opts.port };
  } catch (e) {
    log(`status endpoint disabled: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

import { describe, expect, test } from "bun:test";
import { apiHandler, buildStatus } from "../src/api";
import { Ledger } from "../src/ledger";
import { QuotaPoller } from "../src/poller";
import type { UsageRow } from "../src/types";

const NOW = new Date("2026-11-13T17:00:00Z");
const RESET = Date.parse("2026-11-16T17:00:00Z") / 1000;
const HOUR = 36e5;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

let seq = 0;
const row = (over: Partial<UsageRow>): UsageRow => ({
  source: "transcript",
  dedupeKey: `k${seq++}`,
  ts: NOW.toISOString(),
  input: 0,
  output: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  cacheRead: 0,
  model: "claude-sonnet-5-5",
  exact: 1,
  costUsd: null,
  kind: "turn",
  sessionId: "s",
  agentId: null,
  parentSessionId: null,
  agentType: null,
  spawnDepth: null,
  project: null,
  branch: null,
  pr: null,
  workKind: null,
  turnIndex: 0,
  ...over,
});

function meter(l: Ledger, window: string, utilization: number, ageMs = 0) {
  l.insertMeter([
    {
      ts: ago(ageMs).slice(0, 19),
      source: "poll",
      window,
      utilization,
      resetsAt: RESET,
      status: null,
    },
  ]);
}

function fit(l: Ledger, tpp: number) {
  l.db
    .query(
      "INSERT INTO fit_runs (ts, window_start, tpp, weighting, error, intervals, label) VALUES (?, NULL, ?, 'cost', 0.05, 12, 'fitted')",
    )
    .run(ago(HOUR), tpp);
}

describe("buildStatus", () => {
  test("buildStatus on an empty ledger returns nulls and does not throw", () => {
    const s = buildStatus(new Ledger(":memory:"), NOW);
    expect(s.as_of).toBe(NOW.toISOString());
    expect(s.sample_age_s).toBeNull();
    expect(s.week.percent).toBeNull();
    expect(s.week.resets_at).toBeNull();
    expect(s.week.tpp_label).toBe("estimate");
    expect("five_hour" in s).toBe(false);
    expect(s.projection.percent_at_reset_6h).toBeNull();
    expect(s.today.allowance).toBeNull();
    expect(s.today.pace).toBe("unknown");
    expect(s.alerts).toEqual([]);
    expect(s.unpriced_models).toEqual([]);
  });

  test("buildStatus returns week percent, reset, tokens and label from the latest sample and fit", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.5, 60_000);
    fit(l, 1_000_000);
    l.upsertUsage(row({ ts: ago(2 * HOUR), input: 10_000_000 }));
    const s = buildStatus(l, NOW);
    expect(s.sample_age_s).toBe(60);
    expect(s.week.percent).toBeCloseTo(50);
    expect(s.week.resets_at).toBe(RESET);
    expect(s.week.tokens_per_percent).toBe(1_000_000);
    expect(s.week.tpp_label).toBe("fitted");
    expect(s.week.fit_error).toBe(0.05);
    expect(s.week.weighting).toBe("cost");
    expect(s.week.remaining_tokens).toBeCloseTo(50_000_000);
    expect(s.week.used_tokens).toBeGreaterThan(0);
    expect(s.week.explained_percent).toBeCloseTo((s.week.used_tokens as number) / 1_000_000);
    expect(s.projection.percent_at_reset_24h).toBeGreaterThan(50);
  });

  test("five_hour key is absent without a 5h sample and present with one", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.4);
    expect("five_hour" in buildStatus(l, NOW)).toBe(false);
    meter(l, "5h", 0.2, 5 * 60_000);
    expect(buildStatus(l, NOW).five_hour).toEqual({ percent: 20, resets_at: RESET });
  });

  test("a 5h sample more than 30 minutes older than the 7d sample is ignored", () => {
    const l = new Ledger(":memory:");
    meter(l, "5h", 0.2, 3 * HOUR);
    meter(l, "7d", 0.4);
    expect("five_hour" in buildStatus(l, NOW)).toBe(false);
  });

  test("6h projection is null when 6h usage is below the minimum, 24h still reported", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.5);
    l.upsertUsage(row({ ts: ago(2 * HOUR), input: 1_000 }));
    const p = buildStatus(l, NOW).projection;
    expect(p.percent_at_reset_6h).toBeNull();
    expect(p.percent_at_reset_24h).not.toBeNull();
  });

  test("a fit that picked a non-cost weighting drives used_tokens, explained_percent, projections and today", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.5);
    l.db
      .query(
        "INSERT INTO fit_runs (ts, window_start, tpp, weighting, error, intervals, label) VALUES (?, NULL, 1000000, 'fresh+cr/10', 0.05, 12, 'fitted')",
      )
      .run(ago(HOUR));
    l.upsertUsage(row({ ts: ago(2 * HOUR), input: 10_000_000, cacheRead: 20_000_000 }));
    const s = buildStatus(l, NOW);
    expect(s.week.weighting).toBe("fresh+cr/10");
    expect(s.week.used_tokens).toBeCloseTo(12_000_000);
    expect(s.week.explained_percent).toBeCloseTo(12);
    expect(s.projection.percent_at_reset_6h).toBeCloseTo(194);
    expect(s.projection.percent_at_reset_24h).toBeCloseTo(86);
    expect(s.today.used).toBeCloseTo(12_000_000);
    expect(s.today.left).toBeCloseTo(Math.max(0, (s.today.allowance as number) - 12_000_000));
  });

  test("a fit_runs row with null tpp falls back to the default", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.5);
    l.db.query("INSERT INTO fit_runs (ts, tpp, label) VALUES (?, NULL, NULL)").run(ago(HOUR));
    const s = buildStatus(l, NOW);
    expect(Number.isFinite(s.week.remaining_tokens)).toBe(true);
    expect(Number.isFinite(s.week.tokens_per_percent)).toBe(true);
    expect(s.week.tpp_label).toBe("estimate");
    expect(Number.isFinite(s.projection.percent_at_reset_24h)).toBe(true);
  });

  test("a newer statusline sample without resets_at keeps the week window and its own age", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.5, 10 * 60_000);
    l.insertMeter([
      {
        ts: ago(60_000).slice(0, 19),
        source: "statusline",
        window: "7d",
        utilization: 0.52,
        resetsAt: null,
        status: null,
      },
    ]);
    const s = buildStatus(l, NOW);
    expect(s.sample_age_s).toBe(60);
    expect(s.week.percent).toBeCloseTo(52);
    expect(s.week.resets_at).toBe(RESET);
  });

  test("a sample dated after now gives an age of zero", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.5, -5000);
    expect(buildStatus(l, NOW).sample_age_s).toBe(0);
  });

  test("today carries allowance, used, left and pace", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.5);
    l.upsertUsage(row({ ts: ago(HOUR), input: 1_000_000 }));
    const t = buildStatus(l, NOW).today;
    expect(t.allowance).toBeGreaterThan(0);
    expect(t.used).toBeGreaterThan(0);
    expect(t.left).toBeCloseTo((t.allowance as number) - (t.used as number));
    expect(["under", "on", "over", "unknown"]).toContain(t.pace);
  });

  test("active alerts are listed", () => {
    const l = new Ledger(":memory:");
    l.db
      .query(
        "INSERT INTO alerts (kind, key, state, first_ts, last_ts, notified_ts, detail) VALUES ('pace', '7d', 'active', ?, ?, ?, '{\"projection\":1.2}')",
      )
      .run(ago(HOUR), ago(HOUR), ago(HOUR));
    const a = buildStatus(l, NOW).alerts;
    expect(a).toEqual([
      { kind: "pace", key: "7d", first_ts: ago(HOUR), detail: { projection: 1.2 } },
    ]);
  });
});

describe("apiHandler", () => {
  const rig = () => {
    let clock = NOW.getTime();
    const ledger = new Ledger(":memory:");
    const poller = new QuotaPoller({
      ledger,
      readToken: () => ({ ok: true, token: "tok" }),
      fetchUsage: async () => ({
        kind: "ok",
        fiveHour: { usedPct: 40, resetsAt: RESET },
        weekly: { usedPct: 20, resetsAt: RESET },
      }),
      now: () => new Date(clock),
    });
    const handle = apiHandler({ ledger, poller, now: () => new Date(clock), version: "9.9.9" });
    const call = (path: string, method = "GET") =>
      handle(new Request(`http://x${path}`, { method }));
    return {
      call,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  };

  test("health reports ok and the version", async () => {
    const r = await rig().call("/health");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, version: "9.9.9" });
  });

  test("status includes quota and title", async () => {
    const { call } = rig();
    await call("/quota/refresh", "POST");
    const r = await call("/status");
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body = (await r.json()) as {
      as_of: string;
      quota: { state: string };
      title: { text: string };
    };
    expect(body.as_of).toBe(NOW.toISOString());
    expect(body.quota.state).toBe("ok");
    expect(body.title.text).toMatch(/^(5h|wk) \d+%$/);
  });

  test("refresh returns 202 then 429 within 60 seconds", async () => {
    const { call, advance } = rig();
    const first = await call("/quota/refresh", "POST");
    expect(first.status).toBe(202);
    expect(((await first.json()) as { snapshot: { state: string } }).snapshot.state).toBe("ok");
    advance(10_000);
    const second = await call("/quota/refresh", "POST");
    expect(second.status).toBe(429);
    const body = (await second.json()) as { retryInS: number; snapshot: unknown };
    expect(body.retryInS).toBe(50);
    expect(body.snapshot).toBeDefined();
  });

  test("unknown path 404", async () => {
    expect((await rig().call("/api/status")).status).toBe(404);
  });

  test("GET on refresh 405 with allow: POST", async () => {
    const r = await rig().call("/quota/refresh");
    expect(r.status).toBe(405);
    expect(r.headers.get("allow")).toBe("POST");
  });

  test("POST on status 405 with allow: GET", async () => {
    const r = await rig().call("/status", "POST");
    expect(r.status).toBe(405);
    expect(r.headers.get("allow")).toBe("GET");
  });
});

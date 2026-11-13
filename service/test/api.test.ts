import { describe, expect, test } from "bun:test";
import { buildStatus, startServer } from "../src/api";
import { Ledger } from "../src/ledger";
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

describe("server", () => {
  const start = (l = new Ledger(":memory:"), port = 0) => {
    const logs: string[] = [];
    const h = startServer(l, { port, now: () => NOW, log: (m) => logs.push(m) });
    return { h, logs };
  };

  test("server returns the status JSON for the right Host", async () => {
    const { h } = start();
    try {
      const port = h?.port as number;
      for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
        const r = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { host } });
        expect(r.status).toBe(200);
        expect(r.headers.get("content-type")).toContain("application/json");
        expect(r.headers.get("cache-control")).toBe("no-store");
        expect(((await r.json()) as { as_of: string }).as_of).toBe(NOW.toISOString());
      }
    } finally {
      h?.stop();
    }
  });

  test("server returns 403 for a foreign Host", async () => {
    const { h } = start();
    try {
      const r = await fetch(`http://127.0.0.1:${h?.port}/api/status`, {
        headers: { host: "evil.example:80" },
      });
      expect(r.status).toBe(403);
    } finally {
      h?.stop();
    }
  });

  test("server returns 403 for missing, wrong-port and uppercase Hosts", async () => {
    const { h } = start();
    try {
      const port = h?.port as number;
      for (const host of [`localhost:${port + 1}`, `LOCALHOST:${port}`, ""]) {
        const r = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { host } });
        expect(r.status).toBe(403);
      }
      const raw = await new Promise<string>((resolve) => {
        let out = "";
        Bun.connect({
          hostname: "127.0.0.1",
          port,
          socket: {
            open(sock) {
              sock.write("GET /api/status HTTP/1.0\r\n\r\n");
            },
            data(_s, d) {
              out += d.toString();
            },
            close() {
              resolve(out);
            },
          },
        });
      });
      expect(raw.startsWith("HTTP/1.1 403")).toBe(true);
    } finally {
      h?.stop();
    }
  });

  test("server returns 404 for any other path and 405 for POST", async () => {
    const { h } = start();
    try {
      const base = `http://127.0.0.1:${h?.port}`;
      expect((await fetch(`${base}/`)).status).toBe(404);
      expect((await fetch(`${base}/api/status`, { method: "POST" })).status).toBe(405);
    } finally {
      h?.stop();
    }
  });

  test("server returns null and logs when the port is in use", () => {
    const first = start();
    try {
      const second = start(new Ledger(":memory:"), first.h?.port);
      expect(second.h).toBeNull();
      expect(second.logs.length).toBe(1);
    } finally {
      first.h?.stop();
    }
  });
});

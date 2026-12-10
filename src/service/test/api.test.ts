import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiHandler, buildStatus } from "../src/api";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { queueNotification } from "../src/outbox";
import { QuotaPoller } from "../src/poller";
import { BreakdownJobs } from "../src/startup/breakdown";
import { CountFailed, type CountFn, NoToken } from "../src/startup/count-tokens";
import { NO_PROJECT } from "../src/startup/list";
import { profilePass } from "../src/startup/profile";
import type { UsageRow } from "../src/types";

const NOW = new Date("2026-11-13T17:00:00Z");
const RESET = Date.parse("2026-11-16T17:00:00Z") / 1000;
const HOUR = 36e5;
const post = async (
  call: (path: string, method?: string, body?: unknown) => Promise<Response>,
  body: unknown,
) => {
  const r = await call("/alerts/pause", "POST", body);
  return { status: r.status, body: await r.json() };
};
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
      readToken: () => ({ ok: true, token: "tok", plan: "max" }),
      fetchUsage: async () => ({
        kind: "ok",
        fiveHour: { usedPct: 40, resetsAt: RESET },
        weekly: { usedPct: 20, resetsAt: RESET },
      }),
      now: () => new Date(clock),
    });
    const handle = apiHandler({ ledger, poller, now: () => new Date(clock), version: "9.9.9" });
    const call = (path: string, method = "GET", body?: unknown) =>
      handle(
        new Request(`http://x${path}`, {
          method,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
    return {
      call,
      ledger,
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

  test("the title uses a newer statusline meter sample over a stale poll", async () => {
    const { call, ledger, advance } = rig();
    await call("/quota/refresh", "POST");
    advance(HOUR);
    ledger.insertMeter([
      {
        ts: new Date(NOW.getTime() + 0.5 * HOUR).toISOString().slice(0, 19),
        source: "statusline",
        window: "5h",
        utilization: 0.99,
        resetsAt: Math.round((NOW.getTime() + 2 * HOUR) / 1000),
        status: null,
      },
    ]);
    const body = (await (await call("/status")).json()) as { title: { text: string } };
    expect(body.title.text).toStartWith("5h 1%");
  });

  test("a newest meter sample with no reset time is not judged by an older passed reset", async () => {
    const { call, ledger } = rig();
    const row = (ageMs: number, resetsAt: number | null) => ({
      ts: ago(ageMs).slice(0, 19),
      source: "statusline" as const,
      window: "5h",
      utilization: 0.99,
      resetsAt,
      status: null,
    });
    ledger.insertMeter([
      row(3 * HOUR, Math.round((NOW.getTime() - HOUR) / 1000)),
      row(5 * 6e4, null),
    ]);
    const body = (await (await call("/status")).json()) as { title: { text: string } };
    expect(body.title.text).toBe("5h 1%");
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
    expect(body.title.text).toMatch(/^(5h|wk) \d+% · (5h|wk) \d+%$/);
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

  test("popover on an empty ledger returns every key with finite numbers", async () => {
    const r = await rig().call("/popover");
    expect(r.status).toBe(200);
    const body = (await r.json()) as Record<string, unknown>;
    for (const k of [
      "as_of",
      "quota_state",
      "title",
      "account",
      "incidents",
      "insights",
      "burn",
      "week",
      "today",
      "short",
      "projects",
      "paused_until",
    ])
      expect(k in body).toBe(true);
    expect(body.account).toEqual({ name: "main", plan: null });
    expect(body.incidents).toEqual({ open: 0, worst: null, summary: null });
    expect(body.insights).toEqual([]);
    expect(body.paused_until).toBeNull();
    const burn = body.burn as { ratePerHour: number; points: unknown[]; verdict: string };
    expect(burn.points).toHaveLength(24);
    expect(burn.verdict).toBe("not enough data yet");
    const walk = (v: unknown): void => {
      if (typeof v === "number") expect(Number.isFinite(v)).toBe(true);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(body);
    expect(Number.isFinite(burn.ratePerHour)).toBe(true);
  });

  test("popover reports the plan and quota state once the poller has run", async () => {
    const { call } = rig();
    await call("/quota/refresh", "POST");
    const body = (await (await call("/popover?range=today&burn=24")).json()) as {
      quota_state: string;
      account: { plan: string | null };
      burn: { points: unknown[] };
    };
    expect(body.quota_state).toBe("ok");
    expect(body.account.plan).toBe("max");
    expect(body.burn.points).toHaveLength(96);
  });

  test("popover rejects bad range and burn values with 400", async () => {
    const { call } = rig();
    expect((await call("/popover?range=year")).status).toBe(400);
    expect((await call("/popover?burn=12")).status).toBe(400);
  });

  test("popover rejects a wrong method with 405", async () => {
    const r = await rig().call("/popover", "POST");
    expect(r.status).toBe(405);
    expect(r.headers.get("allow")).toBe("GET");
  });

  test("pause stores the mute and popover reports it, resume clears it", async () => {
    const { call } = rig();
    const until = new Date(NOW.getTime() + 15 * 60_000).toISOString();
    expect(await post(call, { minutes: 15 })).toEqual({
      status: 200,
      body: { paused_until: until },
    });
    const popover = (await (await call("/popover")).json()) as { paused_until: string };
    expect(popover.paused_until).toBe(until);
    expect((await post(call, { forever: true })).body).toEqual({ paused_until: "forever" });
    expect((await post(call, { resume: true })).body).toEqual({ paused_until: null });
  });

  test("pausing marks queued notifications delivered and resume does not bring them back", async () => {
    const { call, ledger } = rig();
    queueNotification(ledger, "pace", "Claude Ledger: spending fast", "Body", NOW);
    expect(await post(call, { minutes: 15 })).toMatchObject({ status: 200 });
    const listed = async () =>
      ((await (await call("/notifications")).json()) as { items: unknown[] }).items;
    expect(await listed()).toEqual([]);
    await post(call, { resume: true });
    expect(await listed()).toEqual([]);
  });

  test("notifications ack rejects more than 100 ids", async () => {
    const { call } = rig();
    const ids = Array.from({ length: 101 }, (_, i) => i + 1);
    expect((await call("/notifications/ack", "POST", { ids })).status).toBe(400);
    expect((await call("/notifications/ack", "POST", { ids: ids.slice(0, 100) })).status).toBe(200);
  });

  test("a corrupt alert detail does not break status", async () => {
    const { call, ledger } = rig();
    ledger.db.exec(
      "INSERT INTO alerts (kind, key, state, first_ts, last_ts, detail) VALUES ('pace', '7d', 'active', '2026-11-13T16:00:00Z', '2026-11-13T16:00:00Z', '{bad')",
    );
    expect((await call("/status")).status).toBe(200);
  });

  test("pause rejects bad bodies with 400", async () => {
    const { call } = rig();
    for (const b of [{ minutes: 7 }, {}, { minutes: "15" }, { forever: false }])
      expect((await post(call, b)).status).toBe(400);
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

  test("notifications lists the pending outbox and ack clears the named ids", async () => {
    const { call, ledger } = rig();
    queueNotification(ledger, "pace", "Claude Ledger: spending fast", "Body", NOW);
    queueNotification(ledger, "five_hour", "Claude Ledger: 5 hour limit close", "Body 2", NOW);
    const listed = (await (await call("/notifications")).json()) as {
      items: { id: number; kind: string; title: string; body: string; ts: string }[];
    };
    expect(listed.items.map((i) => i.kind)).toEqual(["pace", "five_hour"]);
    const ack = await call("/notifications/ack", "POST", { ids: [listed.items[0]?.id] });
    expect(ack.status).toBe(200);
    expect(await ack.json()).toEqual({ acked: 1 });
    const after = (await (await call("/notifications")).json()) as { items: { kind: string }[] };
    expect(after.items.map((i) => i.kind)).toEqual(["five_hour"]);
  });

  test("notifications ack rejects a body that is not a list of integers", async () => {
    const { call } = rig();
    for (const b of [{ ids: "x" }, {}, { ids: [1, "2"] }, { ids: [1.5] }, { ids: [null] }])
      expect((await call("/notifications/ack", "POST", b)).status).toBe(400);
    expect((await call("/notifications/ack", "POST")).status).toBe(400);
  });

  test("notifications routes enforce their methods", async () => {
    const { call } = rig();
    expect((await call("/notifications", "POST")).status).toBe(405);
    const r = await call("/notifications/ack");
    expect(r.status).toBe(405);
    expect(r.headers.get("allow")).toBe("POST");
  });
});

describe("startup routes", () => {
  const fixtures = `${import.meta.dir}/fixtures/startup`;
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  async function rig(count: CountFn, withJobs = true) {
    const dir = mkdtempSync(join(tmpdir(), "ql-api-startup-"));
    dirs.push(dir);
    const home = join(dir, "home");
    cpSync(`${fixtures}/home`, home, { recursive: true });
    const ledger = new Ledger(join(dir, "ledger.db"));
    const file = join(dir, "projects", "p", "s1.jsonl");
    mkdirSync(join(file, ".."), { recursive: true });
    const text = (await Bun.file(`${fixtures}/session.jsonl`).text())
      .split("\n")
      .filter(Boolean)
      .map((l, i) => {
        const rec = JSON.parse(l);
        if (rec.type !== "assistant") return l;
        rec.timestamp = `2026-12-01T10:00:0${i}.000Z`;
        rec.requestId = `req_${i}`;
        rec.message.id = `msg_${i}`;
        return JSON.stringify(rec);
      })
      .join("\n");
    writeFileSync(file, `${text}\n`);
    await ingestFile(ledger, file, {});
    const poller = new QuotaPoller({
      ledger,
      readToken: () => ({ ok: true, token: "tok", plan: "max" }),
      fetchUsage: async () => ({
        kind: "ok",
        fiveHour: { usedPct: 40, resetsAt: RESET },
        weekly: { usedPct: 20, resetsAt: RESET },
      }),
      now: () => NOW,
    });
    const breakdowns = withJobs
      ? new BreakdownJobs({ ledger, count: () => count, home, log: () => {} })
      : undefined;
    const handle = apiHandler({
      ledger,
      poller,
      ...(breakdowns ? { breakdowns } : {}),
      home,
      managedPath: join(dir, "managed-settings.json"),
      now: () => NOW,
      version: "t",
    });
    const call = (path: string) => handle(new Request(`http://x${path}`));
    return { call, ledger, home, file, dir };
  }

  const settled = async (call: (p: string) => Promise<Response>, path: string) => {
    for (let i = 0; i < 500; i++) {
      const r = await call(path);
      if (r.status !== 202) return r;
      await Bun.sleep(1);
    }
    throw new Error("never settled");
  };

  const ok: CountFn = async (req) => JSON.stringify(req).length;
  const WIDE = "from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z";

  test("startup lists rows in an explicit range and rejects bad input", async () => {
    const { call } = await rig(ok);
    const r = await call(`/startup?${WIDE}&kind=session`);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { rows: { sessionId: string }[]; selected: unknown };
    expect(body.rows.map((x) => x.sessionId)).toEqual(["s1"]);
    expect(body.selected).toBeNull();
    for (const q of ["from=nope&to=2100-01-01", `${WIDE}&kind=other`, "from=2000-01-01&to=bad"])
      expect((await call(`/startup?${q}`)).status).toBe(400);
  });

  test("startup rejects a range with only one of from and to", async () => {
    const { call } = await rig(ok);
    for (const q of ["from=2000-01-01T00:00:00Z", "to=2100-01-01T00:00:00Z"])
      expect((await call(`/startup?${q}`)).status).toBe(400);
  });

  test("startup without a range uses the default range and selects the newest session", async () => {
    const { call } = await rig(ok);
    const r = await call("/startup");
    const body = (await r.json()) as {
      selected: { sessionId: string; agentId: null } | null;
      rows: { sessionId: string }[];
    };
    expect(body.selected).toEqual({ sessionId: "s1", agentId: null });
    expect(body.rows.map((x) => x.sessionId)).toEqual(["s1"]);
  });

  test("startup answers with an empty range on an empty ledger", async () => {
    const empty = apiHandler({
      ledger: new Ledger(":memory:"),
      poller: new QuotaPoller({ ledger: new Ledger(":memory:"), now: () => NOW }),
      version: "t",
    });
    const body = (await (await empty(new Request("http://x/startup"))).json()) as {
      rows: unknown[];
      selected: unknown;
    };
    expect(body.rows).toEqual([]);
    expect(body.selected).toBeNull();
  });

  test("projects are distinct, sorted, with null last", async () => {
    const { call, ledger } = await rig(ok);
    ledger.upsertUsage(row({ sessionId: "z", project: "zeta" }));
    ledger.upsertUsage(row({ sessionId: "a", project: "alpha" }));
    ledger.upsertUsage(row({ sessionId: "n", project: null }));
    const body = (await (await call("/projects")).json()) as { projects: (string | null)[] };
    expect(body.projects.at(-1)).toBeNull();
    expect(body.projects.slice(0, -1)).toEqual([...body.projects.slice(0, -1)].sort());
    expect(body.projects).toEqual(expect.arrayContaining(["alpha", "zeta"]));
  });

  test("a null project from /projects, as the page sends it, round-trips through /startup", async () => {
    const { call, ledger } = await rig(ok);
    ledger.upsertUsage(row({ sessionId: "orphan", project: null, ts: "2026-12-01T10:30:00.000Z" }));
    ledger.upsertUsage(
      row({ sessionId: "named", project: "alpha", ts: "2026-12-01T10:40:00.000Z" }),
    );
    const listed = (await (await call("/projects")).json()) as { projects: (string | null)[] };
    expect(listed.projects).toContain(null);
    const param = encodeURIComponent(listed.projects.map((p) => p ?? NO_PROJECT).at(-1) ?? "");
    const r = await call(`/startup?${WIDE}&kind=session&project=${param}`);
    const body = (await r.json()) as { rows: { sessionId: string; project: string | null }[] };
    expect(body.rows.map((x) => x.sessionId)).toEqual(["orphan", "s1"]);
    for (const x of body.rows) expect(x.project).toBeNull();
  });

  test("breakdown returns 202 then 200, 404 for an unknown session and 400 without one", async () => {
    const { call } = await rig(ok);
    expect((await call("/startup/breakdown?session=s1")).status).toBe(202);
    const done = await settled(call, "/startup/breakdown?session=s1");
    expect(done.status).toBe(200);
    expect(((await done.json()) as { sessionId: string }).sessionId).toBe("s1");
    const unknown = await call("/startup/breakdown?session=nope");
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "unknown session" });
    expect((await call("/startup/breakdown")).status).toBe(400);
  });

  test("output requires a session and serves its text uncached", async () => {
    const { call, ledger, home } = await rig(ok);
    expect((await call("/startup/output")).status).toBe(400);
    expect(await profilePass(ledger, { home, log: () => {} })).toBe(1);
    const r = await call("/startup/output?session=s1");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body = (await r.json()) as { pieces: { text: string }[] };
    expect(body.pieces.length).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toContain("SENTINEL-PROMPT-7731");
  });

  test("output reads user agents from <home>/.claude/agents when no configDir is given", async () => {
    const { call, ledger, home, dir } = await rig(ok);
    mkdirSync(join(home, ".claude", "agents"), { recursive: true });
    writeFileSync(join(home, ".claude", "agents", "mine.md"), "x");
    const file = join(dir, "projects", "p", "s2.jsonl");
    const text = (await Bun.file(`${fixtures}/session.jsonl`).text())
      .split("\n")
      .filter(Boolean)
      .map((l, i) => {
        const rec = JSON.parse(l);
        if (rec.type !== "assistant") return l;
        rec.timestamp = `2026-12-01T10:00:0${i}.000Z`;
        rec.requestId = `req_b${i}`;
        rec.message.id = `msg_b${i}`;
        return JSON.stringify(rec);
      })
      .join("\n")
      .replace(
        "ALPHA HOOK ACTIVE synthetic text.",
        "ALPHA HOOK ACTIVE synthetic text.\\\\nAvailable agent types for the Agent tool:\\\\n- mine: my agent",
      );
    writeFileSync(file, `${text}\n`);
    await ingestFile(ledger, file, {});
    await profilePass(ledger, { home, log: () => {} });
    const body = (await (await call("/startup/output?session=s2")).json()) as {
      pieces: { label: string; parts?: { source: string }[] }[];
    };
    const agents = body.pieces.find((p) => p.label === "Agent listing");
    expect(agents?.parts?.map((p) => p.source)).toEqual(["your agents · ~/.claude/agents"]);
  });

  test("tips and tip plans require a session, and a plan requires a tip and scope", async () => {
    const { call } = await rig(ok);
    expect((await call("/startup/tips")).status).toBe(400);
    expect((await call("/startup/tips/plan")).status).toBe(400);
    expect((await call("/startup/tips/plan?session=s1&tip=x")).status).toBe(400);
    expect((await call("/startup/tips/plan?session=s1&tip=x&scope=project")).status).toBe(400);
    expect((await call("/startup/tips?session=nope")).status).toBe(404);
  });

  test("tips come back uncached without starting a count job", async () => {
    let counted = 0;
    const { call, ledger, home, file, dir } = await rig(async (req) => {
      counted++;
      return JSON.stringify(req).length;
    });
    appendFileSync(file, `${JSON.stringify({ type: "system", cwd: join(dir, "proj") })}\n`);
    expect(await profilePass(ledger, { home, log: () => {} })).toBe(1);
    const r = await call("/startup/tips?session=s1");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body = (await r.json()) as {
      tips: { id: string; saving: number | null }[];
      reason?: string;
    };
    await Bun.sleep(100);
    expect(counted).toBe(0);
    expect(body.reason ?? "").toBe("");
    expect(body.tips.length).toBeGreaterThan(0);
    expect(body.tips.every((t) => t.saving === null)).toBe(true);
    expect(body.tips.map((t) => t.id)).toContain("deny-tool-Grep");
    const plan = await call("/startup/tips/plan?session=s1&tip=deny-tool-Grep&scope=user");
    expect(plan.status).toBe(200);
    expect(((await plan.json()) as { change: { value: string } }).change.value).toBe("Grep");
    expect((await call("/startup/tips/plan?session=s1&tip=nope&scope=user")).status).toBe(404);
  });

  test("breakdown reports progress while counting", async () => {
    const { call } = await rig(ok);
    const first = (await (await call("/startup/breakdown?session=s1")).json()) as {
      done: number;
      total: number;
    };
    expect(first).toEqual({ done: 0, total: 0 });
  });

  test("breakdown maps no token to 503 and a failed count to 502 with the reason", async () => {
    const noToken = await rig(async () => {
      throw new NoToken();
    });
    await noToken.call("/startup/breakdown?session=s1");
    const r503 = await settled(noToken.call, "/startup/breakdown?session=s1");
    expect(r503.status).toBe(503);
    expect(await r503.json()).toEqual({
      error: "Not signed in to Claude Code, so this breakdown can't be measured.",
    });

    const failing = await rig(async () => {
      throw new CountFailed("count failed (http 429)");
    });
    await failing.call("/startup/breakdown?session=s1");
    const r502 = await settled(failing.call, "/startup/breakdown?session=s1");
    expect(r502.status).toBe(502);
    expect(await r502.json()).toEqual({ error: "count failed (http 429)" });

    const broken = await rig(async () => {
      throw new TypeError("not a count error");
    });
    await broken.call("/startup/breakdown?session=s1");
    const r500 = await settled(broken.call, "/startup/breakdown?session=s1");
    expect(r500.status).toBe(500);
    expect(await r500.json()).toEqual({ error: "internal error" });
  });

  test("breakdown is unavailable without a job runner", async () => {
    const { call } = await rig(ok, false);
    const r = await call("/startup/breakdown?session=s1");
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: "breakdowns unavailable" });
  });

  test("status answers quickly while a breakdown hangs", async () => {
    const { call } = await rig(() => new Promise<number>(() => {}));
    expect((await call("/startup/breakdown?session=s1")).status).toBe(202);
    await Bun.sleep(20);
    expect((await call("/startup/breakdown?session=s1")).status).toBe(202);
    const t0 = performance.now();
    const status = await call("/status");
    expect(status.status).toBe(200);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

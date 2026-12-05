import { describe, expect, test } from "bun:test";
import {
  activeAlerts,
  alertMessage,
  type Condition,
  evaluateConditions,
  latestFitUnits,
  reconcileAlerts,
} from "../src/alerts";
import { DEFAULT_TPP } from "../src/fit";
import { Ledger } from "../src/ledger";
import { pauseFor, resumeAlerts } from "../src/mute";
import { pendingNotifications, queueNotification } from "../src/outbox";
import type { UsageRow } from "../src/types";
import fixture from "./fixtures/runaway-session.json";

const NOW = new Date("2026-11-13T17:00:00Z");
const RESET_3D = Date.parse("2026-11-16T17:00:00Z") / 1000;
const MIN = 6e4;
const HOUR = 36e5;
const DAY = 24 * HOUR;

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

const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

function meter(l: Ledger, window: string, utilization: number, ageMs = 0, resetsAt = RESET_3D) {
  l.insertMeter([
    { ts: ago(ageMs).slice(0, 19), source: "poll", window, utilization, resetsAt, status: null },
  ]);
}

const kinds = (l: Ledger, now = NOW) => evaluateConditions(l, now).map((c) => c.kind);

function withPeers(l: Ledger) {
  for (let p = 0; p < 10; p++)
    for (let b = 0; b < 20; b++)
      l.upsertUsage(
        row({
          sessionId: `peer${p}`,
          ts: ago(DAY * (1 + b) + p * MIN * 10),
          input: 10_000,
        }),
      );
}

describe("pace", () => {
  test("pace fires when the projection passes 100 percent", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.5);
    l.upsertUsage(row({ ts: ago(HOUR), input: 30_000_000 }));
    expect(kinds(l)).toContain("pace");
  });

  test("pace fires when 24h burn passes 1.3 times the daily budget", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.5);
    l.upsertUsage(row({ ts: ago(10 * HOUR), input: 140_000_000 }));
    const c = evaluateConditions(l, NOW).find((x) => x.kind === "pace");
    expect(c).toBeDefined();
    expect(Number(c?.detail.burnRatio)).toBeGreaterThan(1.3);
  });

  test("six-hour projection ignored under 5M tokens", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.9, 0, Date.parse("2026-11-17T21:00:00Z") / 1000);
    l.upsertUsage(row({ ts: ago(HOUR), input: 4_000_000 }));
    expect(kinds(l)).not.toContain("pace");
  });

  test("pace is not raised on a sample older than 30 minutes", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.5, 31 * MIN);
    l.upsertUsage(row({ ts: ago(HOUR), input: 30_000_000 }));
    expect(kinds(l)).not.toContain("pace");
  });
});

describe("five_hour", () => {
  test("five_hour fires at 80 percent only when a 5h sample exists", () => {
    const l = new Ledger(":memory:");
    meter(l, "5h", 0.8);
    expect(kinds(l)).toContain("five_hour");
    const low = new Ledger(":memory:");
    meter(low, "5h", 0.79);
    expect(kinds(low)).not.toContain("five_hour");
  });

  test("five_hour never fires without a 5h window", () => {
    const l = new Ledger(":memory:");
    meter(l, "7d", 0.99);
    expect(kinds(l)).not.toContain("five_hour");
  });
});

describe("runaway_rate", () => {
  test("runaway_rate fires on a session above 3x the peer p95 and 200k in 10 minutes", () => {
    const l = new Ledger(":memory:");
    withPeers(l);
    l.upsertUsage(row({ sessionId: "hot", ts: ago(2 * MIN), input: 600_000 }));
    const c = evaluateConditions(l, NOW).find((x) => x.kind === "runaway_rate");
    expect(c?.key).toBe("hot");
    expect(c?.detail.sessionId).toBe("hot");
  });

  test("runaway_rate stays quiet below the volume floor", () => {
    const l = new Ledger(":memory:");
    withPeers(l);
    l.upsertUsage(row({ sessionId: "warm", ts: ago(2 * MIN), input: 150_000 }));
    expect(kinds(l)).not.toContain("runaway_rate");
  });

  test("rows with null session_id or agent_id do not crash and are not merged into one session", () => {
    const l = new Ledger(":memory:");
    withPeers(l);
    l.upsertUsage(row({ sessionId: null, ts: ago(MIN), input: 900_000 }));
    l.upsertUsage(row({ sessionId: "a", agentId: null, ts: ago(MIN), input: 120_000 }));
    l.upsertUsage(row({ sessionId: "b", agentId: null, ts: ago(MIN), input: 120_000 }));
    expect(kinds(l)).not.toContain("runaway_rate");
  });
});

describe("fan_out and repeat_tool", () => {
  const agents = (l: Ledger, n: number) => {
    for (let i = 0; i < n; i++)
      l.upsertUsage(row({ sessionId: "f", agentId: `a${i}`, ts: ago(MIN), input: 10 }));
  };

  test("fan_out fires above 8 distinct subagents in 10 minutes", () => {
    const nine = new Ledger(":memory:");
    agents(nine, 9);
    expect(kinds(nine)).toContain("fan_out");
    const eight = new Ledger(":memory:");
    agents(eight, 8);
    expect(kinds(eight)).not.toContain("fan_out");
  });

  const tools = (l: Ledger, n: number, hash: string | null, tool = "Read") => {
    for (let i = 0; i < n; i++)
      l.insertToolUse({
        sessionId: "r",
        toolUseId: `${tool}${hash}${i}`,
        tool,
        bashClass: null,
        ts: ago(MIN),
        usageDedupeKey: "x",
        inputHash: hash,
      });
  };

  test("repeat_tool fires at 6 identical tool+hash in 10 minutes", () => {
    const six = new Ledger(":memory:");
    tools(six, 6, "abc");
    expect(kinds(six)).toContain("repeat_tool");
    const five = new Ledger(":memory:");
    tools(five, 5, "abc");
    tools(five, 20, null);
    expect(kinds(five)).not.toContain("repeat_tool");
  });
});

describe("source_spike", () => {
  const history = (l: Ledger, source: string, perDay: number) => {
    for (let d = 1; d <= 14; d++)
      l.upsertUsage(
        row({ source, sessionId: `h${d}`, ts: ago(d * DAY + 5 * HOUR), input: perDay }),
      );
  };
  const today = (l: Ledger, source: string, n: number) =>
    l.upsertUsage(row({ source, sessionId: "t", ts: "2026-11-13T12:00:00.000Z", input: n }));

  test("source_spike uses the source's own history and the 2M floor", () => {
    const mem = new Ledger(":memory:");
    history(mem, "claude-mem", 1_000_000);
    today(mem, "claude-mem", 3_500_000);
    expect(evaluateConditions(mem, NOW).find((c) => c.kind === "source_spike")?.key).toBe(
      "claude-mem",
    );

    const under = new Ledger(":memory:");
    history(under, "claude-mem", 1_000_000);
    today(under, "claude-mem", 2_500_000);
    expect(kinds(under)).not.toContain("source_spike");

    const floor = new Ledger(":memory:");
    history(floor, "claude-mem", 100_000);
    today(floor, "claude-mem", 1_000_000);
    expect(kinds(floor)).not.toContain("source_spike");

    const tr = new Ledger(":memory:");
    history(tr, "transcript", 2_000_000);
    today(tr, "transcript", 7_000_000);
    expect(evaluateConditions(tr, NOW).find((c) => c.kind === "source_spike")?.key).toBe(
      "transcript",
    );
  });
});

describe("lifecycle", () => {
  const cond: Condition = { kind: "pace", key: "7d", detail: { projection: 1.2 } };
  const setup = () => {
    const l = new Ledger(":memory:");
    const sent: string[][] = [];
    return { l, sent, notify: (t: string, b: string) => sent.push([t, b]) };
  };
  const at = (ms: number) => new Date(NOW.getTime() + ms);

  test("first raise inserts one row and notifies once", () => {
    const { l, sent, notify } = setup();
    reconcileAlerts(l, [cond], NOW, notify);
    expect(activeAlerts(l)).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  test("routes notifier failures to the supplied log", () => {
    const { l } = setup();
    const lines: string[] = [];
    const boom = () => {
      throw new Error("boom");
    };
    reconcileAlerts(l, [cond], NOW, boom, (m) => void lines.push(m));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("notifier threw");
  });

  test("an active condition on the next cycle updates last_ts and does not notify", () => {
    const { l, sent, notify } = setup();
    reconcileAlerts(l, [cond], NOW, notify);
    reconcileAlerts(l, [cond], at(MIN), notify);
    expect(sent).toHaveLength(1);
    const r = l.db.query("SELECT last_ts, first_ts FROM alerts").all() as {
      last_ts: string;
      first_ts: string;
    }[];
    expect(r).toHaveLength(1);
    expect(r[0]?.last_ts).toBe(at(MIN).toISOString());
    expect(r[0]?.first_ts).toBe(NOW.toISOString());
  });

  test("a cleared condition resolves the row", () => {
    const { l, notify } = setup();
    meter(l, "7d", 0.1);
    reconcileAlerts(l, [cond], NOW, notify);
    reconcileAlerts(l, [], at(MIN), notify);
    expect(activeAlerts(l)).toHaveLength(0);
    expect(l.db.query("SELECT state FROM alerts").all()).toEqual([{ state: "resolved" }]);
  });

  test("re-raise after resolve notifies again once renotifyMs has passed", () => {
    const { l, sent, notify } = setup();
    meter(l, "7d", 0.1, -7 * HOUR);
    reconcileAlerts(l, [cond], NOW, notify);
    reconcileAlerts(l, [], at(MIN), notify);
    reconcileAlerts(l, [cond], at(7 * HOUR), notify);
    expect(sent).toHaveLength(2);
    expect(activeAlerts(l)).toHaveLength(1);
  });

  test("oscillation within renotifyMs notifies once but keeps the row active", () => {
    const { l, sent, notify } = setup();
    meter(l, "7d", 0.1);
    reconcileAlerts(l, [cond], NOW, notify);
    reconcileAlerts(l, [], at(MIN), notify);
    reconcileAlerts(l, [cond], at(2 * MIN), notify);
    reconcileAlerts(l, [], at(3 * MIN), notify);
    reconcileAlerts(l, [cond], at(4 * MIN), notify);
    expect(sent).toHaveLength(1);
    expect(activeAlerts(l)).toHaveLength(1);
  });

  test("a stale 7d sample keeps an active pace row", () => {
    const { l, notify } = setup();
    meter(l, "7d", 0.1, 2 * HOUR);
    reconcileAlerts(l, [cond], NOW, notify);
    reconcileAlerts(l, [], at(MIN), notify);
    expect(activeAlerts(l)).toHaveLength(1);
  });

  test("a 23h-old sample still holds an active pace row", () => {
    const { l, notify } = setup();
    meter(l, "7d", 0.1, 23 * HOUR);
    reconcileAlerts(l, [cond], NOW, notify);
    reconcileAlerts(l, [], at(MIN), notify);
    expect(activeAlerts(l)).toHaveLength(1);
  });

  test("a 25h-old sample no longer holds an active pace row", () => {
    const { l, notify } = setup();
    meter(l, "7d", 0.1, 25 * HOUR);
    reconcileAlerts(l, [cond], NOW, notify);
    reconcileAlerts(l, [], at(MIN), notify);
    expect(activeAlerts(l)).toHaveLength(0);
  });

  test("with no 7d sample at all an active pace row resolves", () => {
    const { l, notify } = setup();
    reconcileAlerts(l, [cond], NOW, notify);
    reconcileAlerts(l, [], at(MIN), notify);
    expect(activeAlerts(l)).toHaveLength(0);
  });

  test("the notifier runs after the transaction has committed", () => {
    const { l } = setup();
    const seen: { inTx: boolean; rows: number }[] = [];
    reconcileAlerts(l, [cond], NOW, () => {
      seen.push({
        inTx: l.db.inTransaction,
        rows: (l.db.query("SELECT count(*) AS n FROM alerts").get() as { n: number }).n,
      });
    });
    expect(seen).toEqual([{ inTx: false, rows: 1 }]);
  });

  test("an active alert renotifies after 6 hours", () => {
    const { l, sent, notify } = setup();
    reconcileAlerts(l, [cond], NOW, notify);
    reconcileAlerts(l, [cond], at(6 * HOUR - MIN), notify);
    expect(sent).toHaveLength(1);
    reconcileAlerts(l, [cond], at(6 * HOUR), notify);
    expect(sent).toHaveLength(2);
  });

  test("a throwing notifier does not break reconcile", () => {
    const { l } = setup();
    reconcileAlerts(l, [cond], NOW, () => {
      throw new Error("boom");
    });
    expect(activeAlerts(l)).toHaveLength(1);
  });
});

describe("replay", () => {
  type FRow = (typeof fixture.rows)[number];
  const load = (rows: FRow[]) => {
    const l = new Ledger(":memory:");
    rows.forEach((r, i) => {
      l.upsertUsage(
        row({
          dedupeKey: `f${i}`,
          ts: r.ts,
          model: r.model,
          input: r.input,
          output: r.output,
          cacheWrite5m: r.cacheWrite5m,
          cacheWrite1h: r.cacheWrite1h,
          cacheRead: r.cacheRead,
          sessionId: r.session,
        }),
      );
    });
    return l;
  };
  const runaway = fixture.rows.filter((r) => r.session === "s1");
  const lastTs = runaway.map((r) => r.ts).sort()[runaway.length - 1] ?? "";
  const now = new Date(Date.parse(lastTs) + 1000);

  test("replaying the recorded runaway fixture fires runaway_rate", () => {
    const hits = evaluateConditions(load(fixture.rows), now).filter(
      (c) => c.kind === "runaway_rate",
    );
    expect(hits.map((h) => h.key)).toEqual(["s1"]);
  });

  test("the calm fixture fires nothing", () => {
    const calm = fixture.rows.filter((r) => r.session !== "s1");
    expect(evaluateConditions(load(calm), now)).toEqual([]);
  });
});

describe("latestFitUnits", () => {
  test("falls back to the default tpp when the stored one is zero", () => {
    const l = new Ledger(":memory:");
    l.db.exec(
      "INSERT INTO fit_runs (ts, window_start, tpp, weighting, error, intervals, label) VALUES ('2026-11-10T00:00:00Z', NULL, 0, 'fresh', 0.05, 12, 'fitted')",
    );
    expect(latestFitUnits(l)).toEqual({ tpp: DEFAULT_TPP, weighting: "cost" });
  });
});

describe("activeAlerts", () => {
  test("a corrupt detail yields an empty detail instead of throwing", () => {
    const l = new Ledger(":memory:");
    l.db.exec(
      "INSERT INTO alerts (kind, key, state, first_ts, last_ts, detail) VALUES ('pace', '7d', 'active', '2026-11-13T16:00:00Z', '2026-11-13T16:00:00Z', '{bad')",
    );
    expect(activeAlerts(l)).toEqual([
      { kind: "pace", key: "7d", firstTs: "2026-11-13T16:00:00Z", detail: {} },
    ]);
  });
});

describe("five hour condition", () => {
  test("a sample with a malformed timestamp is treated as stale", () => {
    const l = new Ledger(":memory:");
    l.insertMeter([
      {
        ts: "garbage",
        source: "poll",
        window: "5h",
        utilization: 0.99,
        resetsAt: RESET_3D,
        status: null,
      },
    ]);
    expect(kinds(l)).not.toContain("five_hour");
  });
});

describe("alertMessage", () => {
  const SID = "3f2a9c1e-77aa-4b7e-9d21-0123456789ab";
  const cases: { c: Condition; title: string; body: RegExp }[] = [
    {
      c: {
        kind: "pace",
        key: "7d",
        detail: { projection: 1.31, burnRatio: 2.94, utilization: 0.4 },
      },
      title: "Claude Ledger: spending fast",
      body: /about 2\.9× your daily budget.*131%/,
    },
    {
      c: { kind: "five_hour", key: "5h", detail: { utilization: 0.83 } },
      title: "Claude Ledger: 5 hour limit nearly reached",
      body: /83%/,
    },
    {
      c: {
        kind: "runaway_rate",
        key: SID,
        detail: { sessionId: SID, tokens10m: 1_500_000, ratePerMin: 150_000, p95PerMin: 30_000 },
      },
      title: "Claude Ledger: a session is running hot",
      body: /1\.5M tokens.*5×/,
    },
    {
      c: { kind: "fan_out", key: SID, detail: { sessionId: SID, subagents: 12 } },
      title: "Claude Ledger: many subagents",
      body: /12 subagents/,
    },
    {
      c: {
        kind: "repeat_tool",
        key: `${SID}:Bash:h`,
        detail: { sessionId: SID, tool: "Bash", repeats: 9 },
      },
      title: "Claude Ledger: repeated tool call",
      body: /same Bash call 9 times/,
    },
    {
      c: {
        kind: "source_spike",
        key: "claude-mem",
        detail: { dayTotal: 9_000_000, median14d: 2_000_000 },
      },
      title: "Claude Ledger: usage spike",
      body: /claude-mem.*9\.0M tokens.*4\.5×/,
    },
  ];

  for (const { c, title, body } of cases)
    test(`${c.kind} reads as plain English`, () => {
      const m = alertMessage(c);
      expect(m.title).toBe(title);
      expect(m.body).toMatch(body);
      for (const text of [m.title, m.body]) {
        expect(text).not.toContain("=");
        expect(text).not.toContain(SID);
        expect(text).not.toMatch(/session [0-9a-f]{4}/i);
        expect(text).not.toMatch(/[—–]/);
      }
    });

  test("a condition with unreadable detail uses a generic sentence with no invented figures", () => {
    for (const kind of [
      "pace",
      "five_hour",
      "runaway_rate",
      "fan_out",
      "repeat_tool",
      "source_spike",
    ] as const) {
      const m = alertMessage({ kind, key: "k", detail: {} });
      expect(m.body.length).toBeGreaterThan(10);
      expect(m.body).not.toMatch(/NaN|undefined|Infinity|\b0\b|0%|0M/);
    }
  });

  test("a muted reconcile queues nothing, an unmuted one queues the copy", () => {
    const l = new Ledger(":memory:");
    const queue = (title: string, body: string, kind: string) =>
      queueNotification(l, kind, title, body, NOW);
    pauseFor(l, NOW, { minutes: 15 });
    reconcileAlerts(
      l,
      [{ kind: "five_hour", key: "5h", detail: { utilization: 0.9 } }],
      NOW,
      queue,
    );
    expect(pendingNotifications(l, NOW)).toEqual([]);
    resumeAlerts(l);
    reconcileAlerts(l, [{ kind: "fan_out", key: "s", detail: { subagents: 9 } }], NOW, queue);
    expect(pendingNotifications(l, NOW).map((p) => p.kind)).toEqual(["fan_out"]);
  });
});

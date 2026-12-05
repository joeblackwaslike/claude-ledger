import { describe, expect, test } from "bun:test";
import { Ledger } from "../src/ledger";
import { defaultRange, startupList } from "../src/startup/list";
import type { UsageRow } from "../src/types";

const DAY = 864e5;
const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const at = (ms: number) => new Date(ms).toISOString();

let seq = 0;
const row = (over: Partial<UsageRow>): UsageRow => ({
  source: "transcript",
  dedupeKey: `k${seq++}`,
  ts: at(T0),
  input: 10,
  output: 5,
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
  project: "proj",
  branch: null,
  pr: null,
  workKind: null,
  turnIndex: 1,
  ...over,
});

function startup(l: Ledger, over: Partial<UsageRow> & { size?: number }) {
  const { size = 1000, ...rest } = over;
  l.upsertUsage(
    row({
      kind: "startup",
      turnIndex: 0,
      input: 100,
      cacheWrite5m: 0,
      cacheWrite1h: size - 100 - 300,
      cacheRead: 300,
      ...rest,
    }),
  );
}

const range = { from: at(T0 - DAY), to: at(T0 + DAY) };

describe("startupList", () => {
  test("lists sessions and subagents in range with startup size including cache read", () => {
    const l = new Ledger(":memory:");
    startup(l, { sessionId: "a", ts: at(T0), size: 1000 });
    l.upsertUsage(row({ sessionId: "a", ts: at(T0 + 1000), output: 40 }));
    l.upsertUsage(row({ sessionId: "a", ts: at(T0 + 2000), output: 60 }));
    startup(l, {
      sessionId: "a",
      agentId: "ag1",
      agentType: "Explore",
      parentSessionId: "a",
      ts: at(T0 + 500),
      size: 400,
    });
    const sessions = startupList(l, { ...range, kind: "session" });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      sessionId: "a",
      agentId: null,
      project: "proj",
      startup: 1000,
      cacheWrite: 600,
      input: 100,
      cacheReadShare: 0.3,
      output: 5 + 40 + 60,
      turns: 3,
      status: "pending",
      spike: null,
    });
    const agents = startupList(l, { ...range, kind: "subagent" });
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({
      sessionId: "a",
      agentId: "ag1",
      agentType: "Explore",
      parentSessionId: "a",
      startup: 400,
    });
  });

  test("excludes sessions that started outside the range and sorts newest first", () => {
    const l = new Ledger(":memory:");
    startup(l, { sessionId: "old", ts: at(T0 - 3 * DAY) });
    l.upsertUsage(row({ sessionId: "old", ts: at(T0) }));
    startup(l, { sessionId: "x", ts: at(T0 - 1000) });
    startup(l, { sessionId: "y", ts: at(T0 + 1000) });
    const rows = startupList(l, { ...range, kind: "session" });
    expect(rows.map((r) => r.sessionId)).toEqual(["y", "x"]);
  });

  test("a session without a first reply shows a dash status and null size", () => {
    const l = new Ledger(":memory:");
    l.upsertUsage(row({ sessionId: "n", ts: at(T0), turnIndex: 2 }));
    const [r] = startupList(l, { ...range, kind: "session" });
    expect(r).toMatchObject({
      sessionId: "n",
      startup: null,
      cacheWrite: null,
      input: null,
      cacheReadShare: null,
      status: "no-first-reply",
      spike: null,
    });
  });

  test("shows the stored profile status once a profile exists", () => {
    const l = new Ledger(":memory:");
    startup(l, { sessionId: "p" });
    l.db
      .query(
        "INSERT INTO startup_profiles (session_id, agent_id, status, version, built_at) VALUES ('p', '', 'no-request', 1, 'x')",
      )
      .run();
    expect(startupList(l, { ...range, kind: "session" })[0]?.status).toBe("no-request");
  });

  test("null project filters as (no project)", () => {
    const l = new Ledger(":memory:");
    startup(l, { sessionId: "a", project: null });
    startup(l, { sessionId: "b", project: "proj" });
    const none = startupList(l, { ...range, kind: "session", project: "(no project)" });
    expect(none.map((r) => r.sessionId)).toEqual(["a"]);
    const proj = startupList(l, { ...range, kind: "session", project: "proj" });
    expect(proj.map((r) => r.sessionId)).toEqual(["b"]);
    expect(startupList(l, { ...range, kind: "session" })).toHaveLength(2);
  });
});

describe("spikes", () => {
  const seed = (l: Ledger, n: number, size: number, extra: Partial<UsageRow> = {}) => {
    for (let i = 0; i < n; i++)
      startup(l, { sessionId: `h${seq++}`, ts: at(T0 - (i + 1) * 3600e3), size, ...extra });
  };

  test("marks a spike at twice the 7-day median of the same kind", () => {
    const l = new Ledger(":memory:");
    seed(l, 5, 1000);
    startup(l, { sessionId: "hot", ts: at(T0), size: 2000 });
    startup(l, { sessionId: "calm", ts: at(T0 + 1000), size: 1999 });
    const byId = new Map(
      startupList(l, { ...range, kind: "session" }).map((r) => [r.sessionId, r]),
    );
    expect(byId.get("hot")?.spike).toBe(2);
    expect(byId.get("calm")?.spike).toBeNull();
  });

  test("no spike with fewer than 5 rows", () => {
    const l = new Ledger(":memory:");
    seed(l, 4, 1000);
    startup(l, { sessionId: "hot", ts: at(T0), size: 5000 });
    const hot = startupList(l, { ...range, kind: "session" }).find((r) => r.sessionId === "hot");
    expect(hot?.spike).toBeNull();
  });

  test("ignores rows older than 7 days", () => {
    const l = new Ledger(":memory:");
    for (let i = 0; i < 5; i++)
      startup(l, { sessionId: `old${i}`, ts: at(T0 - 8 * DAY - i * 1000), size: 1000 });
    startup(l, { sessionId: "hot", ts: at(T0), size: 5000 });
    const hot = startupList(l, { ...range, kind: "session" }).find((r) => r.sessionId === "hot");
    expect(hot?.spike).toBeNull();
  });

  test("subagent spikes compare the same agent type", () => {
    const l = new Ledger(":memory:");
    seed(l, 5, 1000, { agentId: "x", agentType: "Explore" });
    seed(l, 5, 4000, { agentId: "y", agentType: "Plan" });
    startup(l, { sessionId: "e", agentId: "e1", agentType: "Explore", ts: at(T0), size: 2000 });
    startup(l, { sessionId: "p", agentId: "p1", agentType: "Plan", ts: at(T0 + 1000), size: 2000 });
    const byId = new Map(
      startupList(l, { ...range, kind: "subagent" }).map((r) => [r.sessionId, r]),
    );
    expect(byId.get("e")?.spike).toBe(2);
    expect(byId.get("p")?.spike).toBeNull();
  });

  test("spikes compare sessions within the same project", () => {
    const l = new Ledger(":memory:");
    seed(l, 5, 1000, { project: "B" });
    startup(l, { sessionId: "bigA", project: "A", ts: at(T0), size: 5000 });
    const alone = startupList(l, { ...range, kind: "session" }).find((r) => r.sessionId === "bigA");
    expect(alone?.spike).toBeNull();
    seed(l, 5, 1000, { project: "A" });
    const among = startupList(l, { ...range, kind: "session" }).find((r) => r.sessionId === "bigA");
    expect(among?.spike).toBe(5);
  });

  test("null project forms its own spike group", () => {
    const l = new Ledger(":memory:");
    seed(l, 5, 1000, { project: "A" });
    startup(l, { sessionId: "bigNone", project: null, ts: at(T0), size: 5000 });
    const lone = startupList(l, { ...range, kind: "session" }).find(
      (r) => r.sessionId === "bigNone",
    );
    expect(lone?.spike).toBeNull();
    seed(l, 5, 1000, { project: null });
    const grouped = startupList(l, { ...range, kind: "session" }).find(
      (r) => r.sessionId === "bigNone",
    );
    expect(grouped?.spike).toBe(5);
  });

  test("subagent spikes also need the same project", () => {
    const l = new Ledger(":memory:");
    seed(l, 5, 1000, { agentId: "x", agentType: "Explore", project: "B" });
    startup(l, {
      sessionId: "e",
      agentId: "e1",
      agentType: "Explore",
      project: "A",
      ts: at(T0),
      size: 5000,
    });
    const e = startupList(l, { ...range, kind: "subagent" }).find((r) => r.sessionId === "e");
    expect(e?.spike).toBeNull();
  });

  test("main sessions are not compared with subagents", () => {
    const l = new Ledger(":memory:");
    seed(l, 5, 1000, { agentId: "x", agentType: "Explore" });
    startup(l, { sessionId: "m", ts: at(T0), size: 5000 });
    const [m] = startupList(l, { ...range, kind: "session" });
    expect(m?.spike).toBeNull();
  });
});

describe("defaultRange", () => {
  test("defaults to 24 hours ending at the newest session and selects it", () => {
    const l = new Ledger(":memory:");
    startup(l, { sessionId: "older", ts: at(T0 - 2 * DAY) });
    startup(l, { sessionId: "newest", ts: at(T0 - 1000) });
    l.upsertUsage(row({ sessionId: "newest", ts: at(T0) }));
    startup(l, { sessionId: "sub", agentId: "a1", ts: at(T0 + 5000) });
    const r = defaultRange(l);
    expect(r.selected).toEqual({ sessionId: "newest", agentId: null });
    expect(Date.parse(r.to)).toBeGreaterThan(T0 - 1000);
    expect(Date.parse(r.to) - Date.parse(r.from)).toBe(DAY);
    const rows = startupList(l, { from: r.from, to: r.to, kind: "session" });
    expect(rows.map((x) => x.sessionId)).toEqual(["newest"]);
  });

  test("a session whose latest usage is over a day after its startup stays in its own default list", () => {
    const l = new Ledger(":memory:");
    startup(l, { sessionId: "long", ts: at(T0) });
    l.upsertUsage(row({ sessionId: "long", ts: at(T0 + 2 * DAY) }));
    const r = defaultRange(l);
    expect(r.selected).toEqual({ sessionId: "long", agentId: null });
    const rows = startupList(l, { from: r.from, to: r.to, kind: "session" });
    expect(rows.map((x) => x.sessionId)).toContain("long");
  });

  test("selects the session with the latest startup even when an older session has later usage", () => {
    const l = new Ledger(":memory:");
    startup(l, { sessionId: "old", ts: at(T0 - 3 * DAY) });
    l.upsertUsage(row({ sessionId: "old", ts: at(T0 + DAY) }));
    startup(l, { sessionId: "new", ts: at(T0) });
    const r = defaultRange(l);
    expect(r.selected).toEqual({ sessionId: "new", agentId: null });
    const rows = startupList(l, { from: r.from, to: r.to, kind: "session" });
    expect(rows.map((x) => x.sessionId)).toContain("new");
  });

  test("a one-row session is still inside its own default range", () => {
    const l = new Ledger(":memory:");
    startup(l, { sessionId: "only", ts: at(T0) });
    const r = defaultRange(l);
    expect(startupList(l, { from: r.from, to: r.to, kind: "session" })).toHaveLength(1);
  });

  test("empty ledger gives no rows and no selection", () => {
    const l = new Ledger(":memory:");
    const r = defaultRange(l);
    expect(r.selected).toBeNull();
    expect(startupList(l, { from: r.from, to: r.to, kind: "session" })).toEqual([]);
    expect(Date.parse(r.to)).toBeGreaterThan(Date.parse(r.from));
  });
});

import { apiHandler } from "../src/api";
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
  sessionId: "s1",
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

const ledger = new Ledger(":memory:");
const sample = (window: string, utilization: number, ageMs: number) =>
  ledger.insertMeter([
    {
      ts: ago(ageMs).slice(0, 19),
      source: "poll",
      window,
      utilization,
      resetsAt: RESET,
      status: null,
    },
  ]);
sample("7d", 0.3, 5 * 6e4);
sample("7d", 0.28, 3 * HOUR);
sample("5h", 0.4, 5 * 6e4);
ledger.db
  .query(
    "INSERT INTO fit_runs (ts, window_start, tpp, weighting, error, intervals, label) VALUES (?, NULL, ?, 'cost', 0.05, 12, 'fitted')",
  )
  .run(ago(HOUR), 1_000_000);
const projects = ["agent-harness", "claude-ledger", "ai-listings"];
for (let h = 0; h < 30; h++)
  ledger.upsertUsage(
    row({
      ts: ago(h * HOUR + 600_000),
      input: 150_000 + (h % 5) * 60_000,
      output: 40_000,
      sessionId: `s${h % 3}`,
      project: projects[h % 3] ?? null,
    }),
  );
ledger.db
  .query(
    "INSERT INTO alerts (kind, key, state, first_ts, last_ts, notified_ts, detail) VALUES ('fan_out', 's1', 'active', ?, ?, ?, ?)",
  )
  .run(ago(20 * 6e4), ago(10 * 6e4), ago(10 * 6e4), JSON.stringify({ subagents: 14 }));

const poller = new QuotaPoller({
  ledger,
  readToken: () => ({ ok: true, token: "fixture", plan: "max" }),
  fetchUsage: async () => ({
    kind: "ok",
    fiveHour: { usedPct: 40, resetsAt: RESET },
    weekly: { usedPct: 30, resetsAt: RESET },
  }),
  now: () => NOW,
});
const handle = apiHandler({ ledger, poller, now: () => NOW, version: "fixture" });
await handle(new Request("http://x/quota/refresh", { method: "POST" }));
const res = await handle(new Request("http://x/popover?range=today&burn=6"));
console.log(JSON.stringify(await res.json(), null, 2));

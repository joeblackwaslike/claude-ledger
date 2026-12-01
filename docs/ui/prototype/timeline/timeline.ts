import { latestFitUnits } from "/Users/joe/github/joeblackwaslike/agent-harness/ops/quota-ledger/src/alerts";
import { Ledger } from "/Users/joe/github/joeblackwaslike/agent-harness/ops/quota-ledger/src/ledger";
import { rowWeight } from "/Users/joe/github/joeblackwaslike/agent-harness/ops/quota-ledger/src/weights";

const [db, fromIso, toIso, project] = process.argv.slice(2);
const ledger = new Ledger(db);
const { weighting } = latestFitUnits(ledger);
type Row = { ts: string; sessionId: string; agentId: string | null; agentType: string | null; depth: number | null; model: string | null; workKind: string | null; branch: string | null; project: string | null; input: number; output: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number };
const rows = ledger.db
  .query(
    `SELECT ts, session_id sessionId, agent_id agentId, agent_type agentType, spawn_depth depth, model, work_kind workKind, branch, project,
            COALESCE(input,0) input, COALESCE(output,0) output, COALESCE(cache_write_5m,0) cacheWrite5m,
            COALESCE(cache_write_1h,0) cacheWrite1h, COALESCE(cache_read,0) cacheRead
     FROM usage WHERE source='transcript' AND ts >= ? AND ts < ?
       AND session_id IN (SELECT DISTINCT session_id FROM usage WHERE source='transcript' AND (? = 'ALL' OR project = ?) AND ts >= ? AND ts < ?) ORDER BY ts`,
  )
  .all(fromIso, toIso, project, project, fromIso, toIso) as Row[];

const t0 = Date.parse(fromIso);
const BUCKET = 15 * 60_000;
const nb = Math.ceil((Date.parse(toIso) - t0) / BUCKET);
const ms = (ts: string) => Date.parse(ts.endsWith("Z") ? ts : `${ts}Z`);
const bump = (m: Record<string, number>, k: string, v: number) => { m[k] = (m[k] ?? 0) + v; };

type Agent = { id: string; type: string; depth: number; start: number; end: number; tok: number; startup: number; turns: number; out: number; cacheRead: number; models: Record<string, number>; kinds: Record<string, number> };
type Sess = { id: string; project: string; runs: number; branch: string | null; start: number; end: number; tok: number; turns: number; buckets: number[]; main: Agent; agents: Map<string, Agent> };
const sessions = new Map<string, Sess>();
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const laneOf = (r: Row) => { const p = r.project ?? "?"; return p === "claude-mem" ? ["claude-mem", "claude-mem"] : ULID.test(p) ? ["temp-folders", "temp folders"] : [r.sessionId, p]; };
const runsSeen = new Map<string, Set<string>>();
const newAgent = (id: string, type: string, depth: number, at: number): Agent => ({ id, type, depth, start: at, end: at, tok: 0, startup: 0, turns: 0, out: 0, cacheRead: 0, models: {}, kinds: {} });

for (const r of rows) {
  const at = ms(r.ts), v = rowWeight(r as never, weighting);
  const [laneId, laneProject] = laneOf(r);
  let s = sessions.get(laneId);
  if (!s) { s = { id: laneId, project: laneProject, runs: 0, branch: r.branch, start: at, end: at, tok: 0, turns: 0, buckets: new Array(nb).fill(0), main: newAgent("main", "main", 0, at), agents: new Map() }; sessions.set(laneId, s); }
  const seen = runsSeen.get(laneId) ?? new Set<string>(); seen.add(r.sessionId); runsSeen.set(laneId, seen); s.runs = seen.size;
  s.end = at; s.tok += v; s.turns++;
  s.buckets[Math.min(nb - 1, Math.floor((at - t0) / BUCKET))] += v;
  let a = r.agentId ? s.agents.get(r.agentId) : s.main;
  if (!a) { a = newAgent(r.agentId!, r.agentType ?? "subagent", r.depth ?? 1, at); s.agents.set(r.agentId!, a); }
  if (a.turns === 0) a.startup = v;
  a.end = at; a.tok += v; a.turns++; a.out += r.output; a.cacheRead += r.cacheRead;
  bump(a.models, (r.model ?? "?").replace("claude-", ""), v);
  bump(a.kinds, r.workKind ?? "other", v);
}

const M = (v: number) => +(v / 1e6).toFixed(3);
const top = (m: Record<string, number>) => Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, M(v)]);
const agentOut = (a: Agent) => ({ id: a.id.slice(0, 8), type: a.type, depth: a.depth, start: a.start, end: a.end, tokM: M(a.tok), startupM: M(a.startup), turns: a.turns, outK: Math.round(a.out / 1000), cacheReadM: M(a.cacheRead), models: top(a.models), kinds: top(a.kinds) });
console.log(
  JSON.stringify({
    from: t0, to: Date.parse(toIso), bucketMin: 15,
    sessions: [...sessions.values()].sort((a, b) => b.tok - a.tok).map((s) => ({
      id: s.id.slice(0, 8), project: s.project, runs: s.runs, branch: s.branch, start: s.start, end: s.end, tokM: M(s.tok), turns: s.turns,
      bucketsM: s.buckets.map((b) => +(b / 1e6).toFixed(3)),
      main: agentOut(s.main),
      agents: [...s.agents.values()].sort((a, b) => a.start - b.start).map(agentOut),
    })),
  }),
);

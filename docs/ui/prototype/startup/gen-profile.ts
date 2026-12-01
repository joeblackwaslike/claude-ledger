type Row = { group: string; name: string; tokens: number };
type Count = { count_tokens_full: number; framing: number; reported_usage: { cache_write: number; input: number }; rows: Row[] };
type Listing = { listing_tokens: number; entries: number; groups: { group: string; entries: number; tokens: number }[] };
type Panel = { title: string; note: string; before: string; after: string; beforeListing: string; afterListing: string };

const [cfgPath, out] = Bun.argv.slice(2);
const cfg: { heading: string; sub: string; panels: Panel[] } = await Bun.file(cfgPath).json();
const load = async <T>(p: string): Promise<T> => Bun.file(p).json();

const HOOKS: [RegExp, string][] = [
  [/ADHD MODE/, "i-have-adhd"], [/PONYTAIL/, "ponytail"], [/bd prime/, "bd prime"],
  [/EXTREMELY_IMPORTANT|superpowers|hook additional context/, "superpowers"], [/persisted-output|lessons-learned/, "lessons-learned"],
  [/TS5023|tsc/, "tsc check (erroring)"],
];
const OTHER: [RegExp, string][] = [
  [/^The following MCP servers have provided instructions/, "MCP server instructions"],
  [/^# MCP Server/, "MCP server instructions"],
  [/failed to connect/, "MCP servers that failed to connect"],
  [/require authentication/, "MCP servers needing sign-in"],
  [/^You have been invoked|following environment/, "Environment"],
  [/As you answer the user's questions/, "User context (email, git status)"],
  [/^When you launch multiple agents/, "Parallel-agents note"],
];
import { lstatSync, readdirSync, realpathSync } from "node:fs";
const HOME = "/Users/joe";
const userLinks: [string, string][] = [];
function collectLinks(dir: string, depth: number) {
  for (const name of readdirSync(dir)) {
    const p = `${dir}/${name}`;
    const st = lstatSync(p);
    if (st.isSymbolicLink()) userLinks.push([realpathSync(p), p]);
    else if (st.isDirectory() && depth > 0) collectLinks(p, depth - 1);
  }
}
for (const f of ["CLAUDE.md", "AGENTS.md"]) {
  try { const p = `${HOME}/.claude/${f}`; if (lstatSync(p).isSymbolicLink()) userLinks.push([realpathSync(p), p]); } catch {}
}
collectLinks(`${HOME}/.claude/rules`, 3);
userLinks.sort((a, b) => b[0].length - a[0].length);
const asLoaded = (s: string) => {
  const hit = userLinks.find(([target]) => s === target || s.startsWith(target + "/"));
  return hit ? hit[1] + s.slice(hit[0].length) : s;
};
const home = (s: string) => asLoaded(s).replace(/^\/Users\/joe/, "~");

function classify(r: Row, prompt: boolean): [string, string] {
  const n = r.name.trim();
  if (r.group === "System prompt") return ["System prompt", "System prompt · " + n.replace(/^block \d+:\s*/, "").slice(0, 48) + "…"];
  if (r.group === "Tool definitions") return ["Tool definitions", n];
  if (/^The following skills are available/.test(n)) return ["Listings", "Skill listing"];
  if (/^Available agent types/.test(n)) return ["Listings", "Agent listing"];
  if (/^The following deferred/.test(n)) return ["Listings", "Deferred tool list"];
  const hook = /^(SessionStart|SubagentStart)/.exec(n);
  if (hook) {
    const label = HOOKS.find(([re]) => re.test(n))?.[1] ?? n.slice(0, 40);
    return ["Hook output", `${label} (${hook[1]})`];
  }
  const c = /^Contents of (\S+)/.exec(n);
  if (c) return ["Instructions", home(c[1])];
  if (/Codebase and user instructions are shown below/.test(n)) return ["Instructions", "Instructions wrapper"];
  const o = OTHER.find(([re]) => re.test(n));
  if (o) return ["Other context", o[1]];
  if (prompt) return ["Other context", "Your prompt"];
  return ["Other context", n.slice(0, 60)];
}

function bucket(c: Count) {
  const m = new Map<string, Map<string, number>>();
  const userRows = c.rows.filter((r) => r.group === "user message");
  const last = userRows.at(-1);
  for (const r of c.rows) {
    const [g, label] = classify(r, r === last);
    const gm = m.get(g) ?? new Map<string, number>();
    gm.set(label, (gm.get(label) ?? 0) + r.tokens);
    m.set(g, gm);
  }
  return m;
}

const fmt = (n: number) => n.toLocaleString("en-US");
const k = (n: number) => (Math.abs(n) >= 1000 ? (n / 1000).toFixed(1) + "K" : String(n));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const delta = (a: number, b: number) => {
  const d = a - b;
  if (d === 0) return `<td class="n dz">—</td>`;
  return `<td class="n ${d < 0 ? "dn" : "up"}">${d < 0 ? "−" : "+"}${k(Math.abs(d))}</td>`;
};
const ORDER = ["Listings", "Tool definitions", "Other context", "Instructions", "Hook output", "System prompt"];

const [countPath, listingPath, title, sub, outPath] = Bun.argv.slice(2);
const A = await load<Count>(countPath), L = await load<Listing>(listingPath);
const total = A.count_tokens_full, billed = A.reported_usage.cache_write + A.reported_usage.input;
const b = bucket(A);
const sumOf = (m: Map<string, number>) => [...m.values()].reduce((s, v) => s + v, 0);
const order = [...b.keys()].sort((x, y) => sumOf(b.get(y)!) - sumOf(b.get(x)!));
const listingSub = `<table class="sub">${L.groups.map((g) => `<tr><td>${esc(g.group)}</td><td class="n">${g.entries} entries</td><td class="n">${k(g.tokens)}</td></tr>`).join("")}</table>`;
const groupsHtml = order.map((g) => {
  const m = b.get(g)!; const t = sumOf(m);
  const rows = [...m.entries()].sort((x, y) => y[1] - x[1]).map(([l, v]) => {
    const name = l === "Skill listing" ? `Skill listing${listingSub}` : esc(l);
    return `<tr><td>${name}</td><td class="n">${k(v)}</td><td class="bar"><i style="width:${(v / total * 100).toFixed(2)}%"></i></td></tr>`;
  }).join("");
  return `<details class="grp" open><summary>${g}<span>${k(t)} · ${Math.round(t / total * 100)}%</span></summary><div class="tw"><table>${rows}</table></div></details>`;
}).join("\n");
const css = (await Bun.file(Bun.argv[7]).text()).match(/<style>[\s\S]*?<\/style>/)![0];
await Bun.write(outPath, `${css}<div class="wrap"><h1>${esc(title)}</h1><p class="sub0">${esc(sub)}</p>
<div class="tiles"><div class="tile"><b>${fmt(total)}</b><span>startup tokens (count_tokens)</span></div>
<div class="tile"><b>${fmt(billed)}</b><span>billed first call: ${fmt(A.reported_usage.cache_write)} cache write · 0 read</span></div>
<div class="tile"><b class="ok">${Math.abs(billed - total) <= 2 ? "✓ exact" : "≠"}</b><span>count vs bill</span></div></div>
${groupsHtml}
<details class="grp"><summary>Request framing<span>${A.framing}</span></summary><div class="tw"><table><tr><td>Total minus the sum of the pieces: message and tool-use wrapping.</td></tr></table></div></details>
<p class="foot">Each piece is measured by removing it from the real request and recounting.</p></div>`);
console.log(outPath);

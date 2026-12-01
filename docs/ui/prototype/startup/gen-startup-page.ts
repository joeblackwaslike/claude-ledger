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

async function panel(p: Panel): Promise<string> {
  const [A, B, LA, LB] = await Promise.all([load<Count>(p.after), load<Count>(p.before), load<Listing>(p.afterListing), load<Listing>(p.beforeListing)]);
  const ba = bucket(A), bb = bucket(B);
  const total = A.count_tokens_full;
  const billed = A.reported_usage.cache_write + A.reported_usage.input;
  const sum = (m?: Map<string, number>) => [...(m?.values() ?? [])].reduce((s, v) => s + v, 0);
  const listingSub = () => {
    const keys = [...new Set([...LA.groups.map((g) => g.group), ...LB.groups.map((g) => g.group)])];
    const rows = keys.map((g) => ({ g, a: LA.groups.find((x) => x.group === g), b: LB.groups.find((x) => x.group === g) }))
      .sort((x, y) => (y.a?.tokens ?? 0) - (x.a?.tokens ?? 0));
    return `<table class="sub"><tr class="hd"><td>Source</td><td class="n">now</td><td class="n">before</td><td class="n">change</td></tr>${rows.map(({ g, a, b }) =>
      `<tr><td>${esc(g)} <span class="hint">${a ? a.entries : 0} entries</span></td><td class="n">${fmt(a?.tokens ?? 0)}</td><td class="n hint">${fmt(b?.tokens ?? 0)}</td>${delta(a?.tokens ?? 0, b?.tokens ?? 0)}</tr>`).join("")}</table>`;
  };
  const groups = ORDER.map((g) => {
    const ma = ba.get(g) ?? new Map(), mb = bb.get(g) ?? new Map();
    const labels = [...new Set([...ma.keys(), ...mb.keys()])].sort((x, y) => (ma.get(y) ?? 0) - (ma.get(x) ?? 0) || (mb.get(y) ?? 0) - (mb.get(x) ?? 0));
    const ta = sum(ma), tb = sum(mb);
    const body = labels.map((l) => {
      const a = ma.get(l) ?? 0, b = mb.get(l) ?? 0;
      const name = l === "Skill listing" ? `<details><summary>Skill listing</summary>${listingSub()}</details>` : esc(l);
      return `<tr><td>${name}</td><td class="n">${a ? fmt(a) : "—"}</td><td class="n hint">${b ? fmt(b) : "—"}</td>${delta(a, b)}<td class="bar"><i style="width:${(a / total * 100).toFixed(2)}%"></i></td></tr>`;
    }).join("");
    return `<details class="grp" ${g === "Listings" || g === "Hook output" ? "open" : ""}><summary>${g}<span>${k(ta)} · ${Math.round(ta / total * 100)}% <em class="${ta - tb < 0 ? "dn" : ta - tb > 0 ? "up" : "dz"}">${ta === tb ? "" : (ta < tb ? "−" : "+") + k(Math.abs(ta - tb))}</em></span></summary><div class="tw"><table><tr class="hd"><td></td><td class="n">now</td><td class="n">before</td><td class="n">change</td><td></td></tr>${body}</table></div></details>`;
  }).join("\n");
  const saved = B.count_tokens_full - total;
  return `<section><h2>${esc(p.title)}</h2><p class="sub0">${esc(p.note)}</p>
<div class="tiles">
<div class="tile"><b>${fmt(total)}</b><span>startup tokens now</span></div>
<div class="tile"><b class="hint">${fmt(B.count_tokens_full)}</b><span>before</span></div>
<div class="tile"><b class="${saved > 0 ? "dn" : "up"}">${saved > 0 ? "−" : "+"}${fmt(Math.abs(saved))}</b><span>${saved > 0 ? "saved" : "added"} (${Math.round(Math.abs(saved) / B.count_tokens_full * 100)}%)</span></div>
<div class="tile"><b class="${Math.abs(billed - total) <= 2 ? "dn" : "up"}">${Math.abs(billed - total) <= 2 ? "✓ exact" : "≠ bill"}</b><span>count vs bill (${fmt(billed)} billed)</span></div>
</div>
${groups}
<details class="grp"><summary>Request framing<span>${A.framing}</span></summary><div class="tw"><table><tr><td>Total minus the sum of the pieces: message and tool-use wrapping.</td></tr></table></div></details>
</section>`;
}

const html = `<!doctype html><meta charset="utf-8"><title>${esc(cfg.heading)}</title><style>
:root{--bg:oklch(19% 0.012 270);--panel:oklch(23% 0.015 270);--rule:oklch(32% 0.015 270);--ink:oklch(94% 0.005 270);--ink-2:oklch(78% 0.01 270);--ink-3:oklch(62% 0.012 270);--sel:oklch(72% 0.13 255);--ok:oklch(74% 0.13 160);--bad:oklch(70% 0.15 25);--font:-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif}
body{background:var(--bg);color:var(--ink);font:13px/1.45 var(--font);padding:20px 16px;margin:0}
.wrap{max-width:900px;margin:0 auto}h1{font-size:17px;margin:0 0 2px}h2{font-size:15px;margin:26px 0 2px}.sub0{color:var(--ink-3);font-size:12px;margin:0 0 14px}
.tiles{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:16px}.tile{background:var(--panel);border:1px solid var(--rule);border-radius:10px;padding:10px 14px;min-width:150px}
.tile b{display:block;font-size:20px;font-variant-numeric:tabular-nums}.tile span{font-size:11.5px;color:var(--ink-3)}
.dn{color:var(--ok)}.up{color:var(--bad)}.dz{color:var(--ink-3)}em{font-style:normal;margin-left:6px}
.grp{background:var(--panel);border:1px solid var(--rule);border-radius:10px;margin-bottom:10px;overflow:hidden}
.grp>summary{display:flex;justify-content:space-between;padding:9px 14px;cursor:pointer;font-weight:600}.grp>summary span{font-variant-numeric:tabular-nums}
.tw{overflow-x:auto}table{width:100%;border-collapse:collapse}td{padding:4px 14px;border-top:1px solid var(--rule);vertical-align:top;color:var(--ink-2)}
tr.hd td{color:var(--ink-3);font-size:11px;border-top:0}
td.n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;color:var(--ink);width:64px}td.n.hint{color:var(--ink-3)}td.bar{width:22%}td.bar i{display:block;height:6px;margin-top:6px;border-radius:3px;background:var(--sel)}
table.sub td{border:0;padding:2px 0 2px 12px;font-size:12px}.hint{color:var(--ink-3)}details summary{cursor:pointer}
.foot{color:var(--ink-3);font-size:11.5px;margin-top:14px}
</style><div class="wrap"><h1>${esc(cfg.heading)}</h1><p class="sub0">${esc(cfg.sub)}</p>
${(await Promise.all(cfg.panels.map(panel))).join("\n")}
<p class="foot">Each piece is measured by removing it from the real first request and recounting with count_tokens (Sonnet 5.5). Skill-listing sources are counted separately per source. "Before" rows that show no "now" value are pieces that no longer load.</p></div>`;
await Bun.write(out, html);
console.log(out);

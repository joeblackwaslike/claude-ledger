const [pagePath, mainLs, subLs, out] = Bun.argv.slice(2);
let html = await Bun.file(pagePath).text();
const fmt = (n: number) => n.toLocaleString("en-US");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
type L = { entries: number; listing_tokens: number; groups: { group: string; entries: number; tokens: number }[] };
function card(L: L, agent: number | null, deferred: number, pct: number) {
  const top = [["Skill listing", L.entries, L.listing_tokens], ...(agent ? [["Agent listing", null, agent]] : []), ["Deferred tool list", null, deferred]] as [string, number | null, number][];
  const total = top.reduce((s, r) => s + r[2], 0), max = top[0][2];
  const row = (n: string, e: number | null, t: number, cls = "") => `<div class="lc-g lc-row ${cls}"><span>${n}</span><span class="lc-r lc-dim">${e ?? "—"}</span><span class="lc-r lc-num">${fmt(t)}</span><span class="lc-bar"><i style="width:${(t / max * 100).toFixed(1)}%"></i></span></div>`;
  const head = (f: string) => `<div class="lc-g lc-head"><span>${f}</span><span class="lc-r">entries</span><span class="lc-r">tokens</span><span>relative size</span></div>`;
  return `<div class="grp lc"><div class="lc-title"><span>Listings</span><span class="lc-num">${(total / 1000).toFixed(1)}K · ${pct}%</span></div>${head("Listing")}${top.map((r) => row(...r)).join("")}<div style="height:6px"></div>${head("Skill listing by source")}${L.groups.map((g) => row(esc(g.group.replace(/^plugin · /, "")) + (g.group.startsWith("plugin · ") ? ` <b class="lc-tag">plugin</b>` : ""), g.entries, g.tokens, "lc-src")).join("")}</div>`;
}
const css = `<style>.lc{padding-bottom:6px}.lc-title{display:flex;justify-content:space-between;padding:9px 14px;font-weight:600;border-bottom:1px solid var(--rule)}
.lc-g{display:grid;grid-template-columns:minmax(0,1fr) 64px 76px 30%;gap:14px;align-items:center;padding:0 14px}.lc-head{color:var(--ink-3);font-size:11px;padding-top:9px;padding-bottom:4px}
.lc-row{padding-top:4px;padding-bottom:4px;border-top:1px solid var(--rule);color:var(--ink-2)}.lc-num{font-variant-numeric:tabular-nums;color:var(--ink)}.lc-r{text-align:right}.lc-dim{color:var(--ink-3)}
.lc-tag{font-weight:400;font-size:10px;color:var(--ink-3);border:1px solid var(--rule);border-radius:4px;padding:0 4px;margin-left:6px}.lc-bar i{display:block;height:6px;border-radius:3px;background:var(--sel);min-width:2px}</style>`;
const blocks = [...html.matchAll(/<details class="grp" open><summary>Listings<span>[^<]*<\/span><\/summary>[\s\S]*?<\/table><\/div><\/details>/g)];
if (blocks.length !== 2) throw new Error(`expected 2 Listings cards, found ${blocks.length}`);
const ml = await Bun.file(mainLs).json(), sl = await Bun.file(subLs).json();
html = html.replace(blocks[0][0], card(ml, 8898, 3092, 48)).replace(blocks[1][0], card(sl, null, 3097, 50));
html = html.replace("</style>", "</style>" + css);
await Bun.write(out, html);

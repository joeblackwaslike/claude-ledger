import { readFileSync, writeFileSync } from "node:fs";

const [srcPath, dataPath, outPath, detailPath] = process.argv.slice(2);
const src = readFileSync(srcPath, "utf8");
const baseCss = src.match(/<style>([\s\S]*?)<\/style>/)![1].replace(/\.opt[^{]*\{[^}]*\}/g, "");
const D = JSON.parse(readFileSync(dataPath, "utf8"));

const BUCKET = 15 * 60_000;
const nb = D.sessions[0].bucketsM.length;
const conc = new Array(nb).fill(0);
const burn = new Array(nb).fill(0);
for (const s of D.sessions) {
  s.bucketsM.forEach((v: number, i: number) => (burn[i] += v));
  for (const a of s.agents) {
    const i0 = Math.floor((a.start - D.from) / BUCKET), i1 = Math.floor((a.end - D.from) / BUCKET);
    for (let i = Math.max(0, i0); i <= Math.min(nb - 1, i1); i++) conc[i]++;
  }
}
const allAgents = D.sessions.flatMap((s: any) => s.agents);
const longest = allAgents.reduce((a: any, b: any) => (b.end - b.start > a.end - a.start ? b : a));
const peakConc = Math.max(...conc);
const peakBurnI = burn.indexOf(Math.max(...burn));
const nested = allAgents.filter((a: any) => a.depth >= 2).length;
const stats = { sessions: D.sessions.length, agents: allAgents.length, nested, peakConc, peakConcAt: D.from + conc.indexOf(peakConc) * BUCKET, longestMin: Math.round((longest.end - longest.start) / 60_000), longestType: (() => { const s = D.sessions.find((x: any) => x.agents.includes(longest)); return JSON.parse(readFileSync(detailPath, "utf8"))[s.id]?.agents[longest.id]?.description || longest.type; })(), peakBurnM: +burn[peakBurnI].toFixed(1), peakBurnAt: D.from + peakBurnI * BUCKET };

const css = `${baseCss}
.dw{max-width:none}
.tl-body{position:relative;min-height:720px}
.tl-left{flex:1;min-width:0}
.tl-drawer{position:absolute;top:0;right:-20px;bottom:-18px;width:440px;max-width:90%;overflow:hidden auto;background:var(--c-bg);border-left:1px solid var(--c-rule);box-shadow:-18px 0 40px oklch(0% 0 0 / .45);padding:4px 16px 14px;transform:translateX(105%);opacity:0;transition:transform .26s cubic-bezier(.2,.8,.2,1),opacity .2s;z-index:6;pointer-events:none}
.tl-drawer.open{transform:translateX(0);opacity:1;pointer-events:auto}
.dr-hd{display:flex;gap:9px;align-items:flex-start;position:sticky;top:0;background:var(--c-bg);padding:4px 0 8px;z-index:2}
.dr-hd .chip{width:10px;height:10px;border-radius:3px;margin-top:4px;flex:none}
.dr-tt{flex:1;min-width:0}.msgw{padding:2px 6px 8px 10px}.msgc{border:1px solid var(--c-rule);border-radius:8px;background:oklch(19% 0.013 270);overflow:hidden}.msgc .mh{display:flex;align-items:center;gap:6px;padding:3px 6px 3px 10px;background:var(--c-bg-2);border-bottom:1px solid var(--c-rule);font-size:10.5px}.msgc .mh .r{margin-left:auto}.msgc .mb{max-height:240px;overflow:auto;padding:8px 10px;font-size:12px;line-height:1.5;color:var(--c-ink)}.msgc .mb.scrolls{-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to bottom,#000 calc(100% - 28px),transparent)}.msgc.full .mb{max-height:none;-webkit-mask-image:none;mask-image:none}.msgc .mb p,.msgc .mb li{margin:0 0 8px;white-space:normal;font-size:inherit;line-height:inherit;max-width:none}.msgc .mb>:last-child{margin-bottom:0}.msgc .mall{display:none;width:100%;border:0;border-top:1px solid var(--c-rule);background:var(--c-bg-2);color:var(--c-ink-2);font-size:11px;padding:4px;cursor:pointer}.msgc .mall:hover{color:var(--c-ink)}.msgc.over .mall{display:block}.jk{color:oklch(80% 0.09 250)}.js{color:oklch(80% 0.1 150)}.jn{color:oklch(82% 0.12 70)}.jb{color:oklch(78% 0.12 320)}
.persist{margin:0 8px 6px;padding:5px 8px;border-radius:6px;background:oklch(83% 0.14 85 / .08);border:1px solid oklch(83% 0.14 85 / .25);font-size:11px;color:var(--c-ink-2);display:flex;flex-wrap:wrap;align-items:center;gap:6px}.persist .lnk{margin-left:auto;background:none;border:1px solid var(--c-rule);border-radius:5px;color:var(--c-ink);font-size:11px;padding:2px 8px;cursor:pointer}.persist .lnk:hover{background:var(--c-bg-2)}
.msgc{position:relative}.msgc .mcp{position:absolute;top:5px;right:6px;z-index:1}.msgc .mb{padding-right:32px}.bk{border-top:1px solid var(--c-rule);padding:6px 8px 2px 0;margin:2px 0 6px}.bk-in{background:oklch(100% 0 0 / .03);border-left:2px solid oklch(70% 0.01 270 / .55)}.bk-out{background:oklch(72% 0.13 255 / .05);border-left:2px solid oklch(72% 0.13 255 / .6)}.bk-h{display:flex;align-items:center;gap:7px;font-size:11.5px}.bk-h .st-t{flex:none}.bk-h b{font-size:12.5px;font-weight:600;color:var(--c-ink)}.bk-h .st-tok{width:auto}.bk-h .r{margin-left:auto}.bkc{border:0;background:none;border-radius:0}.bkc .mb{max-height:150px;padding:4px 10px 2px 50px}.bkc .mall{background:none;border:0;text-align:left;width:auto;padding:2px 0 4px 50px}
.dr-sec.bare{height:0;margin:0;padding:0;position:relative;z-index:1;border:0}.dr-sec.bare>*{position:absolute;right:6px;top:6px}.dr-sec.bare+.md.doc{padding-right:32px}
.dr-kind{display:flex;align-items:center;gap:6px;font-style:normal;font-size:9.5px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:var(--c-ink-3);margin-bottom:2px}.dr-tt b{display:block;font-size:13.5px;font-weight:600;line-height:1.3}
.dr-tt span{display:block;font-size:11px;color:var(--c-ink-3);margin-top:2px}
.dr-x{font:inherit;font-size:18px;line-height:1;width:24px;height:24px;border-radius:6px;border:0;background:var(--c-bg-2);color:var(--c-ink-2);cursor:pointer}
.dr-x:hover{color:var(--c-ink)}
.dr-lin{font-size:11.5px;color:var(--c-ink-3);margin-bottom:10px}
.dr-kind .chip{width:9px;height:9px;border-radius:3px;flex:none}.dr-kind em{font-style:normal;font-weight:500;letter-spacing:0;text-transform:none;font-size:11px;opacity:.85}
.dr-tt .meta{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:7px}
.idc{display:inline-flex;align-items:center;gap:2px;background:var(--c-bg-2);border:1px solid var(--c-rule);border-radius:6px;padding:1px 2px 1px 7px}
.idc code{font:11px ui-monospace,Menlo,monospace;color:var(--c-ink-2);background:none;padding:0}.idc .cpi{padding:2px 4px}
.dr-tt .tm,.dr-tt .nest{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;color:var(--c-ink-2);margin:0}
.dr-tt .du{display:inline-block;margin:0 0 0 6px;padding:0 6px;border-radius:9px;background:oklch(100% 0 0 / .07);font-size:10.5px;color:var(--c-ink-2)}
.bc{display:flex;align-items:center;gap:5px;font-size:11.5px;color:var(--c-ink-2);min-width:0}
.sa{display:grid;grid-template-columns:42px 70px 38px minmax(0,1fr);gap:7px;align-items:center;padding:5px 2px;font-size:11px;text-decoration:none!important;cursor:pointer}.sa:hover{background:var(--c-bg-2)}.sa .st-sum{color:var(--c-ink-2)}.nst{color:var(--c-ink-3);margin-right:5px}.sdot{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:7px;vertical-align:0}
.sa-types{margin:10px 0 0}.sa-bar{display:flex;align-items:center;gap:8px;margin:12px 0 2px;font-size:11px}.sa-bar .r{margin-left:auto;font-size:10.5px}
.sa-bar .seg2{margin-left:0;overflow:visible;display:inline-flex;gap:2px;padding:2px;background:var(--c-bg-2);border:1px solid var(--c-rule);border-radius:7px}.sa-bar .seg2 span+span{border-left:0}.sa-bar .seg2 span{font-size:11px;padding:2px 9px;border-radius:5px;cursor:pointer;color:var(--c-ink-2)}.sa-bar .seg2 span.on{background:oklch(32% 0.02 270);color:var(--c-ink)}
.dr-tt code.br{font:11px ui-monospace,Menlo,monospace;color:var(--c-ink-2);background:var(--c-bg-2);padding:0 5px;border-radius:4px}
.lk{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin:-4px 0 12px;padding:0 2px;font-size:11.5px}.lk a{display:inline-flex;align-items:center;gap:5px}.lk .bi{color:var(--c-ink-3)}.lk .sep{color:var(--c-ink-3)}.lk .lk-dir{flex-basis:100%;min-width:0;color:var(--c-ink-2)}.lk .lk-dir code{font:11px ui-monospace,Menlo,monospace;background:none;padding:0;color:inherit;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.lk .lk-dir:hover{color:var(--c-ink)}
.st-note{background:oklch(72% 0.13 255 / .05);border-left:2px solid oklch(72% 0.13 255 / .35)}.st-cmp{background:oklch(100% 0 0 / .02);border-left:2px dashed oklch(70% 0.01 270 / .5)}.note-open{padding:2px 10px 0}.sub-lnk{font-size:11px}
.dr-raw a{color:var(--c-fill);font:12px/1.35 -apple-system,system-ui,sans-serif}.pst{font:10px ui-monospace,Menlo,monospace;color:var(--c-ink-3);margin-left:6px}
.tpk-wrap{position:relative;display:inline-flex;align-items:center;gap:6px}
.tpk-wrap button{display:inline-flex;align-items:center;gap:6px}
.lv i{width:7px;height:7px;border-radius:50%;background:oklch(60% 0.01 270)}.lv.on{color:var(--c-ink);border-color:oklch(72% 0.13 255 / .55)!important}.lv.on i{background:var(--c-fill);box-shadow:0 0 0 3px oklch(72% 0.13 255 / .25);animation:lvp 2s ease-in-out infinite}@keyframes lvp{50%{box-shadow:0 0 0 5px oklch(72% 0.13 255 / .08)}}
.tp{min-width:230px}.tp.open{border-color:oklch(72% 0.13 255 / .6)!important}.tpk{font-weight:600;background:oklch(100% 0 0 / .08);border-radius:4px;padding:0 5px;font-size:11px}.tpr{color:var(--c-ink-2);flex:1;text-align:left;white-space:nowrap}
.tnav{display:inline-flex;gap:2px}.tnav button{padding:3px 6px}.tnav button:disabled{opacity:.35;cursor:default}
.tpm{position:absolute;left:62px;top:calc(100% + 6px);z-index:20;width:430px;background:oklch(24% 0.018 270);border:1px solid var(--c-rule);border-radius:10px;box-shadow:0 12px 32px oklch(0% 0 0 / .5);padding:8px}
.tpin{width:100%;box-sizing:border-box;font:12.5px -apple-system,system-ui,sans-serif;color:var(--c-ink);background:var(--c-bg);border:1px solid oklch(72% 0.13 255 / .6);border-radius:6px;padding:6px 8px;outline:none}
.tph{display:block;font-size:10.5px;color:var(--c-ink-3);margin:4px 2px 8px}
.tpcols{display:grid;grid-template-columns:1fr 1.25fr;gap:6px}
.tpi{display:flex;gap:8px;align-items:baseline;padding:5px 7px;border-radius:6px;font-size:12px;color:var(--c-ink-2);cursor:pointer}.tpi b{flex:none;min-width:44px;font-weight:600;color:var(--c-ink);font-size:11.5px}.tpi:hover,.tpi.sel{background:oklch(100% 0 0 / .07)}.tpi.sel b{color:var(--c-fill)}
.side .it[data-nav]{cursor:pointer}
.pf-wrap{position:relative;display:inline-flex}.pfb{display:inline-flex;align-items:center;gap:6px}.pfb.open{border-color:oklch(72% 0.13 255 / .6)!important}
.pfm{position:absolute;left:0;top:calc(100% + 6px);z-index:20;width:300px;background:oklch(24% 0.018 270);border:1px solid var(--c-rule);border-radius:10px;box-shadow:0 12px 32px oklch(0% 0 0 / .5);padding:6px}
.pfi{display:flex;align-items:center;gap:8px;padding:5px 7px;border-radius:6px;font-size:12px;color:var(--c-ink-2);cursor:pointer}.pfi:hover{background:oklch(100% 0 0 / .07)}.pfi.all{border-bottom:1px solid var(--c-rule);border-radius:6px 6px 0 0;margin-bottom:3px}
.pfi .pn{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pfi b{flex:1;font-weight:600;color:var(--c-ink)}.pfi em{font-style:normal;color:var(--c-ink-3);font-variant-numeric:tabular-nums}
.pfi .ck{flex:none;width:13px;height:13px;border-radius:3px;border:1px solid oklch(55% 0.01 270)}.pfi .ck.on{background:var(--c-fill);border-color:var(--c-fill);box-shadow:inset 0 0 0 2px oklch(24% 0.018 270)}
.pfi .only{display:none;font-size:10.5px!important;padding:0 6px!important;color:var(--c-fill)!important}.pfi:hover .only{display:inline-block}
.pfh{font-size:10.5px;color:var(--c-ink-3);padding:6px 7px 2px}
.tl-tabs span.soon{opacity:.45;cursor:not-allowed}
.cf-bar{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin:6px 0 0;font-size:11px}.cf-bar.cf-top{margin-top:12px}
.cf-bar .cf-l{min-width:42px}.cf-bar .cf-l+.cf-l,.cf-bar .pf-wrap+.cf-l{margin-left:8px;min-width:0}
.cf-chip{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border:1px solid var(--c-rule);border-radius:999px;color:var(--c-ink-2);cursor:pointer;user-select:none}
.cf-chip em{font-style:normal;color:var(--c-ink-3);font-variant-numeric:tabular-nums}
.cf-chip:hover{background:oklch(100% 0 0 / .05)}.cf-chip.on{background:oklch(32% 0.02 270);border-color:oklch(72% 0.13 255 / .55);color:var(--c-ink)}
.cf-btn{font:inherit;font-size:11px;padding:2px 8px;border:1px solid var(--c-rule);border-radius:7px;background:var(--c-bg-2);color:var(--c-ink-2);cursor:pointer}
.cf-btn.on{color:var(--c-ink);border-color:oklch(72% 0.13 255 / .55)}
.cf-tools .pfm{width:260px;max-height:340px;overflow:auto}
.tdot{flex:none;width:7px;height:7px;border-radius:50%}
.cf-bar .seg2{display:inline-flex;gap:2px;padding:2px;background:var(--c-bg-2);border:1px solid var(--c-rule);border-radius:7px}
.cf-bar .seg2 span{font-size:11px;padding:1px 8px;border-radius:5px;cursor:pointer;color:var(--c-ink-2)}.cf-bar .seg2 span.on{background:oklch(32% 0.02 270);color:var(--c-ink)}
.cf-note{margin:6px 0 0;font-size:10.5px;color:var(--c-ink-3)}
.cf-none{padding:18px 4px;color:var(--c-ink-3);font-size:12px}
.pf-wrap[hidden],.plot-sw[hidden],.tl-cf[hidden],.tl-fbar[hidden]{display:none!important}
.tl-fbar{display:flex;align-items:center;gap:4px;margin:0 0 8px;font-size:12px}.tl-fbar .fb-hint{margin-left:auto;color:var(--c-ink-3);font-size:11px;white-space:nowrap}
.tl-cf{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin:-2px 0 10px;font-size:11px}.tl-cf .cf-l{margin-left:6px}.tl-cf .cf-l:first-child{margin-left:0}.tl-cf .cf-clr{margin-left:6px;font-size:11px}
.tl-cf .seg2{display:inline-flex;gap:2px;padding:2px;background:var(--c-bg-2);border:1px solid var(--c-rule);border-radius:7px}.tl-cf .seg2 span{font-size:11px;padding:1px 8px;border-radius:5px;cursor:pointer;color:var(--c-ink-2)}.tl-cf .seg2 span.on{background:oklch(32% 0.02 270);color:var(--c-ink)}
.cf-tools2 .pfm{width:260px;max-height:360px;overflow:auto}
.tl-svg rect.it{cursor:pointer}.tl-svg rect.it:hover{stroke:var(--c-ink);stroke-width:1}.tl-svg rect.it-bad{stroke:oklch(65% 0.17 25);stroke-width:1}
.card .bc-l{margin:3px 0;color:var(--c-ink)}
.hint.hint-top{display:block;margin:0 0 8px;text-align:left;margin-left:0}
.cf-bar .seg2,.tl-cf .seg2{margin-left:0}
.cf-sel{font:inherit;font-size:11px;padding:2px 6px;border:1px solid var(--c-rule);border-radius:7px;background:var(--c-bg-2);color:var(--c-ink-2);cursor:pointer}
.cf-stat{margin-left:auto;font-size:10.5px;color:var(--c-ink-3)}
.bc.stack{flex-direction:column;align-items:stretch;gap:1px}.bc.stack .chev{display:none}
.bc.stack>a,.bc.stack>.cur{max-width:none!important;padding-left:calc(var(--lvl,0) * 14px + 5px)!important}
.bc.stack>a>span,.bc.stack>.cur>span{white-space:normal!important;overflow:visible!important}
.bc.stack>a:not(:first-child)::before,.bc.stack>.cur::before{content:"↳";color:var(--c-ink-3);margin-right:2px}
.tl-fbar.stack .fb-hint{margin:4px 0 0 5px}
.st.flash>summary{background:oklch(72% 0.13 255 / .16)!important;box-shadow:inset 2px 0 0 var(--c-fill)}
.tl-leg [data-lk]{cursor:pointer}
.tq-reset{font:inherit;font-size:11.5px;background:none!important;border:0!important;color:var(--c-fill)!important;cursor:pointer;padding:2px 4px!important}.tq-reset[hidden]{display:none!important}.tq-reset:hover{text-decoration:underline}
.tl-leg .lg-chips,.tl-leg .lg-ctl{display:contents}
.tl-leg .lg{position:relative}
.tl-leg .lg i{background:var(--c)}.tl-leg .lg.off{opacity:.5}.tl-leg .lg.off i{background:transparent;box-shadow:inset 0 0 0 1.5px var(--c)}
.tl-leg .lg.part i{background:linear-gradient(90deg,var(--c) 50%,transparent 50%);box-shadow:inset 0 0 0 1.5px var(--c)}
.tl-leg .lg.off>:not(i):not(.lg-only):not(.lg-car):not(.lg-menu){text-decoration:line-through;text-decoration-color:oklch(60% 0.01 270 / .6)}
.tl-leg .lg-car{display:inline-flex;margin-left:-2px;color:var(--c-ink-3);border-radius:3px;padding:0 1px}.tl-leg .lg-car:hover{color:var(--c-ink);background:oklch(100% 0 0 / .08)}
.tl-leg .lg-only{display:none;position:absolute;right:2px;top:50%;transform:translateY(-50%);font:inherit;font-size:10px;padding:0 6px;border-radius:4px;border:1px solid var(--c-rule);background:oklch(26% 0.018 270);color:var(--c-fill);cursor:pointer}
.tl-leg .lg:hover>.lg-only{display:inline-block}
.tl-leg .lg-menu{left:0;top:calc(100% + 6px);width:250px;cursor:default;opacity:1}
.tl-leg .lg-menu .pfi{display:flex}.tl-leg .lg-menu .ck{width:13px;height:13px;border-radius:3px;border:1px solid oklch(55% 0.01 270);flex:none}
.tl-leg .lg-menu .ck.on{background:var(--c-fill);border-color:var(--c-fill);box-shadow:inset 0 0 0 2px oklch(24% 0.018 270)}
.tl-leg .lg-menu .pn{flex:1;font-weight:400;color:var(--c-ink-2)}
.tl-leg .lg-x{display:inline-flex;align-items:center;gap:6px;margin-left:8px;cursor:default;color:var(--c-ink-3)}.tl-leg .lg-x:hover{background:none}
.tl-leg .lg-all{align-self:center;font-size:11px}
.tl-leg .lg-note{cursor:default;color:var(--c-ink-3)}.tl-leg .lg-note:hover{background:none}
.bc.below{margin:2px 0 12px}.bc.top{margin:0 0 8px}.tl-drawer .bc,.tl-fbar{background:var(--c-bg-2);border:1px solid var(--c-rule);border-radius:8px;padding:4px 8px}.bc .cur{flex:0 0 auto;max-width:48%;display:inline-flex;align-items:center;gap:5px;min-width:0;color:var(--c-ink);padding:2px 3px}.bc .cur span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tl-drawer .bc a,.tl-fbar a{flex:0 2 auto}
.dr-tt .idc{display:inline-flex;margin:0;line-height:1}.dr-tt .idc code{line-height:18px}.dr-tt .idc .cpi{display:inline-flex;align-items:center}.dr-tt .meta>span{margin-top:0}
.tl-drawer .bc a,.tl-fbar a{flex:0 1 auto;display:inline-flex;align-items:center;gap:5px;min-width:0;color:var(--c-ink-2);cursor:pointer;text-decoration:none;border-radius:5px;padding:2px 5px;margin:0 -2px}
.bc a span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-drawer .bc a:hover,.tl-fbar a:hover{text-decoration:none;color:var(--c-ink);background:oklch(100% 0 0 / .06)}
.bc .bi{flex:none;color:var(--c-ink-3)}.bc .chev{flex:none;color:var(--c-ink-3)}
.dr-lin a,.tl-drawer a{color:var(--c-fill);cursor:pointer;text-decoration:none}
.dr-lin a:hover{text-decoration:underline}
.tl-drawer .warn{color:oklch(83% 0.14 85)}
.tl-drawer .mute{color:var(--c-ink-3)} .tl-drawer .sm{font-size:11px;margin-top:4px}
.tk-hero{display:flex;align-items:center;gap:14px;padding:8px 10px;margin-bottom:6px;border-radius:8px;background:linear-gradient(90deg,oklch(72% 0.13 255 / .14),oklch(72% 0.13 255 / .03))}
.tk-hero span{display:block;font-size:10px;color:oklch(80% 0.1 255)}.tk-hero b{font-size:24px;font-weight:650;letter-spacing:-.02em}
.tk-hero .tk-side{flex:1;min-width:0}.tk-hero em{display:block;font-style:normal;font-size:10.5px;color:var(--c-ink-2);margin-top:5px}
.tk-hero abbr{text-decoration:underline dotted oklch(56% 0.012 270);text-underline-offset:2px;cursor:help}
.tk-hero .sh{height:3px;border-radius:2px;background:oklch(30% 0.016 270);overflow:hidden}.tk-hero .sh i{display:block;height:100%;background:var(--c-fill);border-radius:2px}
.dr-kpi.k4{grid-template-columns:repeat(4,1fr)}
.dr-kpi{display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin-bottom:8px}
.dr-kpi div{background:var(--c-bg-2);border-radius:7px;padding:6px 8px}
.dr-kpi span{display:block;font-size:10px;color:var(--c-ink-3)}.dr-kpi b{display:block;font-size:18px;font-weight:600;line-height:1.25;margin-top:1px}
.dr-tools{display:flex;flex-wrap:wrap;gap:3px 10px;font-size:11px;color:var(--c-ink-2);margin-bottom:10px}
.dr-tools i{display:inline-block;width:7px;height:7px;border-radius:2px;margin-right:4px}
.dr-tools em{font-style:normal;color:var(--c-ink-3)}
.dr-tabs{display:flex;gap:4px;margin:14px 0 12px;padding:3px;background:var(--c-bg-2);border:1px solid var(--c-rule);border-radius:8px;position:sticky;top:var(--hd,61px);z-index:3;box-shadow:0 0 0 6px var(--c-bg)}
.dr-tabs span{flex:1;text-align:center;padding:5px 0;font-size:12.5px;font-weight:500;color:var(--c-ink-2);cursor:pointer;border-radius:6px}.dr-tabs span:hover{color:var(--c-ink)}.dr-tabs em{font-style:normal;font-size:11px;color:var(--c-ink-3);margin-left:4px}
.dr-tabs span.on{background:oklch(32% 0.02 270);color:var(--c-ink);box-shadow:0 1px 2px oklch(0% 0 0 / .4)}
.dr-sec{display:flex;align-items:baseline;gap:8px;font-size:11px;font-weight:600;color:var(--c-ink-2);margin:10px 0 5px}
.dr-sec em{font-style:normal;font-weight:400;color:var(--c-ink-3)}
.dr-sec .cp{margin-left:auto}
.cp{font:inherit;font-size:10.5px;padding:2px 8px;border-radius:5px;border:1px solid var(--c-rule);background:var(--c-bg-2);color:var(--c-ink-2);cursor:pointer}
.cp:hover{color:var(--c-ink)}
.dr-spark{display:block;width:100%;height:36px}
.wf{border-top:1px solid var(--c-rule)}
.st{border-bottom:1px solid var(--c-rule)}
.st summary{display:grid;grid-template-columns:42px 70px 38px minmax(0,1fr);gap:7px;align-items:center;padding:4px 2px;cursor:pointer;list-style:none;font-size:11px}
.st summary::-webkit-details-marker{display:none}
.st summary:hover{background:var(--c-bg-2)}
.st-t{color:var(--c-ink-3);font-family:ui-monospace,Menlo,monospace;font-size:10.5px;text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.st-bar{position:relative;height:6px;background:var(--c-track);border-radius:3px;overflow:hidden}
.st-bar i{position:absolute;top:0;bottom:0;border-radius:3px;min-width:2px}
.st-tok{color:var(--c-ink-3);text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.st-tok.tk-mid{color:var(--c-ink-2)}.st-tok.tk-big{color:oklch(84% 0.1 255);font-weight:600}
.st-sum{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--c-ink-2)}
.st-sum b{font-weight:600}
.st-body{padding:4px 6px 8px 10px;font-size:11.5px;color:var(--c-ink-2)}
.st-body p{margin:0 0 6px;white-space:pre-wrap}
.st-tool{margin:3px 0}.st-tool>code{display:block;margin-top:2px;white-space:pre-wrap;word-break:break-all;font:10.5px ui-monospace,Menlo,monospace;background:var(--c-bg-2);padding:4px 6px;border-radius:5px;user-select:text}
.st-u{font-size:10.5px;color:var(--c-ink-3);margin-top:4px}
.dr-pre{white-space:pre-wrap;word-break:break-word;font:11px/1.5 ui-monospace,Menlo,monospace;background:var(--c-bg-2);padding:8px 10px;border-radius:7px;margin:0;user-select:text;color:var(--c-ink-2)}
.dr-raw{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:5px 8px;align-items:center;font-size:11px}
.dr-raw span{color:var(--c-ink-3)}.dr-raw code{font:10.5px ui-monospace,Menlo,monospace;color:var(--c-ink-2);word-break:break-all;user-select:text}
.kid{display:grid;grid-template-columns:8px minmax(0,1fr) auto;gap:7px;align-items:center;font-size:11.5px;padding:4px 4px;border-radius:5px;color:var(--c-ink-2)!important}
.kid:hover{background:var(--c-bg-2)}.kid i{width:8px;height:8px;border-radius:2px}.kid em{font-style:normal;color:var(--c-ink-3)}
.tag{display:inline-block;font-size:9.5px;font-weight:700;letter-spacing:.03em;text-transform:uppercase;padding:1px 5px;border-radius:4px;margin-right:6px;vertical-align:1px}
.tg-msg{background:oklch(72% 0.13 255 / .18);color:oklch(80% 0.1 255)}
.tg-fin{background:oklch(78% 0.14 160 / .18);color:oklch(82% 0.13 160)}
.tg-in{background:oklch(100% 0 0 / .08);color:var(--c-ink-2)}
.tg-skill{background:oklch(70% 0.12 340 / .16);color:oklch(80% 0.1 340)}
.wf-key{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:10.5px;color:var(--c-ink-3);margin:2px 0 8px}
.wf-key .k-tool{display:inline-block;width:14px;height:5px;border-radius:2px;background:#c3773e;margin-right:5px;vertical-align:1px}
.round{font-size:10.5px;font-weight:600;color:var(--c-ink-3);padding:10px 0 4px;letter-spacing:.02em;position:sticky;top:var(--stick,72px);z-index:1;background:var(--c-bg);box-shadow:0 1px 0 var(--c-rule)}
.round.first{padding-top:2px}
.st-msg{background:oklch(72% 0.13 255 / .05);border-left:2px solid oklch(72% 0.13 255 / .6)}
.st-msg.fin{background:oklch(78% 0.14 160 / .05);border-left-color:oklch(78% 0.14 160 / .7)}
.st-in{background:oklch(100% 0 0 / .03);border-left:2px solid oklch(70% 0.01 270 / .55)}
.st-skill{display:grid;grid-template-columns:40px 70px 46px minmax(0,1fr);gap:7px;align-items:center;padding:3px 2px;font-size:11px;color:var(--c-ink-3)}
.st-skill b{color:var(--c-ink-2);font-weight:500}
.md{font-size:12px;line-height:1.5;color:var(--c-ink-2)}
.md>*:first-child{margin-top:0}.md>*:last-child{margin-bottom:0}
.md p{margin:0 0 7px}.md ul,.md ol{margin:0 0 7px;padding-left:18px}.md li{margin:2px 0}
.md h1,.md h2,.md h3,.md h4{font-size:12.5px;font-weight:650;color:var(--c-ink);margin:10px 0 4px}
.md strong{color:var(--c-ink);font-weight:600}
.md code{font:10.5px ui-monospace,Menlo,monospace;background:var(--c-bg-2);padding:1px 4px;border-radius:4px;color:oklch(85% 0.05 255)}
.md pre,.st-tool pre.code{margin:4px 0 8px;padding:8px 10px;border-radius:7px;background:oklch(17% 0.012 270)!important;border:1px solid var(--c-rule);overflow-x:auto;white-space:pre}
.md pre code,.st-tool pre.code code{background:none;padding:0;font:10.5px/1.55 ui-monospace,Menlo,monospace;color:var(--c-ink-2)}
.hljs{background:none!important}
.md table{border-collapse:collapse;font-size:11px;margin:4px 0 8px;display:block;overflow-x:auto}
.md th,.md td{border:1px solid var(--c-rule);padding:3px 6px;text-align:left}
.md blockquote{margin:0 0 7px;padding-left:9px;border-left:2px solid var(--c-rule);color:var(--c-ink-3)}
.md a{color:var(--c-fill)}
.md.doc{background:var(--c-bg-2);border-radius:8px;padding:10px 12px;user-select:text}
.md.think{border-left:2px solid var(--c-rule);padding-left:8px;margin-bottom:6px}
.st-body.md{padding-left:10px}
.tb-h{font-size:11px;margin-bottom:1px}
.st-tool code.path,.st-tool code.arg{display:block;font:10.5px ui-monospace,Menlo,monospace;color:var(--c-ink-2);background:var(--c-bg-2);padding:4px 7px;border-radius:5px;word-break:break-all;white-space:pre-wrap;user-select:text}
.st-tool code.path{color:oklch(82% 0.08 200)}
.st-why{grid-column:4;font-size:10.5px;color:oklch(78% 0.12 25);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:-3px}
.st-blocked .st-why{color:oklch(80% 0.11 55)}
.st-lc{grid-column:4;font-size:10px;color:var(--c-ink-3);margin-top:-3px}
.st-failed{background:oklch(70% 0.17 25 / .07);border-left:2px solid oklch(70% 0.17 25 / .8)}
.st-blocked{background:oklch(75% 0.13 55 / .06);border-left:2px solid oklch(75% 0.13 55 / .75)}
.tg-failed{background:oklch(70% 0.17 25 / .2);color:oklch(80% 0.12 25)}
.tg-blocked{background:oklch(75% 0.13 55 / .18);color:oklch(83% 0.11 55)}
.fb{border-radius:7px;padding:7px 10px;margin:2px 0 8px;font-size:11.5px}
.fb-failed{background:oklch(70% 0.17 25 / .1);border:1px solid oklch(70% 0.17 25 / .45)}
.fb-blocked{background:oklch(75% 0.13 55 / .09);border:1px solid oklch(75% 0.13 55 / .4)}
.fb-t{font-weight:650;color:var(--c-ink)}.fb-t span{font-weight:400;color:var(--c-ink-3)}
.fb-r{color:var(--c-ink-2);margin-top:2px}
.fb-next{margin-top:5px;padding-top:5px;border-top:1px solid var(--c-rule);color:var(--c-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-drawer .good{color:oklch(80% 0.13 160)}.tl-drawer .bad{color:oklch(78% 0.13 25)}
.ff{display:flex;gap:4px;margin:0 0 6px}
.ff button{font:inherit;font-size:11px;padding:3px 9px;border-radius:6px;border:1px solid var(--c-rule);background:var(--c-bg-2);color:var(--c-ink-3);cursor:pointer}
.ff button.on{color:var(--c-ink);background:var(--c-sel)}
.wf.fails-only>*:not(.st-bad){display:none}

.dr-kpi em{display:block;font-style:normal;font-size:9.5px;color:var(--c-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ob{border:1px solid var(--c-rule);border-radius:7px;margin:6px 0 8px;overflow:hidden;background:oklch(17% 0.012 270)}

.ob-h{display:flex;align-items:center;gap:8px;padding:4px 8px;font-size:10.5px;background:var(--c-bg-2);border-bottom:1px solid var(--c-rule);color:var(--c-ink-2);position:sticky;top:0}
.ob-h .r{margin-left:auto}
.ob-off .ob-h{border-bottom:0}
.ob.folded .ob-b{display:none}.ob.folded .ob-h{border-bottom:0}
.chev{font:inherit;border:0;background:none;color:var(--c-ink-3);cursor:pointer;padding:0 2px}
.ob-b{max-height:360px;overflow:auto}
.ob-b.scrolls{-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to bottom,#000 calc(100% - 28px),transparent)}
.ol{display:grid;grid-template-columns:36px minmax(0,1fr);font:10.5px/1.6 ui-monospace,Menlo,monospace}
.ol:hover{background:oklch(100% 0 0 / .03)}
.ln{color:oklch(45% 0.012 270);text-align:right;padding-right:8px;user-select:none;border-right:1px solid var(--c-rule)}
.lt{white-space:pre-wrap;word-break:break-all;padding-left:8px;color:var(--c-ink-2)}
.exp{display:flex;align-items:center;background:oklch(72% 0.13 255 / .1);border-block:1px solid oklch(72% 0.13 255 / .25)}
.exp button{font:inherit;font-size:11px;border:0;background:none;color:oklch(80% 0.1 255);cursor:pointer;padding:4px 10px}
.exp button:hover{background:oklch(72% 0.13 255 / .15)}
.exp .all{flex:1;text-align:left;font-size:10.5px}
.big{padding:10px 12px;font-size:11.5px;color:var(--c-ink-2)}
.big .lnk{display:block;margin-top:5px;font:inherit;font-size:11.5px;border:0;background:none;color:var(--c-fill);cursor:pointer;padding:0}
.hookmd{padding:8px 10px;font-size:11.5px}
.st-why{grid-column:4;font-size:10.5px;color:oklch(78% 0.12 25);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:-3px}
.st-blocked .st-why{color:oklch(80% 0.11 55)}
.st-lc{grid-column:4;font-size:10px;color:var(--c-ink-3);margin-top:-3px}
.st-failed{background:oklch(70% 0.17 25 / .07);border-left:2px solid oklch(70% 0.17 25 / .8)}
.st-blocked{background:oklch(75% 0.13 55 / .06);border-left:2px solid oklch(75% 0.13 55 / .75)}
.tg-failed{background:oklch(70% 0.17 25 / .2);color:oklch(80% 0.12 25)}
.tg-blocked{background:oklch(75% 0.13 55 / .18);color:oklch(83% 0.11 55)}
.fb{border-radius:7px;padding:7px 10px;margin:2px 0 8px;font-size:11.5px}
.fb-failed{background:oklch(70% 0.17 25 / .1);border:1px solid oklch(70% 0.17 25 / .45)}
.fb-blocked{background:oklch(75% 0.13 55 / .09);border:1px solid oklch(75% 0.13 55 / .4)}
.fb-t{font-weight:650;color:var(--c-ink)}.fb-t span{font-weight:400;color:var(--c-ink-3)}
.fb-r{color:var(--c-ink-2);margin-top:2px}
.fb-next{margin-top:5px;padding-top:5px;border-top:1px solid var(--c-rule);color:var(--c-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-drawer .good{color:oklch(80% 0.13 160)}.tl-drawer .bad{color:oklch(78% 0.13 25)}
.ff{display:flex;gap:4px;margin:0 0 6px}
.ff button{font:inherit;font-size:11px;padding:3px 9px;border-radius:6px;border:1px solid var(--c-rule);background:var(--c-bg-2);color:var(--c-ink-3);cursor:pointer}
.ff button.on{color:var(--c-ink);background:var(--c-sel)}
.wf.fails-only>*:not(.st-bad){display:none}
.dr-kpi .k-bad{background:oklch(75% 0.13 55 / .1)}
.dr-kpi em{display:block;font-style:normal;font-size:9.5px;color:var(--c-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ob{border:1px solid var(--c-rule);border-radius:7px;margin:6px 0 8px;overflow:hidden;background:oklch(17% 0.012 270)}
.ob-failed{border-color:oklch(70% 0.17 25 / .45)}.ob-blocked{border-color:oklch(75% 0.13 55 / .4)}
.ob-h{display:flex;align-items:center;gap:8px;padding:4px 8px;font-size:10.5px;background:var(--c-bg-2);border-bottom:1px solid var(--c-rule);color:var(--c-ink-2);position:sticky;top:0}
.ob-h .r{margin-left:auto}
.ob-off .ob-h{border-bottom:0}
.ob.folded .ob-b{display:none}.ob.folded .ob-h{border-bottom:0}
.chev{font:inherit;border:0;background:none;color:var(--c-ink-3);cursor:pointer;padding:0 2px}
.ob-b{max-height:360px;overflow:auto}
.ob-b.scrolls{-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to bottom,#000 calc(100% - 28px),transparent)}
.ol{display:grid;grid-template-columns:36px minmax(0,1fr);font:10.5px/1.6 ui-monospace,Menlo,monospace}
.ol:hover{background:oklch(100% 0 0 / .03)}
.ln{color:oklch(45% 0.012 270);text-align:right;padding-right:8px;user-select:none;border-right:1px solid var(--c-rule)}
.lt{white-space:pre-wrap;word-break:break-all;padding-left:8px;color:var(--c-ink-2)}
.exp{display:flex;align-items:center;background:oklch(72% 0.13 255 / .1);border-block:1px solid oklch(72% 0.13 255 / .25)}
.exp button{font:inherit;font-size:11px;border:0;background:none;color:oklch(80% 0.1 255);cursor:pointer;padding:4px 10px}
.exp button:hover{background:oklch(72% 0.13 255 / .15)}
.exp .all{flex:1;text-align:left;font-size:10.5px}
.big{padding:10px 12px;font-size:11.5px;color:var(--c-ink-2)}
.big .lnk{display:block;margin-top:5px;font:inherit;font-size:11.5px;border:0;background:none;color:var(--c-fill);cursor:pointer;padding:0}
.st-why{grid-column:4;font-size:10.5px;color:oklch(78% 0.12 25);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:-3px}
.st-blocked .st-why{color:oklch(80% 0.11 55)}
.st-lc{grid-column:4;font-size:10px;color:var(--c-ink-3);margin-top:-3px}
.st-failed{background:oklch(70% 0.17 25 / .07);border-left:2px solid oklch(70% 0.17 25 / .8)}
.st-blocked{background:oklch(75% 0.13 55 / .06);border-left:2px solid oklch(75% 0.13 55 / .75)}
.tg-failed{background:oklch(70% 0.17 25 / .2);color:oklch(80% 0.12 25)}
.tg-blocked{background:oklch(75% 0.13 55 / .18);color:oklch(83% 0.11 55)}
.fb{border-radius:7px;padding:7px 10px;margin:2px 0 8px;font-size:11.5px}
.fb-failed{background:oklch(70% 0.17 25 / .1);border:1px solid oklch(70% 0.17 25 / .45)}
.fb-blocked{background:oklch(75% 0.13 55 / .09);border:1px solid oklch(75% 0.13 55 / .4)}
.fb-t{font-weight:650;color:var(--c-ink)}.fb-t span{font-weight:400;color:var(--c-ink-3)}
.fb-r{color:var(--c-ink-2);margin-top:2px}
.fb-next{margin-top:5px;padding-top:5px;border-top:1px solid var(--c-rule);color:var(--c-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-drawer .good{color:oklch(80% 0.13 160)}.tl-drawer .bad{color:oklch(78% 0.13 25)}
.ff{display:flex;gap:4px;margin:0 0 6px}
.ff button{font:inherit;font-size:11px;padding:3px 9px;border-radius:6px;border:1px solid var(--c-rule);background:var(--c-bg-2);color:var(--c-ink-3);cursor:pointer}
.ff button.on{color:var(--c-ink);background:var(--c-sel)}
.wf.fails-only>*:not(.st-bad){display:none}
.dr-kpi .k-bad{background:oklch(75% 0.13 55 / .1)}
.dr-kpi em{display:block;font-style:normal;font-size:9.5px;color:var(--c-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ob{border:1px solid var(--c-rule);border-radius:7px;margin:6px 0 8px;overflow:hidden;background:oklch(17% 0.012 270)}
.ob-failed{border-color:oklch(70% 0.17 25 / .45)}.ob-blocked{border-color:oklch(75% 0.13 55 / .4)}
.ob-h{display:flex;align-items:center;gap:8px;padding:4px 8px;font-size:10.5px;background:var(--c-bg-2);border-bottom:1px solid var(--c-rule);color:var(--c-ink-2);position:sticky;top:0}
.ob-h .r{margin-left:auto}
.ob-off .ob-h{border-bottom:0}
.ob.folded .ob-b{display:none}.ob.folded .ob-h{border-bottom:0}
.chev{font:inherit;border:0;background:none;color:var(--c-ink-3);cursor:pointer;padding:0 2px}
.ob-b{max-height:420px;overflow:auto}
.ol{display:grid;grid-template-columns:36px minmax(0,1fr);font:10.5px/1.6 ui-monospace,Menlo,monospace}
.ol:hover{background:oklch(100% 0 0 / .03)}
.ln{color:oklch(45% 0.012 270);text-align:right;padding-right:8px;user-select:none;border-right:1px solid var(--c-rule)}
.lt{white-space:pre-wrap;word-break:break-all;padding-left:8px;color:var(--c-ink-2)}
.exp{display:flex;align-items:center;background:oklch(72% 0.13 255 / .1);border-block:1px solid oklch(72% 0.13 255 / .25)}
.exp button{font:inherit;font-size:11px;border:0;background:none;color:oklch(80% 0.1 255);cursor:pointer;padding:4px 10px}
.exp button:hover{background:oklch(72% 0.13 255 / .15)}
.exp .all{flex:1;text-align:left;font-size:10.5px}
.big{padding:10px 12px;font-size:11.5px;color:var(--c-ink-2)}
.big .lnk{display:block;margin-top:5px;font:inherit;font-size:11.5px;border:0;background:none;color:var(--c-fill);cursor:pointer;padding:0}
.xi{color:oklch(70% 0.17 25);font-size:10px;font-weight:700;margin-left:4px;cursor:help}
.par{display:inline-block;font-size:10px;font-weight:600;color:var(--c-ink-2);background:var(--c-bg-2);border:1px solid var(--c-rule);border-radius:4px;padding:0 5px;margin-right:6px}
.sub{border-left:1px solid var(--c-rule);margin:0 0 2px 2px}
.sub>summary{display:flex;align-items:baseline;gap:6px;padding:3px 6px;font-size:11px;cursor:pointer;list-style:none;white-space:nowrap;overflow:hidden}
.sub>summary::-webkit-details-marker{display:none}
.sub>summary::before{content:"▸";color:var(--c-ink-3);font-size:9px}
.sub[open]>summary::before{content:"▾"}
.sub>summary:hover{background:var(--c-bg-2)}
.sub-s{overflow:hidden;text-overflow:ellipsis;color:var(--c-ink-2);min-width:0}
.sub-lc{margin-left:auto;color:var(--c-ink-3);font-size:10px;flex:none}
.sub>.st-tool{padding:2px 0 6px 14px}
.st-why{grid-column:4;font-size:10.5px;color:oklch(78% 0.12 25);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:-3px}
.st-blocked .st-why{color:oklch(80% 0.11 55)}
.st-lc{grid-column:4;font-size:10px;color:var(--c-ink-3);margin-top:-3px}
.st-failed{background:oklch(70% 0.17 25 / .07);border-left:2px solid oklch(70% 0.17 25 / .8)}
.st-blocked{background:oklch(75% 0.13 55 / .06);border-left:2px solid oklch(75% 0.13 55 / .75)}
.tg-failed{background:oklch(70% 0.17 25 / .2);color:oklch(80% 0.12 25)}
.tg-blocked{background:oklch(75% 0.13 55 / .18);color:oklch(83% 0.11 55)}
.fb{border-radius:7px;padding:7px 10px;margin:2px 0 8px;font-size:11.5px}
.fb-failed{background:oklch(70% 0.17 25 / .1);border:1px solid oklch(70% 0.17 25 / .45)}
.fb-blocked{background:oklch(75% 0.13 55 / .09);border:1px solid oklch(75% 0.13 55 / .4)}
.fb-t{font-weight:650;color:var(--c-ink)}.fb-t span{font-weight:400;color:var(--c-ink-3)}
.fb-r{color:var(--c-ink-2);margin-top:2px}
.fb-next{margin-top:5px;padding-top:5px;border-top:1px solid var(--c-rule);color:var(--c-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-drawer .good{color:oklch(80% 0.13 160)}.tl-drawer .bad{color:oklch(78% 0.13 25)}
.ff{display:flex;gap:4px;margin:0 0 6px}
.ff button{font:inherit;font-size:11px;padding:3px 9px;border-radius:6px;border:1px solid var(--c-rule);background:var(--c-bg-2);color:var(--c-ink-3);cursor:pointer}
.ff button.on{color:var(--c-ink);background:var(--c-sel)}
.wf.fails-only>*:not(.st-bad){display:none}
.dr-kpi .k-bad{background:oklch(75% 0.13 55 / .1)}
.dr-kpi em{display:block;font-style:normal;font-size:9.5px;color:var(--c-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ob{border:1px solid var(--c-rule);border-radius:7px;margin:6px 0 8px;overflow:hidden;background:oklch(17% 0.012 270)}
.ob-failed{border-color:oklch(70% 0.17 25 / .45)}.ob-blocked{border-color:oklch(75% 0.13 55 / .4)}
.ob-h{display:flex;align-items:center;gap:8px;padding:4px 8px;font-size:10.5px;background:var(--c-bg-2);border-bottom:1px solid var(--c-rule);color:var(--c-ink-2);position:sticky;top:0}
.ob-h .r{margin-left:auto}
.ob-off .ob-h{border-bottom:0}
.ob.folded .ob-b{display:none}.ob.folded .ob-h{border-bottom:0}
.chev{font:inherit;border:0;background:none;color:var(--c-ink-3);cursor:pointer;padding:0 2px}
.ob-b{max-height:420px;overflow:auto}
.ol{display:grid;grid-template-columns:36px minmax(0,1fr);font:10.5px/1.6 ui-monospace,Menlo,monospace}
.ol:hover{background:oklch(100% 0 0 / .03)}
.ln{color:oklch(45% 0.012 270);text-align:right;padding-right:8px;user-select:none;border-right:1px solid var(--c-rule)}
.lt{white-space:pre-wrap;word-break:break-all;padding-left:8px;color:var(--c-ink-2)}
.exp{display:flex;align-items:center;background:oklch(72% 0.13 255 / .1);border-block:1px solid oklch(72% 0.13 255 / .25)}
.exp button{font:inherit;font-size:11px;border:0;background:none;color:oklch(80% 0.1 255);cursor:pointer;padding:4px 10px}
.exp button:hover{background:oklch(72% 0.13 255 / .15)}
.exp .all{flex:1;text-align:left;font-size:10.5px}
.big{padding:10px 12px;font-size:11.5px;color:var(--c-ink-2)}
.big .lnk{display:block;margin-top:5px;font:inherit;font-size:11.5px;border:0;background:none;color:var(--c-fill);cursor:pointer;padding:0}
.st-why{grid-column:4;font-size:10.5px;color:oklch(78% 0.12 25);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:-3px}
.st-blocked .st-why{color:oklch(80% 0.11 55)}
.st-lc{grid-column:4;font-size:10px;color:var(--c-ink-3);margin-top:-3px}
.st-failed{background:oklch(70% 0.17 25 / .07);border-left:2px solid oklch(70% 0.17 25 / .8)}
.st-blocked{background:oklch(75% 0.13 55 / .06);border-left:2px solid oklch(75% 0.13 55 / .75)}
.tg-failed{background:oklch(70% 0.17 25 / .2);color:oklch(80% 0.12 25)}
.tg-blocked{background:oklch(75% 0.13 55 / .18);color:oklch(83% 0.11 55)}
.fb{border-radius:7px;padding:7px 10px;margin:2px 0 8px;font-size:11.5px}
.fb-failed{background:oklch(70% 0.17 25 / .1);border:1px solid oklch(70% 0.17 25 / .45)}
.fb-blocked{background:oklch(75% 0.13 55 / .09);border:1px solid oklch(75% 0.13 55 / .4)}
.fb-t{font-weight:650;color:var(--c-ink)}.fb-t span{font-weight:400;color:var(--c-ink-3)}
.fb-r{color:var(--c-ink-2);margin-top:2px}
.fb-next{margin-top:5px;padding-top:5px;border-top:1px solid var(--c-rule);color:var(--c-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-drawer .good{color:oklch(80% 0.13 160)}.tl-drawer .bad{color:oklch(78% 0.13 25)}
.ff{display:flex;gap:4px;margin:0 0 6px}
.ff button{font:inherit;font-size:11px;padding:3px 9px;border-radius:6px;border:1px solid var(--c-rule);background:var(--c-bg-2);color:var(--c-ink-3);cursor:pointer}
.ff button.on{color:var(--c-ink);background:var(--c-sel)}
.wf.fails-only>*:not(.st-bad){display:none}
.dr-kpi .k-bad{background:oklch(75% 0.13 55 / .1)}
.dr-kpi em{display:block;font-style:normal;font-size:9.5px;color:var(--c-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ob{border:1px solid var(--c-rule);border-radius:7px;margin:6px 0 8px;overflow:hidden;background:oklch(17% 0.012 270)}
.ob-failed{border-color:oklch(70% 0.17 25 / .45)}.ob-blocked{border-color:oklch(75% 0.13 55 / .4)}
.ob-h{display:flex;align-items:center;gap:8px;padding:4px 8px;font-size:10.5px;background:var(--c-bg-2);border-bottom:1px solid var(--c-rule);color:var(--c-ink-2);position:sticky;top:0}
.ob-h .r{margin-left:auto}
.ob-off .ob-h{border-bottom:0}
.ob.folded .ob-b{display:none}.ob.folded .ob-h{border-bottom:0}
.chev{font:inherit;border:0;background:none;color:var(--c-ink-3);cursor:pointer;padding:0 2px}
.ob-b{max-height:420px;overflow:auto}
.ol{display:grid;grid-template-columns:36px minmax(0,1fr);font:10.5px/1.6 ui-monospace,Menlo,monospace}
.ol:hover{background:oklch(100% 0 0 / .03)}
.ln{color:oklch(45% 0.012 270);text-align:right;padding-right:8px;user-select:none;border-right:1px solid var(--c-rule)}
.lt{white-space:pre-wrap;word-break:break-all;padding-left:8px;color:var(--c-ink-2)}
.exp{display:flex;align-items:center;background:oklch(72% 0.13 255 / .1);border-block:1px solid oklch(72% 0.13 255 / .25)}
.exp button{font:inherit;font-size:11px;border:0;background:none;color:oklch(80% 0.1 255);cursor:pointer;padding:4px 10px}
.exp button:hover{background:oklch(72% 0.13 255 / .15)}
.exp .all{flex:1;text-align:left;font-size:10.5px}
.big{padding:10px 12px;font-size:11.5px;color:var(--c-ink-2)}
.big .lnk{display:block;margin-top:5px;font:inherit;font-size:11.5px;border:0;background:none;color:var(--c-fill);cursor:pointer;padding:0}
.seg{display:inline-flex;align-items:center;border:1px solid var(--c-rule);border-radius:6px;overflow:hidden;background:var(--c-bg-2)}
.seg-l{font-size:11px;color:var(--c-ink-3);padding:0 6px 0 8px}
.tl-ctl .seg button{border:0;border-radius:0;border-left:1px solid var(--c-rule);background:none}
.tl-ctl .seg button.on{background:var(--c-sel);color:var(--c-ink)}
.cpi{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:0;border-radius:5px;background:none;color:var(--c-ink-3);cursor:pointer;flex:none;transition:color .12s,background .12s}
.cpi:hover{color:var(--c-ink);background:oklch(100% 0 0 / .07)}
.cpi.ok{color:oklch(80% 0.13 160)}
.dr-sec .cpi{margin-left:auto}
.cbw{position:relative}
.cb-cp{position:absolute;top:6px;right:6px;background:oklch(22% 0.014 270 / .9);opacity:0;transition:opacity .12s}
.cbw:hover .cb-cp,.cb-cp.ok,.cb-cp:focus-visible{opacity:1}
.tc{border:1px solid var(--c-rule);border-radius:8px;overflow:hidden;background:oklch(19% 0.013 270);margin:4px 0 8px}
.tc-h{display:flex;align-items:center;gap:7px;padding:5px 8px;background:var(--c-bg-2);border-bottom:1px solid var(--c-rule);font-size:11.5px;min-width:0}
.tc-h i{width:8px;height:8px;border-radius:2px;flex:none}
.tc-h b{font-weight:600}
.tc-h .mute{font:10.5px ui-monospace,Menlo,monospace;color:oklch(82% 0.08 200);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.tc-h .xi{margin-left:0}
.okc{color:oklch(80% 0.13 160);font-size:10px}
.sec-l{display:flex;align-items:center;gap:6px;font-size:9.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--c-ink-3);padding:5px 8px 3px;min-height:26px}
.sec-l .mute{font-weight:400;letter-spacing:0;text-transform:none;font-size:10.5px}
.sec-l .r{margin-left:auto}
.tc pre.code.flat{margin:0 8px 6px;border-radius:6px;white-space:pre-wrap;word-break:break-all}
.tc code.flat{display:block;margin:0 8px 6px;font:10.5px ui-monospace,Menlo,monospace;background:var(--c-bg-2);padding:4px 7px;border-radius:5px;word-break:break-all;white-space:pre-wrap;user-select:text;color:var(--c-ink-2)}
.tc code.path.flat{color:oklch(82% 0.08 200)}
.tc .ob-b{border-top:1px solid var(--c-rule);background:oklch(17% 0.012 270);max-height:360px;overflow:auto}
.tc .ob-b.scrolls{-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to bottom,#000 calc(100% - 28px),transparent)}
.tc .cbw .cb-cp{display:none}
.exp{display:grid;grid-template-columns:36px minmax(0,1fr) auto;align-items:center;background:oklch(72% 0.13 255 / .09);border-block:1px solid oklch(72% 0.13 255 / .22);min-height:24px}
.exp-g{display:flex;flex-direction:column;align-items:stretch;border-right:1px solid oklch(72% 0.13 255 / .22);align-self:stretch}
.exp-g button{flex:1;display:flex;align-items:center;justify-content:center;border:0;background:none;color:oklch(80% 0.1 255);cursor:pointer;padding:2px 0;min-height:14px}
.exp-g button+button{border-top:1px solid oklch(72% 0.13 255 / .22)}
.exp-g button:hover,.exp-all:hover{background:oklch(72% 0.13 255 / .2);color:var(--c-ink)}
.exp-t{padding:0 9px;font:10.5px ui-monospace,Menlo,monospace;color:oklch(78% 0.06 255)}
.exp-all{font:inherit;font-size:10.5px;border:0;background:none;color:oklch(80% 0.1 255);cursor:pointer;padding:4px 10px;align-self:stretch}
.ib-box .ib{padding:6px 8px}.ib-box .ib pre.code{margin:0;white-space:pre-wrap;word-break:break-all}.ib-box .ib code{display:block;font:10.5px ui-monospace,Menlo,monospace;word-break:break-all;white-space:pre-wrap;color:var(--c-ink-2)}.ib-box .ib code.path{color:oklch(82% 0.08 200)}
.st-tool pre.code.now-in{white-space:pre-wrap;word-break:break-all}
.term{border:1px solid var(--c-rule);border-radius:8px;overflow:hidden;background:oklch(16% 0.012 270);margin:4px 0 8px}
.term-h{display:flex;align-items:center;gap:7px;padding:5px 8px;background:var(--c-bg-2);border-bottom:1px solid var(--c-rule);font-size:11.5px;min-width:0}
.term-h i{width:8px;height:8px;border-radius:2px;flex:none}.term-h b{font-weight:600}
.term-h .fname{font:10.5px ui-monospace,Menlo,monospace;color:oklch(82% 0.08 200);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.term-h .mute{font-size:10.5px;white-space:nowrap}.term-h .r{margin-left:auto}
.term-cmd{display:flex;gap:7px;align-items:flex-start;padding:7px 9px;border-bottom:1px solid var(--c-rule);font:10.5px/1.55 ui-monospace,Menlo,monospace;background:oklch(18% 0.013 270)}
.term-cmd .ps{color:oklch(78% 0.14 160);font-weight:700;user-select:none}
.term-cmd code{flex:1;white-space:pre-wrap;word-break:break-all;color:var(--c-ink);background:none;padding:0;font:inherit}
.term-cmd .r{margin-left:auto;margin-top:-3px}
.term-path{padding:5px 9px;border-bottom:1px solid var(--c-rule);font:10.5px ui-monospace,Menlo,monospace;color:var(--c-ink-3);word-break:break-all}
.term-path b{color:oklch(82% 0.08 200);font-weight:500}
.term-none,.tab-in{padding:6px 9px;font-size:10.5px;color:var(--c-ink-3)}
.tab-in pre.code.flat,.tab-in code.flat{margin:0}
.seg2{margin-left:auto;display:inline-flex;border:1px solid var(--c-rule);border-radius:5px;overflow:hidden;flex:none}
.seg2 span{font-size:10.5px;padding:1px 7px;color:var(--c-ink-3);cursor:pointer}.seg2 span+span{border-left:1px solid var(--c-rule)}
.seg2 .on{background:var(--c-sel);color:var(--c-ink)}
.tc-h .seg2+.r{margin-left:4px}
.seg-lay button{min-width:26px}
.tc>.sec-l{padding:4px 8px 3px;min-height:0}
.tc>.sec-l .cpi{width:18px;height:18px}
.tc>.sec-l ~ .sec-l{border-top:1px solid var(--c-rule);margin-top:6px;padding-top:5px}
.tc pre.code.flat{margin:0 8px;padding:5px 8px}
.tc .cbw:has(pre.code.flat){margin:0}
.tc code.flat{margin:0 8px;padding:4px 7px}
.tc>.sec-l + .ob-b,.tc>.sec-l ~ .sec-l + .ob-b{margin-top:3px}
.ib-box .ib{padding:6px 8px}.ib-box .ib pre.code{margin:0;white-space:pre-wrap;word-break:break-all}.ib-box .ib code{display:block;font:10.5px ui-monospace,Menlo,monospace;word-break:break-all;white-space:pre-wrap;color:var(--c-ink-2)}.ib-box .ib code.path{color:oklch(82% 0.08 200)}
.st-tool pre.code.now-in{white-space:pre-wrap;word-break:break-all}
.term{border:1px solid var(--c-rule);border-radius:8px;overflow:hidden;background:oklch(16% 0.012 270);margin:4px 0 8px}
.term-h{display:flex;align-items:center;gap:7px;padding:5px 8px;background:var(--c-bg-2);border-bottom:1px solid var(--c-rule);font-size:11.5px;min-width:0}
.term-h i{width:8px;height:8px;border-radius:2px;flex:none}.term-h b{font-weight:600}
.term-h .fname{font:10.5px ui-monospace,Menlo,monospace;color:oklch(82% 0.08 200);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.term-h .mute{font-size:10.5px;white-space:nowrap}.term-h .r{margin-left:auto}
.term-cmd{display:flex;gap:7px;align-items:flex-start;padding:7px 9px;border-bottom:1px solid var(--c-rule);font:10.5px/1.55 ui-monospace,Menlo,monospace;background:oklch(18% 0.013 270)}
.term-cmd .ps{color:oklch(78% 0.14 160);font-weight:700;user-select:none}
.term-cmd code{flex:1;white-space:pre-wrap;word-break:break-all;color:var(--c-ink);background:none;padding:0;font:inherit}
.term-cmd .r{margin-left:auto;margin-top:-3px}
.term-path{padding:5px 9px;border-bottom:1px solid var(--c-rule);font:10.5px ui-monospace,Menlo,monospace;color:var(--c-ink-3);word-break:break-all}
.term-path b{color:oklch(82% 0.08 200);font-weight:500}
.term-none,.tab-in{padding:6px 9px;font-size:10.5px;color:var(--c-ink-3)}
.tab-in pre.code.flat,.tab-in code.flat{margin:0}
.seg2{margin-left:auto;display:inline-flex;border:1px solid var(--c-rule);border-radius:5px;overflow:hidden;flex:none}
.seg2 span{font-size:10.5px;padding:1px 7px;color:var(--c-ink-3);cursor:pointer}.seg2 span+span{border-left:1px solid var(--c-rule)}
.seg2 .on{background:var(--c-sel);color:var(--c-ink)}
.tc-h .seg2+.r{margin-left:4px}
.seg-lay button{min-width:26px}
.tl-drawer pre code.hljs{padding:0;overflow-x:visible}
.tl-mini{display:block;width:100%;margin:0 0 6px;user-select:none;touch-action:none}
.tl-svg{cursor:grab;touch-action:none}
.tl-svg.grabbing{cursor:grabbing}
.tl-wrap:focus{outline:none}
.tl-ctl button.ic{width:26px;padding:3px 0;font-size:14px;line-height:1}
.tl-ctl .sep{width:1px;height:16px;background:var(--c-rule);margin:0 4px}
.tl-main{padding:14px 20px 18px;flex:1;min-width:0}
.tl-tabs{display:flex;gap:2px;margin:10px 0 12px;border-bottom:1px solid var(--c-rule)}
.tl-tabs span{padding:5px 10px;font-size:12px;color:var(--c-ink-3);border-bottom:2px solid transparent;margin-bottom:-1px}
.tl-tabs span.on{color:var(--c-ink);border-color:var(--c-ink-2)}
.tl-stats{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin-bottom:12px}
.tl-stats div{background:var(--c-bg-2);border-radius:8px;padding:7px 10px}
.tl-stats span{display:block;font-size:10.5px;color:var(--c-ink-3)}
.tl-stats b{font-size:15px;font-weight:600}
.tl-stats em{display:block;font-style:normal;font-size:10.5px;color:var(--c-ink-3)}
.tl-ctl{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:8px}
.tl-ctl button{font:inherit;font-size:11.5px;color:var(--c-ink-2);background:var(--c-bg-2);border:1px solid var(--c-rule);border-radius:6px;padding:3px 9px;cursor:pointer}
.tl-ctl button:hover{color:var(--c-ink)}
.tl-ctl button.on{background:var(--c-sel);color:var(--c-ink);border-color:oklch(40% 0.03 270)}
.tl-ctl .hint{margin-left:auto;font-size:11px;color:var(--c-ink-3)}
.tl-leg{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11.5px;color:var(--c-ink-2);margin:2px 0 10px}
.tl-leg span{display:inline-flex;align-items:center;gap:5px;cursor:pointer;padding:1px 4px;border-radius:4px;user-select:none}
.tl-leg span:hover{background:var(--c-bg-2)}
.tl-leg span.off{opacity:.35}
.tl-leg i{width:10px;height:6px;border-radius:2px;display:inline-block}
.tl-leg em{font-style:normal;color:var(--c-ink-3)}
.tl-wrap{position:relative}
.tl-svg{display:block;width:100%;overflow:visible;user-select:none}
.tl-mini text,.tl-svg text{font:10.5px -apple-system,system-ui,sans-serif;fill:var(--c-ink-3)}
.tl-mini .lbl,.tl-svg .lbl{fill:var(--c-ink-2);font-size:11.5px}
.tl-svg .lbl-b{fill:var(--c-ink);font-size:12px;font-weight:600}
.tl-svg .ag{transition:opacity .15s}
.tl-svg .ag:hover,.tl-svg .ag.hl{stroke:var(--c-ink);stroke-width:1.2}
.tl-svg .dim{opacity:.12}
.card{position:absolute;z-index:5;width:300px;background:oklch(25% 0.018 270 / .97);backdrop-filter:blur(8px);border:1px solid oklch(38% 0.02 270);border-radius:10px;padding:10px 12px;font-size:11.5px;color:var(--c-ink-2);box-shadow:0 10px 30px oklch(0% 0 0 / .45);pointer-events:none}
.card .hd{display:flex;align-items:center;gap:7px;margin-bottom:2px}
.card .hd b{color:var(--c-ink);font-size:13px;font-weight:600}
.card .hd .chip{width:10px;height:10px;border-radius:3px}
.card .id{margin-left:auto;font-size:10.5px;color:var(--c-ink-3);font-family:ui-monospace,Menlo,monospace}
.card .sub{font-size:11px;color:var(--c-ink-3);margin-bottom:8px}
.card .g{display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px 8px;margin-bottom:8px}
.card .g span{display:block;font-size:10px;color:var(--c-ink-3)}
.card .g b{color:var(--c-ink);font-weight:600;font-size:12.5px}
.card .rw{display:grid;grid-template-columns:150px minmax(0,1fr) 44px;gap:6px;align-items:center;margin:3px 0}
.card .rw .tr{height:5px;border-radius:3px;background:var(--c-track);overflow:hidden}
.card .rw .tr i{display:block;height:100%;border-radius:3px}
.card .rw .v{text-align:right;color:var(--c-ink-3)}
.card .sec{font-size:10px;font-weight:700;letter-spacing:.05em;color:var(--c-ink-3);margin:8px 0 3px}
.card .split{display:flex;height:6px;border-radius:3px;overflow:hidden;gap:1px;margin:4px 0 2px}
.card .ft{margin-top:8px;padding-top:6px;border-top:1px solid var(--c-rule);font-size:10.5px;color:var(--c-ink-3)}
.scr{margin:0 0 34px}.scr h3{margin:0 0 4px}.scr p{margin:0 0 12px;font-size:13px;line-height:1.45;max-width:880px}
`;

const side = `<div class="side">${["Overview", "Timeline", "Projects", "Incidents", "Insights", "History"].map((n) => `<div class="it${n === "Timeline" ? " on" : ""}" data-nav="${n.toLowerCase()}">${n}${n === "Incidents" ? '<span class="badge">2</span>' : ""}</div>`).join("")}</div>`;

const html = `<style>${css}</style>
<h2>Project timeline</h2>
<p class="subtitle">Every project, ${new Date(D.from - 5 * 3600e3).toUTCString().slice(0, 11)} to now. ${stats.sessions} sessions and all ${stats.agents} of their subagents, from the ledger. Timeline in the sidebar shows every project; Projects opens the same view filtered to agent-skills.</p>
<div class="scr"><h3>Project › Timeline tab</h3><p>Plain scroll moves the page; pinch, or hold ⌘ / ⌥ / Ctrl and scroll, to zoom around the cursor. Swipe sideways or drag to pan (it coasts when you let go). The time picker sets the window: pick a preset, type a range like 3h or yesterday, step one window earlier or later, or turn on Live to follow now. Click a subagent or session to open its trace in the side drawer; it stays open until you press ×, Esc, click empty space, or swipe it right. The shaded strip on the left and the ⇕ strip on the right scroll the page instead of zooming. The strip on top is the minimap: drag its window, pull its handles, or drag a new range. Double-click smart-zooms like a two-finger double-tap on macOS: it fits the subagent or 15-minute block under the pointer (or zooms 4× on empty space), and double-clicking again returns to where you were. Esc, 0 or Reset zooms all the way out; + and − and the arrow keys work too.</p>
<div class="dw"><div class="bar">Claude Ledger</div><div class="body">${side}<div class="tl-main">
  <div id="hd-all"><div class="ttl">Timeline</div></div><div id="hd-proj" hidden><div class="crumb">Projects › <b>agent-skills</b></div>
  <div class="ttl"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:#d4599b;margin-right:8px;vertical-align:1px"></span>agent-skills</div>
  <div class="tl-tabs"><span class="soon" title="Not built yet">Summary</span><span class="on">Timeline</span><span class="soon" title="Not built yet">Sessions</span><span class="soon" title="Not built yet">Agents</span></div></div>
  <div class="tl-stats">
    <div><span>Sessions</span><b>${stats.sessions}</b><em>${stats.agents} subagents</em></div>
    <div><span>Most at once</span><b>${stats.peakConc}</b><em id="st-pc"></em></div>
    <div><span>Busiest 15 min</span><b>${stats.peakBurnM}M</b><em id="st-pb"></em></div>
    <div><span>Longest subagent</span><b>${Math.floor(stats.longestMin / 60)}h ${stats.longestMin % 60}m</b><em>${stats.longestType}</em></div>
    <div><span>Nested</span><b>${stats.nested}</b><em>started by a subagent</em></div>
  </div>
  <div class="tl-ctl" id="tl-ctl"></div>
  <div class="tl-leg" id="tl-leg"></div>
  <div class="tl-body"><div class="tl-left"><svg class="tl-mini" id="tl-mini"></svg>
  <div class="tl-wrap" id="tl-wrap"><svg class="tl-svg" id="tl-svg"></svg><div class="card" id="tl-card" hidden></div></div></div>
  <aside class="tl-drawer" id="tl-drawer"></aside></div>
</div></div></div></div>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github-dark-dimmed.min.css">
<script src="https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.2/marked.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.1.6/purify.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js"></script>
<script>
const D=${JSON.stringify(D)};
const DETAIL=${readFileSync(detailPath, "utf8").replace(/</g, "\\u003c")};
const CONC=${JSON.stringify(conc)},BURN=${JSON.stringify(burn.map((v) => +v.toFixed(3)))},STATS=${JSON.stringify(stats)};
${readFileSync(new URL("./timeline-client.js", import.meta.url), "utf8")}
</script>`;
writeFileSync(outPath, html);
console.log("ok", JSON.stringify(stats));

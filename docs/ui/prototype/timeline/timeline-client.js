(() => {
const NS = "http://www.w3.org/2000/svg";
const H5 = 5 * 3600e3, DAYMS = 864e5, B = D.bucketMin * 60e3;
const DAYS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"], MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const et = (t) => new Date(t - H5);
const clock = (t) => { const d = et(t), h = d.getUTCHours(), m = d.getUTCMinutes(); return `${h % 12 || 12}${m ? ":" + String(m).padStart(2, "0") : ""} ${h < 12 ? "AM" : "PM"}`; };
const when = (t) => `${DAYS[et(t).getUTCDay()]} ${clock(t)}`;
const sameDay = (a, b) => Math.floor((a - H5) / DAYMS) === Math.floor((b - H5) / DAYMS);
const range = (a, b) => `${when(a)} → ${sameDay(a, b) ? clock(b) : when(b)}`;
const dur = (ms) => { const m = Math.max(1, Math.round(ms / 60e3)); if (m < 60) return `${m}m`; const h = Math.floor(m / 60); return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`; };
const fM = (v) => (v >= 10 ? v.toFixed(1) + "M" : v >= 1 ? v.toFixed(2) + "M" : Math.round(v * 1000) + "K");
const pct = (v) => (v < 1 ? "<1%" : Math.round(v) + "%");
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

const PALETTE = ["#13a5b2", "#a072e6", "#7da127", "#c3773e", "#6b6cd0", "#d4599b"], GRAY = "oklch(56% 0.012 270)";
const INK = "oklch(94% 0.005 270)", FILL = "oklch(72% 0.13 255)", WARN = "oklch(83% 0.14 85)";
const typeCount = {};
D.sessions.forEach((s) => s.agents.forEach((a) => (typeCount[a.type] = (typeCount[a.type] || 0) + 1)));
const types = Object.entries(typeCount).sort((a, b) => b[1] - a[1]);
const COLOR = {}; types.forEach(([t], i) => (COLOR[t] = PALETTE[i] || GRAY));
const colorOf = (t) => COLOR[t] || GRAY;

D.sessions.forEach((s, si) => {
  s.si = si;
  s.agents.forEach((a) => (a.sid = s.id));
  s.subTok = s.agents.reduce((x, a) => x + a.tokM, 0);
  s.startupTok = s.main.startupM + s.agents.reduce((x, a) => x + a.startupM, 0);
  s.active = s.bucketsM.filter((v) => v > 0).length * B;
  s.peakI = s.bucketsM.indexOf(Math.max(...s.bucketsM));
  s.maxB = Math.max(...s.bucketsM);
  const st = s.agents.map((a) => a.start).sort((a, b) => a - b);
  let best = { n: 0, at: 0 };
  for (let i = 0, j = 0; j < st.length; j++) { while (st[j] - st[i] > 10 * 60e3) i++; if (j - i + 1 > best.n) best = { n: j - i + 1, at: st[i] }; }
  s.fan = best;
  const byType = {};
  s.agents.forEach((a) => { const e = (byType[a.type] ||= { n: 0, tok: 0 }); e.n++; e.tok += a.tokM; });
  s.byType = Object.entries(byType).sort((a, b) => b[1].tok - a[1].tok);
  const ranked = [...s.agents].sort((a, b) => b.tokM - a.tokM);
  ranked.forEach((a, i) => (a.rank = i + 1));
});
const [S0, S1] = D.sessions;
const overlap = { a: Math.max(S0.start, S1.start), b: Math.min(S0.end, S1.end), n: S0.agents.length + S1.agents.length };
const maxBucketAll = Math.max(...D.sessions.map((s) => s.maxB));

function bar(label, v, max, color, right) {
  return `<div class="rw"><span>${esc(label)}</span><span class="tr"><i style="width:${Math.max(2, (v / max) * 100).toFixed(1)}%;background:${color}"></i></span><span class="v">${right}</span></div>`;
}
const spanName = (s, a) => DETAIL[s.id]?.agents[a.id]?.description || a.type;
const typeTag = (a) => (a.type && a.type !== "general-purpose" ? a.type : "");
function agentCard(s, a) {
  const kmax = a.kinds[0][1];
  return `<div class="hd"><span class="chip" style="background:${colorOf(a.type)}"></span><b>${esc(spanName(s, a))}</b><span class="id">${a.id}</span></div>
  <div class="sub">${typeTag(a) ? esc(typeTag(a)) + " · " : ""}Session ${s.id} · ${a.depth >= 2 ? "nested, started by another subagent" : "started by the main agent"}</div>
  <div class="sub" style="color:var(--c-ink-2);margin-top:-6px">${range(a.start, a.end)} · ${dur(a.end - a.start)}</div>
  <div class="g"><div><span>Tokens</span><b>${fM(a.tokM)}</b></div><div><span>Of session</span><b>${pct((a.tokM / s.tokM) * 100)}</b></div><div><span>Replies</span><b>${a.turns}</b></div>
  <div><span>Startup</span><b>${fM(a.startupM)}</b></div><div><span>Output, raw</span><b>${a.outK}K</b></div><div><span>Cache read, raw</span><b>${fM(a.cacheReadM)}</b></div></div>
  <div class="sec">WORK</div>${a.kinds.slice(0, 4).map(([k, v]) => bar(k, v, kmax, FILL, pct((v / a.tokM) * 100))).join("")}
  <div class="ft">#${a.rank} of ${s.agents.length} by tokens in this session · ${a.models.map((m) => m[0]).join(", ")}${a.startupM / a.tokM > 0.3 ? `<br><span style="color:${WARN}">Startup was ${pct((a.startupM / a.tokM) * 100)} of this agent's spend.</span>` : ""}</div>`;
}
function sessionCard(s, bi) {
  const tmax = s.byType[0] ? s.byType[0][1].tok : 1, mainPct = (s.main.tokM / s.tokM) * 100;
  const running = bi == null ? 0 : s.agents.filter((a) => a.start < D.from + (bi + 1) * B && a.end >= D.from + bi * B).length;
  return `<div class="hd"><span class="chip" style="background:#d4599b;border-radius:50%"></span><b>Session ${s.id}</b><span class="id">${esc(s.branch || "")}</span></div>
  <div class="sub">${range(s.start, s.end)} · ${dur(s.end - s.start)} long, active about ${dur(s.active)}</div>
  <div class="g"><div><span>Tokens</span><b>${fM(s.tokM)}</b></div><div><span>Subagents</span><b>${s.agents.length}</b></div><div><span>Replies</span><b>${s.turns.toLocaleString("en-US")}</b></div>
  <div><span>Main agent</span><b>${fM(s.main.tokM)}</b></div><div><span>Subagents</span><b>${pct(100 - mainPct)}</b></div><div><span>Startup</span><b>${pct((s.startupTok / s.tokM) * 100)}</b></div></div>
  <div class="split"><i style="width:${mainPct}%;background:${INK};opacity:.7"></i><i style="flex:1;background:${PALETTE[0]}"></i></div>
  <div style="font-size:10.5px;color:var(--c-ink-3)">main ${pct(mainPct)} · subagents ${pct(100 - mainPct)}</div>
  ${s.byType.length ? `<div class="sec">TOP AGENT TYPES</div>${s.byType.slice(0, 4).map(([t, e]) => bar(`${t} ×${e.n}`, e.tok, tmax, colorOf(t), fM(e.tok))).join("")}` : ""}
  <div class="sec">PEAKS</div>
  <div>Busiest 15 min: <b style="color:var(--c-ink)">${fM(s.maxB)}</b> at ${when(D.from + s.peakI * B)}</div>
  ${s.fan.n > 1 ? `<div>Fan-out: <b style="color:var(--c-ink)">${s.fan.n} subagents</b> in 10 min at ${when(s.fan.at)}</div>` : ""}
  ${bi != null ? `<div class="ft">${when(D.from + bi * B)}–${clock(D.from + (bi + 1) * B)}: <b style="color:var(--c-ink)">${fM(s.bucketsM[bi])}</b> · ${running} subagent${running === 1 ? "" : "s"} running</div>` : ""}`;
}
function place(ev) {
  const r = wrap.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top;
  card.hidden = false;
  const cw = card.offsetWidth, ch = card.offsetHeight;
  card.style.left = (mx + 16 + cw > r.width ? mx - cw - 16 : mx + 16) + "px";
  card.style.top = Math.max(0, Math.min(my + 12, r.height - ch)) + "px";
}

const svg = document.getElementById("tl-svg"), mini = document.getElementById("tl-mini"), wrap = document.getElementById("tl-wrap"), card = document.getElementById("tl-card"), drawer = document.getElementById("tl-drawer");
const RZ = 30, G = 132, AX = 30, ROW = 12, GAP = 3, HEAD = 32, LANE_GAP = 20, MAX_ROWS = 24, MINI_H = 64, MIN_SPAN = 2 * 60e3;
const FULL = [Math.min(...D.sessions.map((s) => s.start)) - 3600e3, D.to];
const BUSY = (() => {
  const H = 2 * 3600e3, ags = D.sessions.flatMap((s) => s.agents).sort((x, y) => x.start - y.start);
  let best = [FULL[0], FULL[0] + H], bestTok = -1;
  for (const a of ags) { const tok = ags.reduce((n, b) => n + (b.start >= a.start && b.start < a.start + H ? b.tokM : 0), 0); if (tok > bestTok) { bestTok = tok; best = [a.start - 15 * 60e3, a.start + H]; } }
  return FULL[1] - FULL[0] <= H * 1.5 ? FULL.slice() : best;
})();
let dom = BUSY.slice(), target = BUSY.slice(), W = 0, PW = 0, only = null, sel = null, nestedOnly = false;
const x = (t) => G + ((t - dom[0]) / (dom[1] - dom[0])) * PW;
const tAt = (px) => dom[0] + ((px - G) / PW) * (dom[1] - dom[0]);
const mx = (t) => G + ((t - FULL[0]) / (FULL[1] - FULL[0])) * PW;
const mtAt = (px) => FULL[0] + ((px - G) / PW) * (FULL[1] - FULL[0]);
const mk = (root) => (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); (parent || root).appendChild(e); return e; };
const el = mk(svg), mel = mk(mini);
const txt = (s, attrs, parent) => { const e = el("text", attrs, parent); e.textContent = s; return e; };
const mtxt = (s, attrs, parent) => { const e = mel("text", attrs, parent); e.textContent = s; return e; };

function clamp(d) {
  let [a, b] = d; const full = FULL[1] - FULL[0];
  let span = Math.min(full, Math.max(MIN_SPAN, b - a)); const mid = (a + b) / 2;
  a = mid - span / 2; b = mid + span / 2;
  if (a < FULL[0]) { b += FULL[0] - a; a = FULL[0]; }
  if (b > FULL[1]) { a -= b - FULL[1]; b = FULL[1]; }
  return [a, b];
}

function ticks() {
  const span = dom[1] - dom[0], steps = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720].map((m) => m * 60e3);
  const step = steps.find((s) => (PW / span) * s >= 84) || DAYMS;
  const out = []; for (let t = Math.ceil((dom[0] - H5) / step) * step + H5; t <= dom[1]; t += step) out.push(t);
  return out;
}

function renderMini() {
  mini.innerHTML = "";
  mini.setAttribute("viewBox", `0 0 ${W} ${MINI_H}`); mini.setAttribute("height", MINI_H);
  const defs = mel("defs", {}), gr = mel("linearGradient", { id: "burnGrad", x1: 0, x2: 0, y1: 0, y2: 1 }, defs);
  mel("stop", { offset: "0", "stop-color": FILL, "stop-opacity": ".5" }, gr); mel("stop", { offset: "1", "stop-color": FILL, "stop-opacity": ".04" }, gr);
  const bh = 34, maxBurn = Math.max(...BURN) * 4;
  const pts = BURN.map((v, i) => [mx(D.from + (i + 0.5) * B), 4 + bh - ((v * 4) / maxBurn) * bh]).filter((p) => p[0] >= G);
  mel("path", { d: `M${pts[0][0]} ${4 + bh} ` + pts.map((p) => `L${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ") + ` L${pts.at(-1)[0]} ${4 + bh} Z`, fill: "url(#burnGrad)" });
  mel("path", { d: pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" "), fill: "none", stroke: FILL, "stroke-width": 1.3 });
  const ct = 4 + bh + 6, ch = 14, maxC = Math.max(...CONC);
  CONC.forEach((c, i) => { const x0 = mx(D.from + i * B); if (!c || x0 < G) return; const h = Math.max(1.5, (c / maxC) * ch);
    mel("rect", { x: x0, y: ct + ch - h, width: Math.max(1, mx(D.from + (i + 1) * B) - x0 - 0.4), height: h, fill: c === maxC ? WARN : "oklch(60% 0.06 200)", opacity: c === maxC ? 1 : 0.7 }); });
  mtxt("Burn rate", { x: 0, y: 16, class: "lbl" }); mtxt(`peak ${Math.round(maxBurn)}M/h`, { x: 0, y: 29 });
  mtxt("Running", { x: 0, y: ct + 10, class: "lbl" }); mtxt(`max ${maxC}`, { x: 52, y: ct + 10 });
  for (let d = Math.ceil((FULL[0] - H5) / DAYMS) * DAYMS + H5; d < FULL[1]; d += DAYMS) {
    mel("line", { x1: mx(d), x2: mx(d), y1: 0, y2: MINI_H, stroke: "oklch(40% 0.02 270)" });
    mtxt(DAYS[et(d).getUTCDay()], { x: mx(d) + 3, y: MINI_H - 2 });
  }
  const a = mx(dom[0]), b = mx(dom[1]);
  mel("rect", { x: G, y: 0, width: Math.max(0, a - G), height: MINI_H, fill: "oklch(10% 0.01 270 / .6)" });
  mel("rect", { x: b, y: 0, width: Math.max(0, G + PW - b), height: MINI_H, fill: "oklch(10% 0.01 270 / .6)" });
  mel("rect", { x: a, y: 0.5, width: Math.max(2, b - a), height: MINI_H - 1, rx: 4, fill: "oklch(72% 0.13 255 / .08)", stroke: FILL, "stroke-width": 1.2, "data-m": "win", style: "cursor:grab" });
  [a, b].forEach((hx, i) => mel("rect", { x: hx - 3, y: MINI_H / 2 - 9, width: 6, height: 18, rx: 2, fill: FILL, "data-m": i ? "r" : "l", style: "cursor:ew-resize" }));
  mel("rect", { id: "mbrush", x: 0, y: 0, width: 0, height: MINI_H, fill: "oklch(72% 0.13 255 / .2)", stroke: FILL, style: "display:none;pointer-events:none" });
}

function render() {
  W = wrap.clientWidth; PW = W - G - RZ;
  renderMini();
  svg.innerHTML = "";
  const defs = el("defs", {}), cp = el("clipPath", { id: "plot" }, defs);
  el("rect", { x: G, y: 0, width: PW, height: 6000 }, cp);
  const bg = el("g", {}), plot = el("g", { "clip-path": "url(#plot)" }), fg = el("g", {});
  const minBar = 4, pos = new Map();
  const fam = new Set();
  const familyOf = (sid, id) => { const S = DETAIL[sid]; if (!S || !S.agents[id]) return; const a = S.agents[id]; fam.add(id); if (a.parent && a.parent !== "main") fam.add(a.parent); a.children.forEach((c) => fam.add(c)); };
  if (sel && sel.kind === "a") familyOf(D.sessions[sel.si].id, sel.id);
  const isNestedFam = (sid, id) => { const a = DETAIL[sid]?.agents[id]; return a && ((a.parent && a.parent !== "main") || a.children.length); };
  let y = AX + 26; BINS = []; LEGC = {}; LEGT = {}; LEGS = {}; LEGTC = {};
  const FS = FOCUS ? D.sessions[FOCUS.si] : null;
  const pack = (list) => {
    const rows = [];
    const placed = list.filter((a) => a.end >= dom[0] && a.start <= dom[1]).map((a) => {
      const x0 = x(a.start), x1 = Math.max(x0 + minBar, x(a.end));
      let r = rows.findIndex((end) => end + 2 < x0);
      if (r < 0) { r = rows.length < MAX_ROWS ? rows.length : MAX_ROWS - 1; if (r === rows.length) rows.push(0); }
      rows[r] = Math.max(rows[r], x1);
      return { a, x0, x1, r };
    });
    return { placed, n: rows.length };
  };
  const inWin = (its) => its.some((it) => it.t2 >= dom[0] && it.t <= dom[1] && fMatch(CF, it));
  const lanes0 = (FS ? [FS] : D.sessions.filter((s) => typeof projOn !== "function" || projOn(s))).map((s) => {
    if (FS) {
      const S = DETAIL[s.id], its = convItems(S?.agents[FOCUS.id], false), cats = [], tc = {};
      const addCat = (label, f) => { const l = its.filter(f); if (l.length) cats.push({ label, items: l }); };
      addCat("Prompts", (i) => i.k === "in"); addCat("Replies", (i) => i.k === "msg");
      its.forEach((i) => { if (i.k === "tool") tc[i.tool] = (tc[i.tool] || 0) + 1; });
      Object.entries(tc).sort((a, b) => b[1] - a[1]).forEach(([n]) => addCat(toolLabel(n), (i) => i.k === "tool" && i.tool === n));
      const kids = pack(s.agents.filter((a) => S?.agents[a.id]?.parent === FOCUS.id));
      return { s, focus: true, cats, placed: kids.placed, krow: cats.length, nrows: Math.max(1, cats.length + kids.n) };
    }
    const S = DETAIL[s.id], keep = sel && sel.si === s.si;
    let ags = s.agents.filter((a) => (!only || a.type === only) && a.end >= dom[0] && a.start <= dom[1]);
    let main = 0;
    if (PLOT === "all") {
      if (fOn(CF)) ags = ags.filter((a) => inWin(convItems(S?.agents[a.id], false)));
      main = S?.main && inWin(convItems(S.main, true)) ? 1 : 0;
      if (!main && !ags.length && !keep) return null;
    } else {
      const i0 = Math.floor((dom[0] - D.from) / B), i1 = Math.ceil((dom[1] - D.from) / B);
      if (!ags.length && !s.bucketsM.slice(Math.max(0, i0), Math.max(0, i1)).some((v) => v > 0) && !keep) return null;
    }
    const { placed, n } = pack(ags);
    return { s, placed, krow: main, main: !!main, nrows: Math.max(1, n + main) };
  });
  const lanes = lanes0.filter(Boolean);
  lanes.forEach((L) => { L.y = y; y += HEAD + L.nrows * (ROW + GAP) + LANE_GAP; });
  HIDDEN_LANES = lanes0.length - lanes.length;
  const H = y;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("height", H);
  el("rect", { x: G, y: 0, width: PW, height: H, fill: "transparent", "data-pan": 1 }, bg);
  el("rect", { x: 0, y: AX - 6, width: G - 8, height: H - AX + 6, fill: "oklch(100% 0 0 / .015)", "data-zone": 1 }, bg);
  const zx = G + PW + 6; el("rect", { x: zx, y: AX - 6, width: RZ - 8, height: H - AX + 6, rx: 4, fill: "oklch(100% 0 0 / .025)", "data-zone": 1 }, bg);
  for (let yy = AX + 20; yy < H - 10; yy += 180) txt("⇕", { x: zx + (RZ - 8) / 2, y: yy, "text-anchor": "middle", style: "fill:oklch(45% 0.012 270);font-size:12px;pointer-events:none" }, bg);

  for (let d = Math.floor((dom[0] - H5) / DAYMS) * DAYMS + H5; d < dom[1]; d += DAYMS) {
    const a = Math.max(x(d), G), b = Math.min(x(d + 8 * 3600e3), G + PW);
    if (b > a) el("rect", { x: a, y: AX, width: b - a, height: H - AX, fill: "oklch(0% 0 0 / .16)", "data-pan": 1 }, bg);
  }
  const span = dom[1] - dom[0];
  ticks().forEach((t) => {
    const midnight = (t - H5) % DAYMS === 0, e = et(t);
    el("line", { x1: x(t), x2: x(t), y1: AX - 6, y2: H, stroke: midnight ? "oklch(42% 0.02 270)" : "oklch(30% 0.014 270)", "stroke-dasharray": midnight ? "" : "2 4" }, bg);
    txt(midnight ? `${DAYS[e.getUTCDay()]} ${MON[e.getUTCMonth()]} ${e.getUTCDate()}` : span < 3 * 3600e3 ? clock(t).replace(/ (AM|PM)/, (m) => m.toLowerCase()) : clock(t), { x: x(t) + 4, y: AX - 10, class: midnight ? "lbl" : "", "font-weight": midnight ? 600 : 400 }, plot);
  });
  const leftDay = et(dom[0]); txt(`${DAYS[leftDay.getUTCDay()]} ${MON[leftDay.getUTCMonth()]} ${leftDay.getUTCDate()}`, { x: 0, y: AX - 10, class: "lbl", "font-weight": 600 }, fg);
  txt(`showing ${dur(span)}`, { x: 0, y: AX + 4 }, fg);

  const [S0, S1] = D.sessions, l0 = lanes[0], l1 = lanes[1];
  if (l0 && l1 && l0.s === S0 && l1.s === S1 && overlap.b > dom[0] && overlap.a < dom[1]) {
    const a = Math.max(x(overlap.a), G - 2), b = Math.min(x(overlap.b), G + PW + 2), yb = l1.y + HEAD + l1.nrows * (ROW + GAP) + 4;
    el("rect", { x: a, y: l0.y - 8, width: b - a, height: yb - l0.y + 8, rx: 6, fill: "oklch(70% 0.12 340 / .06)", stroke: "oklch(70% 0.12 340 / .45)", "stroke-dasharray": "4 3", "data-pan": 1 }, plot);
    txt(`Side by side for ${dur(overlap.b - overlap.a)} · ${overlap.n} subagents`, { x: Math.max(a + 6, G + 4), y: l0.y - 12, style: "fill:oklch(80% 0.1 340);font-weight:600" }, fg);
  }

  lanes.forEach((L) => {
    const s = L.s, cy = L.y + 10, laneH = HEAD + L.nrows * (ROW + GAP);
    el("line", { x1: 0, x2: W, y1: L.y - 16, y2: L.y - 16, stroke: "oklch(30% 0.014 270)" }, bg);
    const ry = L.y + HEAD;
    if (L.focus) {
      const fa = s.agents.find((a) => a.id === FOCUS.id), fd = DETAIL[s.id]?.agents[FOCUS.id], nm = fd?.description || fa.type;
      txt(nm.length > 21 ? nm.slice(0, 20) + "…" : nm, { x: 0, y: L.y + 8, class: "lbl-b" }, fg);
      txt(`${fM(fa.tokM)} · ${fa.type}`, { x: 0, y: L.y + 22 }, fg);
      L.cats.forEach((c, r) => { const by = ry + r * (ROW + GAP);
        txt(c.label, { x: G - 10, y: by + 9.5, "text-anchor": "end", style: "fill:var(--c-ink-2);font-size:10px" }, fg);
        el("line", { x1: G, x2: G + PW, y1: by + ROW / 2, y2: by + ROW / 2, stroke: "oklch(32% 0.014 270)", "stroke-dasharray": "1 3" }, bg);
        drawItems(c.items, by, s.si, FOCUS.id, plot); });
      if (L.placed.length) txt("Started", { x: G - 10, y: ry + L.krow * (ROW + GAP) + 9.5, "text-anchor": "end", style: "fill:var(--c-ink-3);font-size:10px" }, fg);
    } else {
    txt(s.project, { x: 0, y: L.y + 8, class: "lbl-b" }, fg);
    txt(s.runs > 1 ? `${s.runs} runs · ${fM(s.tokM)}` : `${when(s.start)} · ${fM(s.tokM)}`, { x: 0, y: L.y + 22 }, fg);
    if (s.agents.length) txt(`${s.agents.length} subagents`, { x: 0, y: L.y + 35, style: "fill:var(--c-ink-3)" }, fg);
    el("rect", { x: 0, y: L.y - 6, width: G - 8, height: laneH, fill: "transparent", "data-s": s.si, "data-focus": "s", style: "cursor:zoom-in" }, fg);
    { const iS = Math.max(0, Math.floor((s.start - D.from) / B)), iE = Math.min(s.bucketsM.length - 1, Math.floor((s.end - D.from) / B)), gid = "sg" + s.si;
      const lg = el("linearGradient", { id: gid, gradientUnits: "userSpaceOnUse", x1: x(D.from + iS * B), x2: x(D.from + (iE + 1) * B), y1: 0, y2: 0 }, defs), nb = Math.max(1, iE - iS + 1);
      for (let i = iS; i <= iE; i++) { const v = s.bucketsM[i] || 0; el("stop", { offset: (((i - iS) + 0.5) / nb).toFixed(4), "stop-color": INK, "stop-opacity": v ? (0.12 + 0.88 * Math.sqrt(v / maxBucketAll)).toFixed(2) : "0.06" }, lg); }
      el("rect", { x: x(s.start), y: cy - 7, width: Math.max(3, x(s.end) - x(s.start)), height: 14, rx: 3, fill: `url(#${gid})`, "data-s": s.si, "data-sb": 1, "data-focus": "s" }, plot); }
    if (s.fan.n >= 8 && s.fan.at >= dom[0] && s.fan.at <= dom[1]) {
      const fx = x(s.fan.at), left = fx + 130 > G + PW;
      el("path", { d: `M${fx - 4} ${L.y - 6} L${fx + 4} ${L.y - 6} L${fx} ${L.y} Z`, fill: WARN }, plot);
      txt(`${s.fan.n} started in 10 min`, { x: left ? fx - 6 : fx + 6, y: L.y - 1, "text-anchor": left ? "end" : "start", style: `fill:${WARN}` }, plot);
    }
    if (L.main) {
      el("line", { x1: x(s.start), x2: x(s.end), y1: ry + ROW / 2, y2: ry + ROW / 2, stroke: "oklch(38% 0.012 270)", "stroke-dasharray": "1 3" }, plot);
      drawItems(convItems(DETAIL[s.id].main, true), ry, s.si, "main", plot);
    }
    }
    L.placed.forEach(({ a, x0, x1, r }) => {
      const w = x1 - x0, by = ry + (L.krow + r) * (ROW + GAP);
      pos.set(a.id, { x0, x1, y: by });
      if (PLOT === "all" && !L.focus) {
        el("rect", { x: x0, y: by, width: w, height: ROW, rx: 3, fill: colorOf(a.type), "fill-opacity": 0.2, stroke: colorOf(a.type), "stroke-opacity": 0.35, "data-s": s.si, "data-a": s.agents.indexOf(a), "data-focus": "a" }, plot);
        drawItems(convItems(DETAIL[s.id]?.agents[a.id], false), by, s.si, a.id, plot);
        return;
      }
      const isSel = sel && sel.kind === "a" && sel.id === a.id, dimmed = (fam.size && !fam.has(a.id)) || (nestedOnly && !isNestedFam(s.id, a.id));
      const e = el("rect", { x: x0, y: by, width: w, height: ROW, rx: 3, fill: colorOf(a.type), class: "ag" + (dimmed ? " dim" : ""), "data-s": s.si, "data-a": s.agents.indexOf(a), "data-focus": "a" }, plot);
      if (a.depth >= 2) { e.setAttribute("stroke", WARN); e.setAttribute("stroke-width", "1.2"); }
      if (isSel) { e.setAttribute("stroke", INK); e.setAttribute("stroke-width", "2"); }
      const visW = Math.min(x1, G + PW) - Math.max(x0, G), label = `${spanName(s, a)} · ${fM(a.tokM)}`, mid = spanName(s, a), short = fM(a.tokM);
      const kids = DETAIL[s.id]?.agents[a.id]?.children?.length || 0, nw = String(kids).length * 5.8, pw = 8 + 3.5 + nw, bw = kids && visW >= pw + 10 ? pw + 10 : 0;
      const fit = (str) => str.length * 5.6 + 10 + bw <= visW;
      const room = Math.floor((visW - 10 - bw) / 5.6), cut = room - short.length - 4;
      const lt = fit(label) ? label : cut >= 6 ? `${mid.slice(0, cut)}… · ${short}` : fit(short) ? short : "";
      if (lt) txt(lt, { x: Math.max(x0, G) + 5, y: by + 9.5, style: "fill:oklch(15% 0.01 270);font-size:9.5px;font-weight:600;pointer-events:none" + (dimmed ? ";opacity:.15" : "") }, plot);
      if (bw) { const ex = Math.min(x1, G + PW) - 4, cy = by + ROW / 2, ix = ex - nw - 3.5 - 8, ink = "oklch(15% 0.01 270)", g = el("g", { style: "pointer-events:none" + (dimmed ? ";opacity:.15" : "") }, plot); const br = el("g", { stroke: ink, "stroke-width": 1.1, fill: "none", "stroke-linecap": "round" }, g); [[1.6, -2.6], [1.6, 2.8], [6.2, -2.6]].forEach(([dx, dy]) => el("circle", { cx: ix + dx, cy: cy + dy, r: 1.2 }, br)); el("path", { d: `M${ix + 1.6} ${cy - 1.4} V${cy + 1.6} M${ix + 6.2} ${cy - 1.4} Q${ix + 6.2} ${cy + 0.8} ${ix + 1.6} ${cy + 1.4}` }, br); txt(String(kids), { x: ex, y: by + 9.5, "text-anchor": "end", style: `fill:${ink};font-size:9.5px;font-weight:600` }, g); }
    });
  });

  lanes.forEach(({ s }) => { const S = DETAIL[s.id]; if (!S) return;
    for (const [id, a] of Object.entries(S.agents)) {
      if (!a.parent || a.parent === "main") continue;
      const c = pos.get(id), p = pos.get(a.parent); if (!c || !p) continue;
      const lit = !fam.size || fam.has(id), px = Math.max(p.x0 + 3, Math.min(c.x0, p.x1 - 3)), py = p.y + ROW, cyy = c.y + ROW / 2;
      el("path", { d: `M${px} ${py} L${px} ${cyy - 3} Q${px} ${cyy} ${px + 3} ${cyy} L${c.x0} ${cyy}`, fill: "none", stroke: WARN, "stroke-width": lit && fam.size ? 1.4 : 1, opacity: lit ? (fam.size ? 0.95 : 0.5) : 0.08, style: "pointer-events:none" }, plot);
    } });
  el("line", { id: "xh", x1: 0, x2: 0, y1: AX - 6, y2: H, stroke: "oklch(80% 0.01 270 / .5)", style: "display:none;pointer-events:none" }, fg);
  txt("", { id: "xt", x: 0, y: AX + 4, style: "display:none;fill:var(--c-ink);font-weight:600" }, fg);
  syncPresets();
  if (typeof syncLegend === "function") { syncLegend(); syncTime(); }
}

let raf = 0;
function animate() {
  if (raf) return;
  const step = () => {
    let done = true;
    if (!dragging && Math.abs(vel) > 0.05) {
      const dt = (vel / PW) * (target[1] - target[0]);
      target = clamp([target[0] - dt, target[1] - dt]); vel *= 0.92; done = false;
    } else if (!dragging) vel = 0;
    const k = 0.22;
    dom = [dom[0] + (target[0] - dom[0]) * k, dom[1] + (target[1] - dom[1]) * k];
    if (Math.abs(dom[0] - target[0]) + Math.abs(dom[1] - target[1]) > (target[1] - target[0]) * 0.0005) done = false; else dom = target.slice();
    render();
    raf = done ? 0 : requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
}
const go = (d) => { target = clamp(d); animate(); };
const zoomAt = (t, f) => go([t - (t - target[0]) * f, t + (target[1] - t) * f]);
const focus = (a, b) => { const pad = Math.max((b - a) * 0.15, 60e3); go([a - pad, b + pad]); };

const scrollMode = "page";
let dragging = false, dragX = 0, lastX = 0, lastT = 0, vel = 0, moved = 0;
svg.addEventListener("wheel", (ev) => {
  const r = svg.getBoundingClientRect(), px = ev.clientX - r.left;
  if (px < G - 8 || px > G + PW + 2) return;
  const horiz = Math.abs(ev.deltaX) > Math.abs(ev.deltaY), zoomKey = ev.ctrlKey || ev.metaKey || ev.altKey;
  if (scrollMode === "page" && !horiz && !zoomKey) return;
  ev.preventDefault();
  if (px < G - 8 || px > G + PW + 2) return;
  if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) { const dt = (ev.deltaX / PW) * (target[1] - target[0]); go([target[0] + dt, target[1] + dt]); return; }
  const f = Math.exp(ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0018));
  zoomAt(px < G ? (target[0] + target[1]) / 2 : tAt(px), f);
}, { passive: false });
svg.addEventListener("pointerdown", (ev) => {
  if (ev.button !== 0) return;
  { const r = svg.getBoundingClientRect(), px = ev.clientX - r.left; if (px < G - 8 && !(ev.target.dataset && ev.target.dataset.s != null)) return; if (px > G + PW + 2) return; }
  dragging = true; moved = 0; dragX = lastX = ev.clientX; lastT = performance.now(); vel = 0;
  svg.setPointerCapture(ev.pointerId); svg.classList.add("grabbing"); card.hidden = true;
});
svg.addEventListener("pointermove", (ev) => {
  if (!dragging) return hover(ev);
  const dx = ev.clientX - lastX, now = performance.now();
  moved += Math.abs(dx);
  if (moved < 4) return;
  const dt = (dx / PW) * (target[1] - target[0]);
  target = clamp([target[0] - dt, target[1] - dt]); dom = target.slice(); render();
  vel = 0.8 * vel + 0.2 * (dx / Math.max(1, now - lastT)) * 16;
  lastX = ev.clientX; lastT = now;
});
svg.addEventListener("pointerup", (ev) => {
  dragging = false; svg.classList.remove("grabbing");
  if (performance.now() - lastT > 80) vel = 0;
  if (moved < 4) {
    vel = 0;
    const t = document.elementFromPoint(ev.clientX, ev.clientY), ds = t && t.dataset;
    if (ds && ds.bin != null) { const b = BINS[+ds.bin]; if (b) Promise.resolve(b.ag === "main" ? selectSession(b.si) : selectAgent(b.si, b.ag)).then(() => requestAnimationFrame(() => revealItem(b.list[0]))); }
    else if (ds && ds.focus === "a") selectAgent(+ds.s, D.sessions[+ds.s].agents[+ds.a].id);
    else if (ds && ds.focus === "s") selectSession(+ds.s);
    else closeDrawer();
  } else animate();
});
let smartPrev = null;
svg.addEventListener("dblclick", (ev) => {
  if (smartPrev) { go(smartPrev); smartPrev = null; return; }
  const r = svg.getBoundingClientRect(), px = ev.clientX - r.left, ds = ev.target.dataset || {};
  smartPrev = target.slice();
  if (ds.focus === "a") { const a = D.sessions[+ds.s].agents[+ds.a]; focus(a.start, a.end); return; }
  if (ds.b != null || ds.sb) { const t0 = D.from + (ds.sb ? Math.floor((tAt(px) - D.from) / B) : +ds.b) * B; focus(t0, t0 + B); return; }
  zoomAt(px < G ? (target[0] + target[1]) / 2 : tAt(px), 0.25);
});
svg.addEventListener("mouseleave", () => { card.hidden = true; ["xh", "xt"].forEach((id) => { const e = document.getElementById(id); if (e) e.style.display = "none"; }); });

function hover(ev) {
  const r = svg.getBoundingClientRect(), px = ev.clientX - r.left, xh = document.getElementById("xh"), xt = document.getElementById("xt");
  if (px >= G && px <= G + PW) { xh.setAttribute("x1", px); xh.setAttribute("x2", px); xh.style.display = ""; xt.textContent = when(tAt(px)); xt.setAttribute("x", Math.min(px + 5, G + PW - 90)); xt.style.display = ""; }
  else { xh.style.display = "none"; xt.style.display = "none"; }
  const t = ev.target;
  if (t.dataset && t.dataset.bin != null && BINS[+t.dataset.bin]) { card.innerHTML = binCard(BINS[+t.dataset.bin]); place(ev); return; }
  const s = t.dataset && t.dataset.s != null ? D.sessions[+t.dataset.s] : null;
  svg.querySelectorAll(".ag.hl").forEach((e) => e.classList.remove("hl"));
  if (s && t.dataset.a != null) { t.classList.add("hl"); card.innerHTML = agentCard(s, s.agents[+t.dataset.a]) + `<div class="ft">Click to open its trace</div>`; place(ev); }
  else if (s) { card.innerHTML = sessionCard(s, t.dataset.sb ? Math.floor((tAt(px) - D.from) / B) : t.dataset.b != null ? +t.dataset.b : null) + `<div class="ft">Click for session details</div>`; place(ev); }
  else card.hidden = true;
}

let mDrag = null;
mini.addEventListener("pointerdown", (ev) => {
  const r = mini.getBoundingClientRect(), px = ev.clientX - r.left, kind = ev.target.dataset.m || "brush";
  mDrag = { kind, px, start: target.slice() }; mini.setPointerCapture(ev.pointerId); ev.preventDefault();
});
mini.addEventListener("pointermove", (ev) => {
  if (!mDrag) return;
  const r = mini.getBoundingClientRect(), px = Math.max(G, Math.min(G + PW, ev.clientX - r.left)), dt = mtAt(px) - mtAt(mDrag.px);
  if (mDrag.kind === "win") { target = clamp([mDrag.start[0] + dt, mDrag.start[1] + dt]); dom = target.slice(); render(); }
  else if (mDrag.kind === "l") { target = clamp([Math.min(mtAt(px), mDrag.start[1] - MIN_SPAN), mDrag.start[1]]); dom = target.slice(); render(); }
  else if (mDrag.kind === "r") { target = clamp([mDrag.start[0], Math.max(mtAt(px), mDrag.start[0] + MIN_SPAN)]); dom = target.slice(); render(); }
  else { const br = document.getElementById("mbrush"), a = Math.min(px, mDrag.px), b = Math.max(px, mDrag.px); br.setAttribute("x", a); br.setAttribute("width", b - a); br.style.display = ""; }
});
mini.addEventListener("pointerup", (ev) => {
  if (!mDrag) return;
  const r = mini.getBoundingClientRect(), px = Math.max(G, Math.min(G + PW, ev.clientX - r.left));
  if (mDrag.kind === "brush") {
    if (Math.abs(px - mDrag.px) > 5) go([mtAt(Math.min(px, mDrag.px)), mtAt(Math.max(px, mDrag.px))]);
    else { const c = mtAt(px), h = (target[1] - target[0]) / 2; go([c - h, c + h]); }
  }
  mDrag = null;
});
mini.addEventListener("dblclick", () => go(FULL));
mini.addEventListener("wheel", (ev) => { ev.preventDefault(); const r = mini.getBoundingClientRect(); zoomAt(mtAt(ev.clientX - r.left), Math.exp(ev.deltaY * 0.0018)); }, { passive: false });

wrap.tabIndex = 0;
wrap.addEventListener("keydown", (ev) => {
  const span = target[1] - target[0], mid = (target[0] + target[1]) / 2;
  const act = { "=": () => zoomAt(mid, 0.6), "+": () => zoomAt(mid, 0.6), "-": () => zoomAt(mid, 1 / 0.6), "0": () => go(FULL), Escape: () => backOut(),
    ArrowLeft: () => go([target[0] - span * 0.2, target[1] - span * 0.2]), ArrowRight: () => go([target[0] + span * 0.2, target[1] + span * 0.2]) }[ev.key];
  if (act) { ev.preventDefault(); act(); }
});

const [S0x, S1x] = D.sessions;
const PRESETS = [
  ["Busiest 2h", BUSY],
  ["All", FULL],
  ["Side by side", [overlap.a - 3600e3, overlap.b + 1800e3]],
  [`Fan-out, ${when(S0x.fan.at)}`, [S0x.fan.at - 20 * 60e3, S0x.fan.at + 40 * 60e3]],
];
const ctl = document.getElementById("tl-ctl");
const btn = (label, title, fn, cls) => { const b = document.createElement("button"); b.textContent = label; b.title = title; b.onclick = fn; if (cls) b.className = cls; ctl.appendChild(b); return b; };
btn("−", "Zoom out (−)", () => zoomAt((target[0] + target[1]) / 2, 1 / 0.6), "ic");
btn("+", "Zoom in (+)", () => zoomAt((target[0] + target[1]) / 2, 0.6), "ic");
const sep = document.createElement("span"); sep.className = "sep"; ctl.appendChild(sep);
const NOW = FULL[1], MIN = 60e3, HOUR = 3600e3, DAY = 864e5;
const dayStart = (t) => { const d = et(t); return t - ((d.getUTCHours() * 60 + d.getUTCMinutes()) * 60 + d.getUTCSeconds()) * 1000 - d.getUTCMilliseconds(); };
const REL = [["30m", 30 * MIN], ["1h", HOUR], ["4h", 4 * HOUR], ["8h", 8 * HOUR], ["1d", DAY], ["2d", 2 * DAY], ["1w", 7 * DAY]];
const relLabel = (k) => `Past ${k.replace(/m$/, " minutes").replace(/^1h$/, "1 hour").replace(/h$/, " hours").replace(/^1d$/, "1 day").replace(/d$/, " days").replace(/^1w$/, "1 week")}`;
const NAMED = () => { const t0 = dayStart(NOW), mon = t0 - ((et(NOW).getUTCDay() + 6) % 7) * DAY; return [["Today", [t0, NOW]], ["Yesterday", [t0 - DAY, t0]], ["This week", [mon, NOW]], ...PRESETS.map(([n, r]) => [n === "All" ? "All data" : n, r])]; };
let live = false, relKey = null;
const ICON_CAL = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3" width="12" height="11" rx="2"/><path d="M2 6.5h12M5.5 1.8v2.6M10.5 1.8v2.6"/></svg>';
const chev = (d) => `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d === "l" ? "M10 3.5L5.5 8 10 12.5" : d === "r" ? "M6 3.5L10.5 8 6 12.5" : "M4 6l4 4 4-4"}"/></svg>`;
const picker = document.createElement("span"); picker.className = "tpk-wrap";
picker.innerHTML = `<button class="lv" data-tp="live"><i></i><span>Live</span></button><button class="tp" data-tp="open" aria-haspopup="true">${ICON_CAL}<span class="tpk"></span><span class="tpr"></span>${chev("d")}</button><span class="tnav"><button data-tp="prev" title="One window earlier">${chev("l")}</button><button data-tp="next" title="One window later">${chev("r")}</button></span>
<div class="tpm" hidden><input class="tpin" aria-label="Time range" placeholder="Type a range"><span class="tph">Type 3h, 45m, 2d, yesterday, or Nov 12 9am - 5pm. Enter to apply.</span>
<div class="tpcols"><div>${REL.map(([k]) => `<div class="tpi" data-rel="${k}"><b>${k}</b>${relLabel(k)}</div>`).join("")}</div><div class="tpnamed"></div></div></div>`;
ctl.appendChild(picker);
const pm = picker.querySelector(".tpm"), pin = picker.querySelector(".tpin");
const fmtSpan = (ms) => { const m = Math.round(ms / MIN); return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}` : `${Math.floor(m / 1440)}d${Math.round((m % 1440) / 60) ? ` ${Math.round((m % 1440) / 60)}h` : ""}`; };
function setRel(k, keepLive) { const ms = REL.find((r) => r[0] === k)[1]; relKey = k; live = !!keepLive; go([NOW - ms, NOW]); }
function parseRange(text) {
  const t = text.trim().toLowerCase(); if (!t) return null;
  const rel = t.match(/^(?:past\s+|last\s+)?(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|wk|weeks?)$/);
  if (rel) { const n = +rel[1], u = rel[2][0]; return [NOW - n * { m: MIN, h: HOUR, d: DAY, w: 7 * DAY }[u], NOW]; }
  const named = NAMED().find(([n]) => n.toLowerCase() === t); if (named) return named[1];
  const yr = et(NOW).getUTCFullYear(), parts = t.split(/\s+(?:-|–|to)\s+/);
  const at = (s, base) => { const m = s.match(/^(?:([a-z]{3})\w*\s+(\d{1,2})\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/); if (!m) return null;
    const mon = m[1] ? ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[1]) : null; if (mon === -1) return null;
    const bd = et(base); let h = +m[3] % 12; if (m[5] === "pm") h += 12; if (!m[5] && +m[3] >= 13) h = +m[3];
    const day = Date.UTC(yr, mon ?? bd.getUTCMonth(), m[2] ? +m[2] : bd.getUTCDate(), h, m[4] ? +m[4] : 0);
    return day - (et(day).getTime() - day); };
  if (parts.length === 2) { const a = at(parts[0], NOW); const b = a != null ? at(parts[1], a) : null; if (a != null && b != null && b > a) return [a, b]; }
  return null;
}
function apply(r) { relKey = null; live = false; go(r); closeMenu(); }
function closeMenu() { pm.hidden = true; picker.querySelector(".tp").classList.remove("open"); }
picker.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-tp],[data-rel],[data-named]"); if (!b) return;
  if (b.dataset.rel) { setRel(b.dataset.rel, live); return closeMenu(); }
  if (b.dataset.named) return apply(NAMED()[+b.dataset.named][1]);
  const span = target[1] - target[0];
  if (b.dataset.tp === "open") { const open = pm.hidden; pm.hidden = !open; b.classList.toggle("open", open); if (open) { picker.querySelector(".tpnamed").innerHTML = NAMED().map(([n, r], i) => `<div class="tpi" data-named="${i}"><b>${esc(n.replace(/, .*/, ""))}</b>${esc(range(r[0], r[1]))}</div>`).join(""); pin.value = ""; pin.focus(); } }
  if (b.dataset.tp === "live") { live = !live; if (live) { relKey = REL.find(([, ms]) => Math.abs(ms - span) < MIN)?.[0] ?? relKey; go([NOW - span, NOW]); } else syncPresets(); }
  if (b.dataset.tp === "prev") { live = false; go([target[0] - span, target[1] - span]); }
  if (b.dataset.tp === "next") { const e = Math.min(NOW, target[1] + span); go([e - span, e]); }
});
pin.addEventListener("keydown", (ev) => { ev.stopPropagation(); if (ev.key === "Escape") return closeMenu(); if (ev.key !== "Enter") return; const r = parseRange(pin.value); if (r) apply(r); else picker.querySelector(".tph").textContent = `Couldn't read "${pin.value}". Try 3h, 2d, yesterday, or Nov 12 9am - 5pm.`; });
document.addEventListener("pointerdown", (ev) => { if (!pm.hidden && !picker.contains(ev.target)) closeMenu(); });
setInterval(() => { if (live) go([NOW - (target[1] - target[0]), NOW]); }, 30_000);
const hint = document.createElement("span"); hint.className = "hint"; const HINTS = { page: "Double-click to smart-zoom, again to go back · pinch or ⌘-scroll to zoom · drag to pan · click a bar for its trace", zoom: "Scroll to zoom · drag to pan · click a bar for its trace · page scrolls at the edges ⇕" };
hint.textContent = HINTS[scrollMode]; ctl.appendChild(hint);
let PROJ = null;
const projOn = (s) => !PROJ || PROJ.has(s.project);
const PROJECTS = [...new Set(D.sessions.map((s) => s.project))];
const projTok = (p) => { const i0 = Math.floor((target[0] - D.from) / B), i1 = Math.ceil((target[1] - D.from) / B); return D.sessions.filter((s) => s.project === p).reduce((n, s) => n + s.bucketsM.slice(Math.max(0, i0), Math.max(0, i1)).reduce((a, v) => a + v, 0), 0); };
const ICON_PROJ_F = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M1.8 4.2c0-.8.6-1.4 1.4-1.4h3l1.5 1.6h5.1c.8 0 1.4.6 1.4 1.4v6c0 .8-.6 1.4-1.4 1.4H3.2c-.8 0-1.4-.6-1.4-1.4z"/></svg>';
const pf = document.createElement("span"); pf.className = "pf-wrap";
pf.innerHTML = `<button class="pfb" data-pf="open">${ICON_PROJ_F}<span class="pfl"></span><svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg></button><div class="pfm" hidden></div>`;
ctl.insertBefore(pf, picker.nextSibling);
const pfm = pf.querySelector(".pfm");
const pfLabel = () => { pf.querySelector(".pfl").textContent = !PROJ ? "All projects" : PROJ.size === 1 ? [...PROJ][0] : `${PROJ.size} projects`; pf.querySelector(".pfb").classList.toggle("on", !!PROJ); };
function drawPfMenu() {
  const all = PROJECTS.map((p) => [p, projTok(p)]).sort((a, b) => b[1] - a[1]), rows = all.filter(([p, t]) => t > 0 || PROJ?.has(p)), quiet = all.length - rows.length;
  pfm.innerHTML = `<div class="pfi all" data-pall><span class="ck${!PROJ ? " on" : ""}"></span><b>All projects</b><em>${fM(rows.reduce((n, r) => n + r[1], 0))}</em></div>` + rows.map(([p, t]) => `<div class="pfi" data-p="${esc(p)}"><span class="ck${!PROJ || PROJ.has(p) ? " on" : ""}"></span><span class="pn">${esc(p)}</span><button class="only" data-only="${esc(p)}">only</button><em>${t ? fM(t) : "—"}</em></div>`).join("") + `<div class="pfh">Tokens in the current window${quiet ? `. ${quiet} quiet ${quiet === 1 ? "project" : "projects"} hidden` : ""}. Click to add or remove; "only" shows just that one.</div>`;
}
function setProj(next) { PROJ = next && next.size && next.size < PROJECTS.length ? next : null; if (sel && !projOn(D.sessions[sel.si])) closeDrawer(); pfLabel(); drawPfMenu(); render(); }
pf.addEventListener("click", (ev) => {
  const o = ev.target.closest("[data-only]"), a = ev.target.closest("[data-pall]"), p = ev.target.closest("[data-p]"), b = ev.target.closest("[data-pf]");
  if (o) { ev.stopPropagation(); return setProj(new Set([o.dataset.only])); }
  if (a) return setProj(null);
  if (p) { const n = new Set(PROJ ?? PROJECTS); n.has(p.dataset.p) ? n.delete(p.dataset.p) : n.add(p.dataset.p); return setProj(n.size ? n : null); }
  if (b) { const open = pfm.hidden; pfm.hidden = !open; b.classList.toggle("open", open); if (open) drawPfMenu(); }
});
document.addEventListener("pointerdown", (ev) => { if (!pfm.hidden && !pf.contains(ev.target)) { pfm.hidden = true; pf.querySelector(".pfb").classList.remove("open"); } });
document.querySelectorAll("[data-nav]").forEach((n) => n.addEventListener("click", () => {
  const v = n.dataset.nav; if (v !== "timeline" && v !== "projects") return;
  document.querySelectorAll("[data-nav]").forEach((x) => x.classList.toggle("on", x === n));
  document.getElementById("hd-all").hidden = v !== "timeline"; document.getElementById("hd-proj").hidden = v !== "projects";
  setProj(v === "projects" ? new Set(["agent-skills"]) : null);
}));
pfLabel();
function syncPresets() {
  if (!picker) return;
  const span = target[1] - target[0], atNow = Math.abs(target[1] - NOW) < MIN;
  if (live && !atNow) live = false;
  if (relKey && !(atNow && Math.abs(REL.find((r) => r[0] === relKey)[1] - span) < MIN)) relKey = null;
  const named = NAMED().find(([, r]) => Math.abs(r[0] - target[0]) < MIN && Math.abs(r[1] - target[1]) < MIN);
  picker.querySelector(".tpk").textContent = relKey || (named ? named[0].replace(/, .*/, "") : fmtSpan(span));
  picker.querySelector(".tpr").textContent = range(target[0], target[1]);
  picker.querySelector(".lv").classList.toggle("on", live);
  picker.querySelector(".lv").title = live ? `Live: the window ends at now and refreshes every 30 s. Now is ${when(NOW)}, the end of the sample data.` : "Click to follow now";
  picker.querySelector('[data-tp="next"]').disabled = live || atNow;
  picker.querySelectorAll("[data-rel]").forEach((x) => x.classList.toggle("sel", x.dataset.rel === relKey));
}

const leg = document.getElementById("tl-leg");
function drawLegend() {
  leg.innerHTML = "";
  const named = types.filter(([t]) => COLOR[t] !== GRAY), rest = types.filter(([t]) => COLOR[t] === GRAY);
  named.forEach(([t, n]) => { const s = document.createElement("span"); s.className = only && only !== t ? "off" : ""; s.innerHTML = `<i style="background:${COLOR[t]}"></i>${esc(t)} <em>${n}</em>`; s.onclick = () => { only = only === t ? null : t; drawLegend(); render(); }; leg.appendChild(s); });
  if (rest.length) { const s = document.createElement("span"); s.title = rest.map(([t, n]) => `${t} ${n}`).join(", "); s.innerHTML = `<i style="background:${GRAY}"></i>${rest.length} other types <em>${rest.reduce((x, [, n]) => x + n, 0)}</em>`; leg.appendChild(s); }
  const k = document.createElement("span"); k.className = nestedOnly ? "" : ""; k.title = "Highlight subagents started by another subagent, and their parents"; k.innerHTML = `<i style="background:transparent;outline:1px solid ${WARN}"></i>nested <em>${STATS.nested}</em>${nestedOnly ? " ✓" : ""}`; k.onclick = () => { nestedOnly = !nestedOnly; drawLegend(); render(); }; leg.appendChild(k);
  const h = document.createElement("span"); h.style.cursor = "default"; h.innerHTML = `<i style="background:${INK};opacity:.7"></i>session spend per 15 min, brighter = more`; leg.appendChild(h);
}
document.getElementById("st-pc").textContent = when(STATS.peakConcAt);
document.getElementById("st-pb").textContent = when(STATS.peakBurnAt);
drawLegend(); render();
const TOOL_FAMILY = { Bash: "shell", Agent: "agents", Task: "agents", SendMessage: "agents", TaskStop: "agents", TaskOutput: "agents", Read: "read", Grep: "read", Glob: "read", Edit: "write", Write: "write", MultiEdit: "write", NotebookEdit: "write", Skill: "skill" };
const FAMILY_COLOR = { shell: "#d95926", agents: "#9085e9", read: "#13a5b2", write: "#d55181", skill: "#a29434", other: GRAY };
const FAMILIES = ["shell", "agents", "read", "write", "skill", "other"];
const familyOf = (n) => TOOL_FAMILY[n] || "other";
const toolColor = (n) => FAMILY_COLOR[familyOf(n)];
const toolLabel = (n) => n.replace(/^mcp__([^_]+(?:_[^_]+)*)__/, (m, srv) => srv.replace(/^plugin_/, "") + ": ");
const fK = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "K" : String(n));
const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
let tab = "conv";
var PLOT = "agents", FOCUS = null, FOCUS_PREV = null, BINS = [], LEGC = {}, LEGT = {}, LEGS = {}, LEGTC = {}, HIDDEN_LANES = 0;
let DF = { types: new Set(), tools: new Set(), min: 0, menu: false };
let CF = { hideK: new Set(), hideT: new Set(), min: 0 }, CF_SEL = "";
const cfOn = () => !!(CF.types.size || CF.tools.size || CF.min);

function keepInView(a, b) {
  const span = target[1] - target[0], vis = Math.max(0.3, 1 - (drawer.offsetWidth || 440) / PW), m = span * 0.05;
  const right = target[0] + span * vis;
  if (a >= target[0] + m && Math.min(b, a + span * vis * 0.6) <= right - m) return;
  const c = target[0] + span * vis * 0.5, shift = a + Math.min(b - a, span * vis * 0.6) / 2 - c;
  go([target[0] + shift, target[1] + shift]);
}
const OUTS = {};
async function loadOuts(sid, aid) {
  const k = sid + "-" + aid; if (OUTS[k]) return;
  try { const r = await fetch("/files/out-" + k + ".json", { credentials: "same-origin" }); OUTS[k] = r.ok ? await r.json() : "missing"; } catch { OUTS[k] = "missing"; }
  const ag = aid === "main" ? DETAIL[sid]?.main : DETAIL[sid]?.agents[aid];
  if (Array.isArray(OUTS[k]) && ag) ag.steps.forEach((st, i) => st.tools.forEach((t, j) => { const o = OUTS[k][i]?.[j]; if (o != null) { if (typeof o === "object") { t.o = o.o; t.saved = o.saved; } else t.o = o; } }));
}
async function selectAgent(si, id) { await loadOuts(D.sessions[si].id, id); sel = { kind: "a", si, id }; tab = "conv"; enterFocus(si, id); openDrawer(); }
async function selectSession(si) { await loadOuts(D.sessions[si].id, "main"); exitFocus(); sel = { kind: "s", si }; tab = "conv"; openDrawer(); }
function closeDrawer() { exitFocus(); DF = dfFresh(); CF_SEL = ""; if (!sel) return; sel = null; drawer.classList.remove("open"); setTimeout(() => { if (!sel) drawer.innerHTML = ""; }, 220); render(); }
function openDrawer() { queueMicrotask(() => drawer.querySelectorAll(".bc").forEach(fitCrumbs)); const ck = `${sel.kind}-${sel.si}-${sel.id}`; if (ck !== CF_SEL) { DF = dfFresh(); CF_SEL = ck; } drawer.innerHTML = sel.kind === "a" ? agentDrawer() : sessionDrawer(); drawer.classList.add("open"); drawer.scrollTop = 0; highlight(); render(); }

const ICON_COPY = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.8"/><path d="M10.5 3.2V3a1.5 1.5 0 0 0-1.5-1.5H3A1.5 1.5 0 0 0 1.5 3v6A1.5 1.5 0 0 0 3 10.5h.2"/></svg>';
const ICON_CHECK = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.2 3L13 4.5"/></svg>';
function flashCopied(b, text) {
  const done = (ok) => { b.innerHTML = ok ? ICON_CHECK : ICON_COPY; b.classList.toggle("ok", ok); b.title = ok ? "Copied" : "Copy blocked by the browser"; clearTimeout(b._t); b._t = setTimeout(() => { b.innerHTML = ICON_COPY; b.classList.remove("ok"); b.title = "Copy"; }, 1500); };
  (navigator.clipboard ? navigator.clipboard.writeText(text || "") : Promise.reject()).then(() => done(true), () => done(false));
}
const ICON_SES = '<svg class="bi" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M2.5 4a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 13.5 4v5.5A1.5 1.5 0 0 1 12 11H7l-3 2.5V11a1.5 1.5 0 0 1-1.5-1.5z"/></svg>';
const ICON_AGT = '<svg class="bi" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="4.5" cy="4" r="1.8"/><circle cx="11.5" cy="12" r="1.8"/><path d="M4.5 5.8V9a3 3 0 0 0 3 3h2.2"/></svg>';
const ICON_CHEV = '<svg class="chev" width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5L10.5 8 6 12.5"/></svg>';
const ICON_CLOCK = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="6.2"/><path d="M8 4.6V8l2.3 1.5"/></svg>';
const copyBtn = (label, key) => `<button class="cpi" data-copy="${key}" title="Copy" aria-label="Copy ${key}">${ICON_COPY}</button>`;
const COPY = {};
const md = (t) => { try { return DOMPurify.sanitize(marked.parse(t || "", { gfm: true })); } catch { return `<pre>${esc(t)}</pre>`; } };
const plain = (t) => (t || "").split("\n").map((l) => l.trim()).find((l) => l && !/^```/.test(l))?.replace(/\*\*|__|`|^#+\s*|^>\s*/g, "").replace(/\s+/g, " ") || "";
const isPath = (n) => ["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"].includes(n);
const failTip = (tl) => { const f = classify(tl.o ?? ""); return [f.kind === "blocked" ? `Blocked by ${f.by}` : `Failed (${f.by})`, f.reason].filter(Boolean).join(": "); };
const xIcon = (tl) => (tl.err ? `<span class="xi" title="${esc(failTip(tl))}">✕</span>` : "");
const toolHead = (tl) => `<b style="color:${toolColor(tl.n)}">${esc(toolLabel(tl.n))}</b>${xIcon(tl)}`;
function toolBlock(tl, key) { return toolCard(tl, key); }
const CHARS_PER_TOKEN = 2.8;
function promptEst(d) {
  const s = D.sessions[sel.si], type = s.agents.find((x) => x.id === sel.id)?.type, key = `${s.id} ${type}`;
  const ctx = (x) => x.tok.in + x.tok.cw + x.tok.cr, first = (ag) => ag?.steps.find((x) => x.k === "r" || x.k === "m");
  const fits = (globalThis.__promptFits ??= {});
  if (!(key in fits)) {
    const pts = s.agents.filter((x) => x.type === type).map((x) => DETAIL[s.id]?.agents[x.id]).filter((ag) => ag?.prompt && !/\[Cut to the first/.test(ag.prompt) && first(ag)).map((ag) => [ag.prompt.length, ctx(first(ag))]);
    fits[key] = null;
    if (pts.length >= 6) {
      const n = pts.length, mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n;
      const sxx = pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0), c = pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / sxx, K = my - c * mx;
      const sse = pts.reduce((a, p) => a + (p[1] - K - c * p[0]) ** 2, 0), r2 = 1 - sse / pts.reduce((a, p) => a + (p[1] - my) ** 2, 0);
      if (c > 0 && r2 >= 0.9) fits[key] = { K, n, type, sd: Math.round(Math.sqrt(sse / n)) };
    }
  }
  const f = fits[key], st = first(d);
  return f && st && ctx(st) > f.K ? { v: Math.round(ctx(st) - f.K), n: f.n, type: f.type, sd: f.sd } : null;
}
const MSGS = {};
function msgBody(text, k) {
  const key = `${sel.id}-${k}`; MSGS[key] = text || "";
  return `<div class="st-body msgw"><div class="msgc"><button class="cpi mcp" data-msgcopy="${key}" title="Copy" aria-label="Copy message">${ICON_COPY}</button><div class="mb md">${md(text)}</div><button class="mall" data-msgall>Show all</button></div></div>`;
}
function bookend(tagText, label, dir, text, t, tokHtml, k) {
  const key = `${sel.id}-${k}`; MSGS[key] = text || "";
  return `<div class="bk bk-${dir}"><div class="bk-h"><span class="st-t">${t}</span><span class="tag ${dir === "out" ? "tg-msg" : "tg-in"}">${tagText}</span><b>${label}</b>${tokHtml}<span class="r"><button class="cpi" data-msgcopy="${key}" title="Copy" aria-label="Copy ${label.toLowerCase()}">${ICON_COPY}</button></span></div><div class="msgc bkc"><div class="mb md">${md(text)}</div><button class="mall" data-msgall>Show all</button></div></div>`;
}
const fitMsg = () => drawer.querySelectorAll(".msgc").forEach((c) => { const b = c.querySelector(".mb"); c.classList.toggle("over", c.classList.contains("full") || b.scrollHeight > b.clientHeight + 2); });
drawer.addEventListener("toggle", fitMsg, true);
drawer.addEventListener("click", (ev) => {
  const a = ev.target.closest("[data-msgall]"), c = ev.target.closest("[data-msgcopy]"); if (!a && !c) return;
  ev.preventDefault(); ev.stopPropagation();
  if (c) return flashCopied(c, MSGS[c.dataset.msgcopy]);
  const card = a.closest(".msgc"), full = card.classList.toggle("full"); a.textContent = full ? "Show less" : "Show all";
  if (!full) card.scrollIntoView({ block: "nearest" });
}, true);
const setStick = () => { const h = drawer.querySelector(".dr-hd"), t = drawer.querySelector(".dr-tabs"); if (h) drawer.style.setProperty("--hd", `${h.offsetHeight}px`); if (t) drawer.style.setProperty("--stick", `${Math.round(t.getBoundingClientRect().bottom - drawer.getBoundingClientRect().top - drawer.clientTop)}px`); };
drawer.addEventListener("scroll", setStick, { passive: true });
const KIND_L = () => ({ in: "Prompts", msg: "Replies", tool: "Tool calls", note: "Subagent reports", cmp: "Compactions" });
function traceRows(d, t0, t1) {
  if (d.isMain) d.steps.forEach((st, i) => { if (i && st.k === "i" && st.t < d.steps[i - 1].t && /^This session is being continued from a previous conversation/.test(st.text)) st.t = d.steps[i - 1].t; });
  const M = !!d.isMain, tm = (t) => (M ? shortClock(t) : mmss(t - t0)), IN = M ? "You → Claude" : "Parent → agent", OUTL = M ? "Claude → you" : "Agent → parent";
  const span = t1 - t0, last = d.steps.map((x) => x.k).lastIndexOf("m");
  let round = 1;
  const ctxOf = (x) => x.tok.in + x.tok.cw + x.tok.cr;
  const isWork = (x) => x.k === "r" || x.k === "m";
  d.steps.forEach((st, i) => {
    if (st.k !== "r" || !st.tools.length) return;
    const n = d.steps.slice(i + 1).find(isWork), res = n ? ctxOf(n) - ctxOf(st) - st.tok.out : 0;
    if (res <= 0) return;
    const sum = st.tools.reduce((a, t) => a + (t.oc || 0), 0);
    st.tools.forEach((t) => { t.tk = Math.round(res * (sum ? (t.oc || 0) / sum : 1 / st.tools.length)); t.tkSplit = st.tools.length > 1; });
  });
  const added = d.steps.map((st, i) => {
    if (!isWork(st)) return null;
    const nx = d.steps.slice(i + 1).find(isWork);
    return nx && st.k !== "m" ? ctxOf(nx) - ctxOf(st) : st.tok.out;
  });
  const tkCls = (v) => (v >= 10000 ? " tk-big" : v >= 3000 ? " tk-mid" : "");
  const addCell = (i) => { const v = added[i]; if (v == null || v < 0) return `<span class="st-tok">—</span>`; return `<span class="st-tok${tkCls(v)}" title="Tokens this step added to the conversation: what the model wrote plus the tool output it got back">+${fK(v)}</span>`; };
  const estTok = (text) => `<span class="st-tok mute" title="Estimated from the text length at 2.8 characters per token">≈${fK(Math.round((text || "").length / CHARS_PER_TOKEN))}</span>`;
  const promptTok = (d) => { const e = promptEst(d); return e ? `<span class="st-tok mute" title="Estimated: this agent's first context minus the startup cost shared by ${e.n} ${e.type} subagents in this session (usually within ±${e.sd} tokens)">≈${fK(e.v)}</span>` : estTok(d.prompt); };
  const inVal = (i, text) => {
    const p = d.steps.slice(0, i).reverse().find(isWork), n = d.steps.slice(i + 1).find(isWork);
    return p?.k === "m" && n ? ctxOf(n) - ctxOf(p) - p.tok.out : -1;
  };
  const inTok = (i, text) => { const v = inVal(i, text); return v > 0 ? `<span class="st-tok" title="Tokens this message added to the conversation, from the API's usage numbers">+${fK(v)}</span>` : estTok(text); };
  const barOf = (st, i, bg) => {
    const nx = d.steps.slice(i + 1).find(isWork)?.t ?? t1;
    const l = (d.amap ? d.amap(st.t) : (st.t - t0) / span) * 100, w = Math.max(0.6, (d.amap ? d.amap(nx) - d.amap(st.t) : (nx - st.t) / span) * 100);
    return `<span class="st-bar"><i style="left:${l.toFixed(2)}%;width:${Math.min(w, 100 - l).toFixed(2)}%;background:${bg}"></i></span>`;
  };
  const subLink = (tl) => (tl.ag ? `<div class="note-open"><a class="lnk" data-ag="${tl.ag}">Open subagent: ${esc(DETAIL[D.sessions[sel.si].id]?.agents[tl.ag]?.description || tl.ag)}</a></div>` : "");
  const FL = fOn(CF) || fOn(DF), items = [], tc = {}, kc = {};
  let CUR = "p";
  const hdr = (label) => items.push({ k: "hdr", h: `<div class="round">${label}</div>` });
  const add = (k, h, v, tool, j) => { items.push({ k, h: h.replace(/^<details /, `<details data-st="${CUR}"${j != null ? ` data-tj="${j}"` : ""} `), v, tool }); };
  if (!M || d.prompt) hdr(M ? "Prompt 1" : "Round 1");
  if (d.prompt) add("in", `<details class="st st-in"${FL ? "" : " open"}><summary><span class="st-t">${M ? tm(t0) : "+0:00"}</span><span class="st-bar"><i style="left:0;width:0.6%;background:transparent"></i></span>${M ? estTok(d.prompt) : promptTok(d)}<span class="st-sum"><span class="tag tg-in">${IN}</span>${esc(plain(d.prompt))}</span></summary>${msgBody(d.prompt, "p")}</details>`, d.prompt.length / CHARS_PER_TOKEN);
  let prompt = d.prompt ? 1 : 0;
  d.steps.forEach((st, i) => {
    CUR = i;
    if (st.k === "s") return;
    if (st.k === "i") {
      const iv = inVal(i, st.text), v = iv > 0 ? iv : (st.text || "").length / CHARS_PER_TOKEN;
      const sum = (tag, body) => `<summary><span class="st-t">${tm(st.t)}</span>${barOf(st, i, "transparent")}${inTok(i, st.text)}<span class="st-sum">${tag}${body}</span></summary>`;
      if (M) {
        const tn = st.text.match(/^<task-notification>[\s\S]*?<task-id>(\w+)<\/task-id>[\s\S]*?<summary>([\s\S]*?)<\/summary>(?:[\s\S]*?<result>([\s\S]*?)(?:<\/result>|$))?/);
        if (tn) { const id = tn[1].slice(0, 8), c = colorOf(D.sessions[sel.si].agents.find((x) => x.id === id)?.type); return add("note", `<details class="st st-note">${sum(`<span class="tag tg-msg">Subagent → Claude</span><i class="sdot" style="background:${c}"></i>`, esc(tn[2].replace(/^Agent "(.*)" (finished|failed|stopped)$/, "$1 · $2")))}<div class="note-open"><a class="lnk" data-ag="${id}">Open this subagent</a></div>${msgBody(tn[3] || "(no result text)", i)}</details>`, v); }
        if (/^This session is being continued from a previous conversation/.test(st.text)) return add("cmp", `<details class="st st-cmp">${sum('<span class="tag tg-in">Compacted</span>', "Context was summarized and the conversation continued")}${msgBody(st.text, i)}</details>`, v);
        prompt++; hdr(`Prompt ${prompt}`);
      } else { round++; hdr(`Round ${round}`); }
      return add("in", `<details class="st st-in">${sum(`<span class="tag tg-in">${IN}</span>`, esc(plain(st.text)))}${msgBody(st.text, i)}</details>`, v);
    }
    if (st.k === "m") return add("msg", `<details class="st st-msg"${i === last && !FL ? " open" : ""}><summary><span class="st-t">${tm(st.t)}</span>${barOf(st, i, INK)}${addCell(i)}<span class="st-sum"><span class="tag tg-msg">${OUTL}</span>${esc(plain(st.text))}</span></summary>${msgBody(st.text, i)}</details>`, added[i] ?? 0);
    if (st.k !== "r" || !st.tools.length) return;
    st.tools.forEach((tl) => (tc[tl.n] = (tc[tl.n] || 0) + 1));
    const key = (j) => `${sel.si}-${sel.id}-${i}-${j}`, n = st.tools.length;
    if (FL) return st.tools.forEach((tl, j) => {
      const v = n === 1 ? added[i] ?? 0 : tl.tk ?? Math.round((tl.oc || 0) / CHARS_PER_TOKEN);
      const cell = n === 1 ? addCell(i) : `<span class="st-tok${tkCls(v)}" title="This call's share of what its parallel group added, split by output size">≈${fK(v)}</span>`;
      const par = n > 1 ? ` <span class="par" title="One of ${n} calls that ran at the same time from one reply. While filtering, each call gets its own row.">⫴ ${j + 1} of ${n}</span>` : "";
      add("tool", `<details class="st${tl.err ? " st-bad" : ""}"><summary><span class="st-t">${tm(st.t)}</span>${barOf(st, i, toolColor(tl.n))}${cell}<span class="st-sum">${toolHead(tl)} ${esc(tl.s)}${par}</span></summary><div class="st-body">${subLink(tl)}${toolBlock(tl, key(j))}</div></details>`, v, tl.n, j);
    });
    const kid = st.tools.some((tl) => tl.n === "Agent" || tl.n === "Task"), one = n === 1;
    const groups = Object.entries(st.tools.reduce((m, tl) => ((m[tl.n] = (m[tl.n] || 0) + 1), m), {}));
    const anyErr = st.tools.some((tl) => tl.err);
    const sum = one ? `${toolHead(st.tools[0])} ${esc(st.tools[0].s)}`
      : `<span class="par" title="These calls ran at the same time, from one reply">⫴ ${n} parallel</span>${groups.map(([nm, c]) => `<b style="color:${toolColor(nm)}">${esc(toolLabel(nm))}</b>${c > 1 ? ` ×${c}` : ""}`).join(" · ")}${anyErr ? '<span class="xi" title="One of these calls did not run">✕</span>' : ""} <span class="mute">${esc(st.tools.map((tl) => tl.s.split("/").pop()).join(", "))}</span>`;
    const body = one ? toolBlock(st.tools[0], key(0)) : st.tools.map((tl, j) => `<details class="sub"><summary>${toolHead(tl)}<span class="sub-s">${esc(tl.s)}</span>${tl.ol > 20 ? `<span class="sub-lc">${tl.ol} lines</span>` : ""}</summary>${toolBlock(tl, key(j))}</details>`).join("");
    add("tool", `<details class="st${anyErr ? " st-bad" : ""}"><summary><span class="st-t">${tm(st.t)}</span>${barOf(st, i, toolColor(st.tools[0].n))}${addCell(i)}
      <span class="st-sum">${sum}${kid && !M ? ` <span class="warn">→ started a subagent</span>` : ""}</span></summary>
      <div class="st-body">${st.tools.map(subLink).join("")}${st.text ? `<div class="md think">${md(st.text)}</div>` : ""}${body}</div></details>`, added[i] ?? 0);
  });
  items.forEach((it) => { if (it.k !== "hdr" && it.k !== "tool") kc[it.k] = (kc[it.k] || 0) + 1; });
  kc.tool = Object.values(tc).reduce((a, b) => a + b, 0);
  const ok = (it) => fMatch(CF, it) && fMatch(DF, it);
  let rows = items.filter((it) => it.k === "hdr" || ok(it));
  rows = rows.filter((it, j) => it.k !== "hdr" || (rows[j + 1] && rows[j + 1].k !== "hdr"));
  d.view = { shown: rows.filter((r) => r.k !== "hdr").length, kc, tc };
  if (d.sortTok) rows = rows.filter((r) => r.k !== "hdr").sort((x, y) => y.v - x.v);
  if (rows[0]?.k === "hdr") rows[0] = { ...rows[0], h: rows[0].h.replace('class="round"', 'class="round first"') };
  return rows.map((r) => r.h).join("") || '<div class="cf-none">Nothing in this conversation matches these filters.</div>';
}
function convBar(d, M) {
  const L = KIND_L(), { kc, tc, shown } = d.view, FL = fOn(DF) || fOn(CF);
  const chips = Object.keys(L).filter((k) => kc[k]).map((k) => `<span class="cf-chip${DF.types.has(k) ? " on" : ""}" data-ctype="${k}">${L[k]} <em>${kc[k].toLocaleString("en-US")}</em></span>`).join("");
  const tools = Object.entries(tc).sort((a, b) => b[1] - a[1]);
  const tlab = !DF.tools.size ? "All tools" : DF.tools.size === 1 ? toolLabel([...DF.tools][0]) : `${DF.tools.size} tools`;
  const menu = `<div class="pfm"${DF.menu ? "" : " hidden"}><div class="pfi all" data-ctool=""><span class="ck${DF.tools.size ? "" : " on"}"></span><b>All tools</b><em>${kc.tool.toLocaleString("en-US")}</em></div>${tools.map(([n, c]) => `<div class="pfi" data-ctool="${esc(n)}"><span class="ck${DF.tools.has(n) ? " on" : ""}"></span><i class="tdot" style="background:${toolColor(n)}"></i><span class="pn">${esc(toolLabel(n))}</span><em>${c.toLocaleString("en-US")}</em></div>`).join("")}<div class="pfh">Pick one or more. Picking a tool shows only tool calls unless you also pick a message type.</div></div>`;
  const tl = fOn(CF) ? `<div class="cf-note">Timeline filters also apply here: ${esc(fDesc(CF))}</div>` : "";
  const status = FL ? `<span class="cf-stat">${shown.toLocaleString("en-US")} ${shown === 1 ? "row" : "rows"}${fOn(DF) ? ' · <a class="lnk" data-cclear>Clear</a>' : ""}</span>` : "";
  return `<div class="cf-bar cf-top"><span class="mute cf-l">Show</span>${chips}</div>
  <div class="cf-bar"><span class="mute cf-l">Tool</span><span class="pf-wrap cf-tools"><button class="pfb cf-btn${DF.tools.size ? " on" : ""}${DF.menu ? " open" : ""}" data-cmenu>${esc(tlab)}${ICON_DOWN}</button>${menu}</span><span class="mute cf-l">Tokens</span>${tokSel(DF.min)}<span class="mute cf-l">Sort</span><select class="cf-sel" data-sortsel title="${CSORT === "time" ? `Time order, grouped by ${M ? "prompt" : "round"}` : "Largest first"}">${[["time", "Time"], ["tokens", "Tokens"]].map(([k, l]) => `<option value="${k}"${CSORT === k ? " selected" : ""}>${l}</option>`).join("")}</select>${status}</div>
  ${tl}${FL ? '<div class="cf-note">Parallel calls are split into separate rows while a filter is on. Drawer filters clear when you leave.</div>' : ""}`;
}
function convTab(d, M, t0, t1, scale) {
  d.sortTok = CSORT === "tokens";
  const ctx = d.steps.filter((x) => x.k === "r" || x.k === "m").map((st) => st.tok.in + st.tok.cw + st.tok.cr), cmax = Math.max(1, ...ctx), top = scale || cmax;
  const spark = ctx.map((v, i) => `${i ? "L" : "M"}${((i / Math.max(1, ctx.length - 1)) * 300).toFixed(1)} ${(34 - (v / top) * 30).toFixed(1)}`).join(" ");
  const sec = M ? `<div class="dr-sec" title="Context size of each reply in the main conversation. Drops are compactions.">Context size per reply <em>peak ${fK(cmax)}</em></div>`
    : `<div class="dr-sec" title="Every subagent's chart uses the same scale. The top is ${fK(top)}, the largest context any subagent reached, so charts can be compared.">Context size per reply <em>peak ${fK(cmax)} · scale ${fK(top)}</em></div>`;
  const svg = `<svg class="dr-spark" viewBox="0 0 300 36" preserveAspectRatio="none"><path d="${spark} L300 36 L0 36 Z" fill="${FILL}" opacity=".15"/><path d="${spark}" fill="none" stroke="${FILL}" stroke-width="1.4" vector-effect="non-scaling-stroke"/></svg>`;
  if (!d.steps.length && !d.prompt) return sec + svg + '<div class="mute">No transcript found for this conversation.</div>';
  const rows = traceRows(d, t0, t1);
  return sec + svg + convBar(d, M) + `<div class="wf">${rows}</div>`;
}
function agentList(s, S, list, root, am) {
  const row = (a, indent) => { const dd = S.agents[a.id] || {}, c = colorOf(a.type), l = Math.min(1, Math.max(0, am(a.start))), r = Math.min(1, Math.max(0, am(a.end)));
    return `<a class="st sa" data-ag="${a.id}" title="${esc(dd.description || a.type)}"><span class="st-t">${shortClock(a.start)}</span><span class="st-bar" title="When it ran (idle gaps over 10 min removed)"><i style="left:${(l * 100).toFixed(2)}%;width:${Math.max(1.2, (r - l) * 100).toFixed(2)}%;background:${c}"></i></span><span class="st-tok">${fM(a.tokM)}</span><span class="st-sum" style="padding-left:${indent * 14}px">${indent ? '<span class="nst">↳</span>' : ""}<i class="sdot" style="background:${c}" title="${esc(a.type)}"></i>${esc(dd.description || a.type)}</span></a>`; };
  const types = {}; list.forEach((a) => (types[a.type] = (types[a.type] || 0) + 1));
  let rows;
  if (SSORT === "tokens") rows = [...list].sort((x, y) => y.tokM - x.tokM).map((a) => row(a, 0)).join("");
  else {
    const kids = {}; list.forEach((a) => { const p = S.agents[a.id]?.parent; const k = p && p !== "main" && list.some((x) => x.id === p) ? p : root; (kids[k] ||= []).push(a); });
    Object.values(kids).forEach((l) => l.sort((x, y) => x.start - y.start));
    const out = [], walk = (k, depth) => (kids[k] || []).forEach((a) => { out.push([a, depth]); walk(a.id, depth + 1); }); walk(root, 0);
    let day = "";
    rows = out.map(([a, depth]) => { const dl = dayLabel(a.start), hd = dl !== day ? `<div class="round${day ? "" : " first"}">${dl}</div>` : ""; day = dl; return hd + row(a, depth); }).join("");
  }
  return `<div class="dr-tools sa-types">${Object.entries(types).sort((x, y) => y[1] - x[1]).map(([n, c]) => `<span><i style="background:${colorOf(n)}"></i>${esc(n)} <em>${c}</em></span>`).join("")}</div>
    <div class="sa-bar"><span class="mute">Sort</span><span class="seg2">${[["time", "Time"], ["tokens", "Tokens"]].map(([k, l]) => `<span data-ssort="${k}" class="${SSORT === k ? "on" : ""}">${l}</span>`).join("")}</span><span class="mute r">${SSORT === "time" ? "nested under their parent" : "largest first"}</span></div>
    <div class="wf">${rows}</div>`;
}
const descendants = (s, S, id) => { const out = [], seen = new Set(), stack = [...(S.agents[id]?.children || [])]; while (stack.length) { const c = stack.shift(); if (seen.has(c)) continue; seen.add(c); const a = s.agents.find((x) => x.id === c); if (a) out.push(a); stack.push(...(S.agents[c]?.children || [])); } return out; };
const drTabs = (list) => `<div class="dr-tabs">${list.map(([t, l, n]) => `<span data-tab="${t}" class="${tab === t ? "on" : ""}">${l}${n != null ? ` <em>${n.toLocaleString("en-US")}</em>` : ""}</span>`).join("")}</div>`;
function agentDrawer() {
  const s = D.sessions[sel.si], a = s.agents.find((x) => x.id === sel.id), S = DETAIL[s.id] || { agents: {} }, d = S.agents[sel.id] || { steps: [], children: [] };
  const work = d.steps.filter((x) => x.k === "r" || x.k === "m");
  const toolsAll = work.flatMap((st) => st.tools), counts = {};
  toolsAll.forEach((t) => (counts[t.n] = (counts[t.n] || 0) + 1));
  const rounds = 1 + d.steps.filter((x) => x.k === "i").length;
  const fl = toolsAll.filter((t) => t.err).map((t) => classify(t.o ?? "")), nFail = fl.length, nBlk = fl.filter((f) => f.kind === "blocked").length;
  const failSub = nBlk ? `${nBlk} blocked by ${nBlk === 1 ? "hook" : "hooks"}` : "";
  const parent = d.parent && d.parent !== "main" ? s.agents.find((x) => x.id === d.parent) : null;
  const desc = descendants(s, S, sel.id), deeper = desc.length - (d.children || []).length;
  const convN = d.steps.filter((x) => x.k !== "s").length + (d.prompt ? 1 : 0);
  COPY.prompt = d.prompt || ""; COPY.result = d.result || ""; COPY.id = d.fullId || a.id; COPY.path = `~/.claude/projects/${s.dir || "?"}/${S.fullId}/subagents/agent-${d.fullId}.jsonl`;
  if (!["conv", "agents", "raw"].includes(tab) || (tab === "agents" && !desc.length)) tab = "conv";
  COPY.agid = a.id;
  const pDesc = parent ? S.agents[parent.id]?.description || parent.type : "";
  const crumbs = `<nav class="bc below"><a data-close title="Back to the timeline">${ICON_PROJ}<span>${esc(s.project)}</span></a>${ICON_CHEV}<a data-ses="${sel.si}" title="Session ${s.uuid || s.id}">${ICON_SES}<span>${esc(s.title || s.id)}</span></a>${parent ? `${ICON_CHEV}<a data-ag="${parent.id}" title="Parent subagent ${parent.id}">${ICON_AGT}<span>${esc(pDesc)}</span></a>` : ""}${ICON_CHEV}<span class="cur" title="${esc(d.description || a.type)}">${ICON_AGT}<span>${esc(d.description || a.type)}</span></span></nav>`;
  const meta = `<div class="meta"><span class="idc"><code>${a.id}</code>${copyBtn("Copy", "agid")}</span><span class="tm">${ICON_CLOCK}${range(a.start, a.end)}<span class="du">${dur(a.end - a.start)}</span></span></div>`;
  const head = `<div class="dr-hd"><div class="dr-tt"><i class="dr-kind"><span class="chip" style="background:${colorOf(a.type)}"></span>Subagent <em>(${esc(a.type)})</em></i><b>${esc(d.description || a.type)}</b>${meta}</div><button class="dr-x" data-close title="Close (Esc)">×</button></div>${crumbs}
  <div class="tk-hero"><div><span>Tokens</span><b>${fM(a.tokM)}</b></div><div class="tk-side"><div class="sh"><i style="width:${Math.max(2, (a.tokM / s.tokM) * 100).toFixed(1)}%"></i></div><em>${pct((a.tokM / s.tokM) * 100)} of this session · #${a.rank} of ${s.agents.length} subagents</em></div></div>
  <div class="dr-kpi k4"><div title="Rows in the Conversation tab: messages from the parent, this agent's replies and its tool steps"><span>Conversation</span><b>${convN.toLocaleString("en-US")}</b></div><div title="Subagents this one started, directly or further down"><span>Subagents</span><b>${desc.length}</b>${deeper > 0 ? `<em>${deeper} nested</em>` : ""}</div><div title="API calls to the model: each tool step and each text reply is one"><span>Model calls</span><b>${work.length.toLocaleString("en-US")}</b></div><div class="${nFail ? "k-bad" : ""}" title="Failed or blocked tool calls in this subagent"><span>Tool errors</span><b>${nFail}</b>${failSub ? `<em>${failSub}</em>` : ""}</div></div>
  <div class="dr-tools" title="Tool calls in this subagent">${Object.entries(counts).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([n, c]) => `<span><i style="background:${toolColor(n)}"></i>${esc(toolLabel(n))} <em>${c}</em></span>`).join("")}</div>
  ${drTabs([["conv", "Conversation", convN], ...(desc.length ? [["agents", "Subagents", desc.length]] : []), ["raw", "Details"]])}`;
  let body = "";
  if (tab === "conv") {
    const t0 = d.steps[0]?.t ?? a.start, t1 = Math.max(a.end, d.steps.at(-1)?.t ?? a.end, t0 + 1000);
    const gmax = (globalThis.__ctxMax ??= Math.max(1, ...Object.values(DETAIL).flatMap((X) => Object.values(X.agents).flatMap((ag) => ag.steps.filter((x) => x.k === "r" || x.k === "m").map((x) => x.tok.in + x.tok.cw + x.tok.cr)))));
    body = convTab(d, false, t0, t1, gmax);
  } else if (tab === "agents") {
    const span = Math.max(1, a.end - a.start);
    body = agentList(s, S, desc, sel.id, (t) => (t - a.start) / span);
  } else body = `<div class="dr-raw">${[["Agent id", d.fullId, "id"], ["Model", d.model], ["Mode", d.shape], ["Finished", String(d.finished)], ["Spawn depth", String(a.depth)], ["Started by", d.parent || "?"], ["Spawning tool call", d.toolUseId], ["Transcript", COPY.path, "path"]].map(([k, v, c], j) => { COPY["raw" + j] = String(v ?? ""); return `<span>${k}</span><code>${esc(v ?? "")}</code>${copyBtn("Copy", c || "raw" + j)}`; }).join("")}</div>
    <div class="dr-sec">Spend</div><div class="dr-raw"><span>Startup (first reply)</span><code>${fM(a.startupM)}</code><i></i><span>Output, raw</span><code>${a.outK}K</code><i></i><span>Cache read, raw</span><code>${fM(a.cacheReadM)}</code><i></i><span>Tool calls</span><code>${toolsAll.length.toLocaleString("en-US")}</code><i></i><span>Rounds</span><code>${rounds}</code><i></i><span>Rank in session</span><code>#${a.rank} of ${s.agents.length}</code><i></i></div>`;
  return head + `<div class="dr-body">${body}</div>`;
}
const highlight = () => {
  drawer.querySelectorAll("pre code").forEach((c) => { if (window.hljs && !c.dataset.hl) { hljs.highlightElement(c); c.dataset.hl = 1; } });
  drawer.querySelectorAll("pre").forEach((p) => { if (p.parentElement.classList.contains("cbw")) return; const w = document.createElement("div"); w.className = "cbw"; p.replaceWith(w); w.append(p); w.insertAdjacentHTML("beforeend", `<button class="cpi cb-cp" data-pre title="Copy" aria-label="Copy code">${ICON_COPY}</button>`); });
};
drawer.addEventListener("click", (ev) => { const b = ev.target.closest("[data-pre]"); if (!b) return; ev.preventDefault(); ev.stopPropagation(); flashCopied(b, b.parentElement.querySelector("pre").innerText); }, true);
drawer.addEventListener("toggle", highlight, true);


const OUT = {}, OUTSTATE = {}, INPUT = {};
const BIG_LINES = 400, BIG_CHARS = 20000, SMALL = 25, STEP = 20;
const ICON_UP = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5L8 5.5l4 4"/><path d="M3 2.5h10"/></svg>';
const ICON_DOWN = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.5l4 4 4-4"/><path d="M3 13.5h10"/></svg>';
const ICON_BOTH = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5.5l3-3 3 3"/><path d="M5 10.5l3 3 3-3"/></svg>';
function classify(text) {
  const t = text || "", hook = t.match(/^(PreToolUse|PostToolUse)(?::\w+)? hook error:\s*([\s\S]*)/);
  if (hook) {
    const body = hook[2].trim(), lesson = body.match(/^## Lesson:\s*(.+)/), net = /Safety Net/.test(body);
    const reason = lesson ? lesson[1] : net ? (body.match(/Reason:\s*(.+)/)?.[1] ?? "dangerous command") : plain(body);
    return { kind: "blocked", by: lesson ? "lessons hook" : net ? "Safety Net" : "hook", reason, body };
  }
  const exit = t.match(/^Exit code (\d+)/);
  if (exit) return { kind: "failed", by: `exit code ${exit[1]}`, reason: plain(t.split("\n").slice(1).find((l) => l.trim()) || ""), body: t };
  return { kind: "failed", by: "tool error", reason: plain(t), body: t };
}
function fmtJson(text) {
  const t = (text || "").trim();
  if (!/^[[{]/.test(t) || t.length > 2e6) return null;
  let v; try { v = JSON.parse(t); } catch { return null; }
  const unpack = (x, depth) => {
    if (typeof x === "string" && depth < 3 && /^\s*[[{]/.test(x)) { try { return unpack(JSON.parse(x), depth + 1); } catch { return x; } }
    if (Array.isArray(x)) return x.map((y) => unpack(y, depth));
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, unpack(y, depth)]));
    return x;
  };
  return JSON.stringify(unpack(v, 0), null, 2);
}
const hlJson = (l) => { let out = "", last = 0; for (const m of l.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) { out += esc(l.slice(last, m.index)); const cls = m[1] ? (m[2] ? "jk" : "js") : /^[tfn]/.test(m[0]) ? "jb" : "jn"; out += `<span class="${cls}">${esc(m[1] ?? m[0])}</span>${m[2] ? esc(m[2]) : ""}`; last = m.index + m[0].length; } return out + esc(l.slice(last)); };
function looseJson(t) {
  let out = "", ind = 0, inStr = false, esc2 = false;
  const nl = () => "\n" + "  ".repeat(Math.max(0, ind));
  for (const ch of t) {
    if (inStr) { out += ch; if (esc2) esc2 = false; else if (ch === "\\") esc2 = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; out += ch; }
    else if (ch === "{" || ch === "[") { ind++; out += ch + nl(); }
    else if (ch === "}" || ch === "]") { ind--; out += nl() + ch; }
    else if (ch === ",") out += "," + nl();
    else if (ch === ":") out += ": ";
    else if (!/\s/.test(ch)) out += ch;
  }
  return out.replace(/([[{])\n\s*([\]}])/g, "$1$2") + (ind > 0 ? nl() + "… (preview ends here)" : "");
}
const mkOut = (tl, useSaved) => {
  const persisted = /^<persisted-output>/.test(tl.o || "");
  const preview = persisted ? (tl.o.match(/Preview \(first [^)]*\):\n([\s\S]*?)\s*(?:\.\.\.)?\s*(?:<\/persisted-output>)?\s*$/)?.[1] ?? tl.o) : tl.o;
  const text = useSaved && tl.saved ? tl.saved : preview;
  const view = tl.err ? null : fmtJson(text) ?? (persisted && !useSaved && /^\s*[[{]/.test(text) ? looseJson(text.trim()) : null);
  tl.jsonLines = view ? view.split("\n").length : 0;
  return { text, view, persisted, size: persisted ? tl.o.match(/Output too large \(([^)]+)\)/)?.[1] : "" };
};
const persistNote = (key, tl) => {
  const o = OUT[key]; if (!o?.persisted) return "";
  const shown = OUTSTATE[key]?.saved;
  return `<div class="persist">Too large for the transcript (${o.size || "big"}), so the agent only saw a 2 KB preview.${tl.saved ? `<button class="lnk" data-ex="saved" data-k="${key}">${shown ? "Show the preview the agent saw" : "Show the full saved output"}</button>` : " The saved file is no longer on disk."}</div>`;
};
const numbered = (lines, from, json) => lines.map((l, i) => { const m = !json && l.match(/^\s*(\d+)[\t→](.*)$/); return `<div class="ol"><span class="ln">${m ? m[1] : from + i + 1}</span><span class="lt">${(json ? hlJson(l) : esc(m ? m[2] : l)) || " "}</span></div>`; }).join("");
function expander(key, hidden) {
  const gutter = hidden <= STEP
    ? `<button data-ex="all" data-k="${key}" title="Show the ${hidden} hidden lines">${ICON_BOTH}</button>`
    : `<button data-ex="up" data-k="${key}" title="Show ${STEP} more lines above">${ICON_UP}</button><button data-ex="down" data-k="${key}" title="Show ${STEP} more lines below">${ICON_DOWN}</button>`;
  return `<div class="exp"><span class="exp-g">${gutter}</span><span class="exp-t">${hidden.toLocaleString("en-US")} hidden line${hidden === 1 ? "" : "s"}</span>${hidden > STEP ? `<button class="exp-all" data-ex="all" data-k="${key}">Expand all</button>` : ""}</div>`;
}
function outBody(key) {
  const o = OUT[key], st = OUTSTATE[key], json = o.view != null, lines = (o.view ?? o.text).split("\n"), n = lines.length;
  if (!json && (o.text.length > BIG_CHARS || n > BIG_LINES) && !st.loaded)
    return `<div class="big">Large output not rendered by default. <span class="mute">${n.toLocaleString("en-US")} lines · ${fK(o.text.length)} chars</span><button class="lnk" data-ex="load" data-k="${key}">Load output</button></div>`;
  if (n <= SMALL || st.top + st.bot >= n) return numbered(lines, 0, json);
  return numbered(lines.slice(0, st.top), 0, json) + expander(key, n - st.top - st.bot) + numbered(lines.slice(n - st.bot), n - st.bot, json);
}
function outputSection(key, tl, fail) {
  const tokens = `${outTok(tl)}`;
  if (tl.o == null) return tl.ol ? `<div class="sec-l">Output <span class="mute">${tl.ol} lines · ${tokens} · not found in the transcript</span></div>` : "";
  OUT[key] = { ...mkOut(tl, OUTSTATE[key]?.saved), tl };
  OUTSTATE[key] ??= { top: 10, bot: 5, loaded: false };
  const n = tl.ol || 1, copy = `<button class="cpi" data-ex="copy" data-k="${key}" title="Copy output" aria-label="Copy output">${ICON_COPY}</button>`;
  if (fail && fail.kind === "blocked") return `<div id="ob-${key}"><div class="sec-l">Hook message <span class="mute">${tokens}</span><span class="r">${copy}</span></div><div class="ob-b md hookmd">${md(fail.body)}</div></div>`;
  return `<div id="ob-${key}"><div class="sec-l">${fail ? "Error output" : "Output"} <span class="mute">${n.toLocaleString("en-US")} line${n === 1 ? "" : "s"} · ${tokens}</span><span class="r">${copy}</span></div><div class="ob-b">${outBody(key)}</div></div>`;
}
drawer.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-ex]"); if (!b) return;
  ev.preventDefault(); ev.stopPropagation();
  const key = b.dataset.k, st = OUTSTATE[key], box = document.getElementById("ob-" + key);
  if (b.dataset.ex === "copy") return flashCopied(b, OUT[key].text);
  if (b.dataset.ex === "copyin") return flashCopied(b, INPUT[key]);
  if (b.dataset.ex === "load") st.loaded = true;
  if (b.dataset.ex === "saved") { st.saved = !st.saved; st.top = 10; st.bot = 5; OUT[key] = { ...mkOut(OUT[key].tl, st.saved), tl: OUT[key].tl }; b.textContent = st.saved ? "Show the preview the agent saw" : "Show the full saved output"; const m = box?.querySelector(".sec-l .mute"); if (m) m.textContent = outMeta(OUT[key].tl); }
  if (b.dataset.ex === "down") st.top += STEP;
  if (b.dataset.ex === "up") st.bot += STEP;
  if (b.dataset.ex === "all") st.top = 1e9;
  const body = box?.querySelector(".ob-b"); if (!body) return; const keep = body.scrollTop;
  body.innerHTML = outBody(key);
  body.scrollTop = keep;
  markScroll(body);
}, true);
function markScroll(el) { el.classList.toggle("scrolls", el.scrollHeight > el.clientHeight + 2 && el.scrollTop + el.clientHeight < el.scrollHeight - 2); }
drawer.addEventListener("scroll", (ev) => { if (ev.target.matches?.(".ob-b, .mb")) markScroll(ev.target); }, true);
drawer.addEventListener("toggle", () => drawer.querySelectorAll(".ob-b, .mb").forEach(markScroll), true);

const inputHtml = (tl, cls = "") => tl.n === "Bash" ? `<pre class="code ${cls}"><code class="language-bash">${esc(tl.full || tl.s)}</code></pre>` : `<code class="${isPath(tl.n) ? "path" : "arg"} ${cls}">${esc(tl.s)}</code>`;
function outTok(tl) { return tl.tk != null ? `${tl.tkSplit ? "≈" : ""}${fK(tl.tk)} tokens${tl.tkSplit ? " (share of parallel calls)" : ""}` : `≈${fK(Math.round((tl.oc || 0) / 2.8))} tokens`; }
const outMeta = (tl) => { const n = tl.jsonLines || tl.ol || 1; return `${tl.jsonLines ? "JSON · " : ""}${n.toLocaleString("en-US")} line${n === 1 ? "" : "s"} · ${outTok(tl)}`; };
const copyOut = (key) => `<button class="cpi" data-ex="copy" data-k="${key}" title="Copy output" aria-label="Copy output">${ICON_COPY}</button>`;
const copyIn = (key) => `<button class="cpi" data-ex="copyin" data-k="${key}" title="Copy input" aria-label="Copy input">${ICON_COPY}</button>`;
function prepOut(key, tl) { if (tl.o == null) return false; OUT[key] = { ...mkOut(tl, OUTSTATE[key]?.saved), tl }; OUTSTATE[key] ??= { top: 10, bot: 5, loaded: false }; return true; }
function outBox(key, tl, fail, label = "Output") {
  if (!prepOut(key, tl)) return tl.ol ? `<div class="ob ob-off"><div class="ob-h"><span>${label}</span><span class="mute">${outMeta(tl)} · not found in the transcript</span></div></div>` : "";
  const blocked = fail && fail.kind === "blocked";
  return `<div class="ob" id="ob-${key}"><div class="ob-h"><span>${blocked ? "Hook message" : fail ? "Error output" : label}</span><span class="mute">${outMeta(tl)}</span><span class="r">${copyOut(key)}</span></div><div class="ob-b${blocked ? " md hookmd" : ""}">${blocked ? md(fail.body) : outBody(key)}</div></div>`;
}
function toolCard(tl, key) {
  const fail = tl.err ? classify(tl.o ?? "") : null;
  INPUT[key] = tl.full || tl.s;
  const status = fail ? `<span class="xi" title="${esc(failTip(tl))}">✕</span>` : tl.o != null ? '<span class="okc" title="Ran">✓</span>' : "";
  const fname = isPath(tl.n) ? esc(tl.s.split("/").pop()) : "";
  const out = !prepOut(key, tl) ? (tl.ol ? `<div class="sec-l">Output <span class="mute">${outMeta(tl)} · not found in the transcript</span></div>` : "")
    : fail?.kind === "blocked" ? `<div class="sec-l">Hook message<span class="r">${copyOut(key)}</span></div><div class="ob-b md hookmd">${md(fail.body)}</div>`
    : `<div class="sec-l">${fail ? "Error output" : "Output"} <span class="mute">${outMeta(tl)}</span><span class="r">${copyOut(key)}</span></div>${persistNote(key, tl)}<div class="ob-b">${outBody(key)}</div>`;
  return `<div class="tc" id="ob-${key}"><div class="tc-h"><i style="background:${toolColor(tl.n)}"></i><b>${esc(toolLabel(tl.n))}</b>${status}<span class="mute">${fname}</span></div><div class="sec-l">Input<span class="r">${copyIn(key)}</span></div>${inputHtml(tl, "flat")}${out}</div>`;
}

let SSORT = "time", CSORT = "time";
const IDLE_GAP = 10 * 60000;
function activeMap(s, S) {
  const pts = [...(S.main?.steps || []).map((x) => [x.t, x.t]), ...s.agents.map((a) => [a.start, a.end])].sort((x, y) => x[0] - y[0]);
  const runs = [];
  for (const [a, b] of pts) { const r = runs.at(-1); if (r && a - r[1] <= IDLE_GAP) r[1] = Math.max(r[1], b); else runs.push([a, b]); }
  const base = []; let acc = 0; for (const r of runs) { base.push(acc); acc += Math.max(r[1] - r[0], 30000); }
  const total = Math.max(1, acc);
  const f = (t) => { let i = runs.length - 1; while (i > 0 && runs[i][0] > t) i--; const r = runs[i]; return (base[i] + Math.min(Math.max(t - r[0], 0), Math.max(r[1] - r[0], 30000))) / total; };
  f.gaps = runs.length - 1; f.active = acc;
  return f;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ICON_PROJ = '<svg class="bi" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M1.8 4.2c0-.8.6-1.4 1.4-1.4h3l1.5 1.6h5.1c.8 0 1.4.6 1.4 1.4v6c0 .8-.6 1.4-1.4 1.4H3.2c-.8 0-1.4-.6-1.4-1.4z"/></svg>';
const dayLabel = (t) => { const d = et(t); return `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
const ICON_REPO = '<svg class="bi" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M3 2.5h8.5a1 1 0 0 1 1 1V12H4.2A1.2 1.2 0 0 0 3 13.2z"/><path d="M3 13.2A1.2 1.2 0 0 0 4.2 14.5h8.3V12"/></svg>';
const ICON_PR = '<svg class="bi" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="12.5" r="1.6"/><path d="M4.5 5.1v5.8M11.5 10.9V6.5a2 2 0 0 0-2-2H7.5"/><path d="M9 3l-1.5 1.5L9 6"/></svg>';
const ICON_DOC = '<svg class="bi" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M4 1.8h5.2L12.5 5v8.2a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1z"/><path d="M9 1.8V5h3.5M5.5 8.5h5M5.5 11h3.5"/></svg>';
const gh = (path) => `https://github.com/${path}`;
const shortClock = (t) => { const d = et(t), h = d.getUTCHours(); return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")}${h < 12 ? "a" : "p"}`; };
function sessionDrawer() {
  const s = D.sessions[sel.si], S = DETAIL[s.id] || { agents: {}, mainChildren: [] };
  const projTok = D.sessions.reduce((n, x) => n + x.tokM, 0), rank = 1 + D.sessions.filter((x) => x.tokM > s.tokM).length;
  const nested = s.agents.filter((a) => a.depth >= 2).length;
  const errs = Object.values(S.agents).reduce((n, ag) => n + (ag.steps || []).reduce((m, st) => m + (st.tools || []).filter((t) => t.err).length, 0), 0);
  const subTok = s.agents.reduce((n, a) => n + a.tokM, 0);
  const mErrs = (S.main?.steps || []).reduce((n, st) => n + st.tools.filter((t) => t.err).length, 0);
  const convN = (S.main?.steps || []).filter((x) => x.k !== "s").length + (S.main?.prompt ? 1 : 0);
  const tcount = {}; (S.main?.steps || []).forEach((st) => st.tools.forEach((t) => (tcount[t.n] = (tcount[t.n] || 0) + 1)));
  const title = s.title || `Session ${s.id}`;
  const path = `~/.claude/projects/${s.dir || "?"}/${s.uuid || S.fullId}.jsonl`;
  COPY.sesid = s.uuid || S.fullId || s.id;
  const m = s.meta || { prs: [], branches: [], worktrees: [], models: [] };
  COPY.plan = m.plan || ""; COPY.root = m.root || "";
  if (!["conv", "agents", "raw"].includes(tab) || (tab === "agents" && !s.agents.length)) tab = "conv";
  const links = (m.repo || m.prs.length || m.plan || m.root) ? `<div class="lk">${m.repo ? `<a href="${gh(m.repo)}" target="_blank" rel="noopener" title="GitHub repository">${ICON_REPO}${esc(m.repo)}</a>` : ""}${m.prs.length ? `<span class="lkg">${ICON_PR}${m.prs.map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener" title="${esc(p.title)} (${p.state.toLowerCase()})">#${p.number}</a>`).join(" ")}</span>` : ""}${m.plan ? `<a data-copy="plan" title="Copy path: ${esc(m.plan)}">${ICON_DOC}Plan</a>` : ""}${m.root ? `<a class="lk-dir" data-copy="root" title="Local folder. Click to copy the path.">${ICON_PROJ}<code>${esc(m.root)}</code></a>` : ""}</div>` : "";
  const crumbs = `<nav class="bc below"><a data-close title="Back to the timeline">${ICON_PROJ}<span>${esc(s.project)}</span></a>${ICON_CHEV}<span class="cur" title="${esc(title)}">${ICON_SES}<span>${esc(title)}</span></span></nav>`;
  const meta = `<div class="meta"><span class="idc"><code>${s.id}</code>${copyBtn("Copy", "sesid")}</span><span class="tm">${ICON_CLOCK}${range(s.start, s.end)}<span class="du" title="Wall-clock span · time with activity, counting gaps under 10 minutes">${dur(s.end - s.start)} · ${dur(activeMap(s, S).active)} active</span></span></div>`;
  const head = `<div class="dr-hd"><div class="dr-tt"><i class="dr-kind"><span class="chip" style="background:#d4599b;border-radius:50%"></span>Session</i><b>${esc(title)}</b>${meta}</div><button class="dr-x" data-close title="Close (Esc)">×</button></div>${crumbs}${links}
  <div class="tk-hero"><div><span>Tokens</span><b>${fM(s.tokM)}</b></div><div class="tk-side"><div class="sh"><i style="width:${Math.max(2, (s.tokM / projTok) * 100).toFixed(1)}%"></i></div><em>${pct((s.tokM / projTok) * 100)} of the timeline · #${rank} of ${D.sessions.length} sessions · subagents used ${pct((subTok / s.tokM) * 100)}</em></div></div>
  <div class="dr-kpi k4"><div title="Rows in the Conversation tab: your messages, Claude's replies, tool steps, subagent reports and compactions"><span>Conversation</span><b>${convN.toLocaleString("en-US")}</b></div><div title="Subagents this session started, directly or further down"><span>Subagents</span><b>${s.agents.length}</b>${nested ? `<em>${nested} nested</em>` : ""}</div><div title="API calls to the model in the main conversation: each tool step and each text reply is one. Subagent calls are counted separately."><span>Model calls</span><b>${(s.main?.turns ?? 0).toLocaleString("en-US")}</b>${s.turns - (s.main?.turns ?? 0) > 0 ? `<em>+${(s.turns - (s.main?.turns ?? 0)).toLocaleString("en-US")} in subagents</em>` : ""}</div><div class="${mErrs ? "k-bad" : ""}" title="Failed or blocked tool calls in the main conversation. Subagent errors are counted separately."><span>Tool errors</span><b>${mErrs}</b>${errs ? `<em>+${errs} in subagents</em>` : ""}</div></div>
  <div class="dr-tools" title="Tool calls in the main conversation">${Object.entries(tcount).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([n, c]) => `<span><i style="background:${toolColor(n)}"></i>${esc(toolLabel(n))} <em>${c}</em></span>`).join("")}</div>
  ${drTabs([["conv", "Conversation", convN], ...(s.agents.length ? [["agents", "Subagents", s.agents.length]] : []), ["raw", "Details"]])}`;
  let body = "";
  if (tab === "conv") {
    const d = S.main || { steps: [], isMain: true }; d.amap = activeMap(s, S);
    const t0 = d.steps[0]?.t ?? s.start, t1 = Math.max(s.end, d.steps.at(-1)?.t ?? s.end, t0 + 1000);
    body = convTab(d, true, t0, t1);
  } else if (tab === "agents") {
    const i0 = Math.max(0, Math.floor((s.start - D.from) / (D.bucketMin * 60000))), i1 = Math.min(s.bucketsM.length - 1, Math.ceil((s.end - D.from) / (D.bucketMin * 60000)));
    const bk = s.bucketsM.slice(i0, i1 + 1), bmax = Math.max(0.001, ...bk);
    const spark = bk.map((v, i) => `${i ? "L" : "M"}${((i / Math.max(1, bk.length - 1)) * 300).toFixed(1)} ${(34 - (v / bmax) * 30).toFixed(1)}`).join(" ");
    body = `<div class="dr-sec" title="Session spend in each 15-minute block, main conversation and subagents together.">Spend per 15 min <em>peak ${fM(bmax)}</em></div>
    <svg class="dr-spark" viewBox="0 0 300 36" preserveAspectRatio="none"><path d="${spark} L300 36 L0 36 Z" fill="${FILL}" opacity=".15"/><path d="${spark}" fill="none" stroke="${FILL}" stroke-width="1.4" vector-effect="non-scaling-stroke"/></svg>
    ${agentList(s, S, s.agents, "main", activeMap(s, S))}`;
  } else body = `<div class="dr-sec first">Linked to</div><div class="dr-raw">${[["Repository", m.repo && gh(m.repo), m.repo && `<a href="${gh(m.repo)}" target="_blank" rel="noopener">${esc(m.repo)}</a>`], ...m.prs.map((p) => [`PR #${p.number}`, p.url, `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.title)}</a><span class="pst">${p.state.toLowerCase()}</span>`]), ["Branches", m.branches.join(", ")], ["Worktrees", m.worktrees.join(", ")], ["Project folder", m.root], ["Plan file", m.plan]].filter(([, v]) => v).map(([k, v, h], j) => { COPY["lraw" + j] = String(v); return `<span>${k}</span><code>${h || esc(v)}</code>${copyBtn("Copy", "lraw" + j)}`; }).join("")}</div>
    <div class="dr-sec">Session</div><div class="dr-raw">${[["Session id", COPY.sesid], ["Title", s.title], ["Started", when(s.start)], ["Ended", when(s.end)], ["Transcript", path], ["Claude Code", m.version && `${m.version}${m.entrypoint === "claude-vscode" ? " in VS Code" : m.entrypoint ? ` (${m.entrypoint})` : ""}`], ["Permission mode", m.mode], ["Models", m.models.map(([n, c]) => `${n} (${c} replies)`).join(", ")], ["Plan name", m.slug]].filter(([, v]) => v).map(([k, v], j) => { COPY["sraw" + j] = String(v ?? ""); return `<span>${k}</span><code>${esc(v ?? "")}</code>${copyBtn("Copy", "sraw" + j)}`; }).join("")}</div>
    <div class="dr-sec">Spend</div><div class="dr-raw"><span>Main conversation</span><code>${fM(s.main?.tokM ?? s.tokM - subTok)}</code><i></i><span>All subagents</span><code>${fM(subTok)}</code><i></i><span>Started by main</span><code>${S.mainChildren.length} subagents</code><i></i><span>Busiest 15 min</span><code>${fM(s.maxB)} at ${when(D.from + s.peakI * B)}</code><i></i><span>Rank in timeline</span><code>#${rank} of ${D.sessions.length}</code><i></i></div>`;
  return head + `<div class="dr-body">${body}</div>`;
}
const rerender = () => { const top = drawer.scrollTop; openDrawer(); drawer.scrollTop = top; };
drawer.addEventListener("change", (ev) => { const t = ev.target.closest("[data-minsel],[data-sortsel]"); if (!t) return; if (t.dataset.sortsel != null) CSORT = t.value; else DF.min = +t.value; rerender(); });
drawer.addEventListener("click", (ev) => {
  const t = ev.target.closest("[data-ssort],[data-csort],[data-ctype],[data-ctool],[data-cclear],[data-cmenu]"); if (!t) return;
  ev.preventDefault(); ev.stopPropagation();
  const ds = t.dataset;
  if (ds.csort) CSORT = ds.csort;
  else if (ds.ssort) SSORT = ds.ssort;
  else if (ds.ctype) DF.types.has(ds.ctype) ? DF.types.delete(ds.ctype) : DF.types.add(ds.ctype);
  else if (ds.ctool != null) { if (!ds.ctool) DF.tools.clear(); else DF.tools.has(ds.ctool) ? DF.tools.delete(ds.ctool) : DF.tools.add(ds.ctool); }
  else if (ds.cclear != null) DF = dfFresh();
  else if (ds.cmenu != null) DF.menu = !DF.menu;
  rerender();
}, true);

document.addEventListener("pointerdown", (ev) => { if (DF.menu && !ev.target.closest?.(".cf-tools")) { DF.menu = false; drawer.querySelector(".cf-tools .pfm")?.setAttribute("hidden", ""); drawer.querySelector(".cf-tools .cf-btn")?.classList.remove("open"); } });
drawer.addEventListener("click", (ev) => {
  const t = ev.target.closest("[data-close],[data-tab],[data-ag],[data-ses],[data-copy]"); if (!t) return;
  if (t.dataset.close != null) return closeDrawer();
  if (t.dataset.tab) { tab = t.dataset.tab; const top = drawer.scrollTop; openDrawer(); drawer.scrollTop = Math.min(top, drawer.querySelector(".dr-tabs")?.offsetTop ?? 0); return; }
  if (t.dataset.ag) return selectAgent(sel.si, t.dataset.ag);
  if (t.dataset.ses) return selectSession(+t.dataset.ses);
  if (t.dataset.copy) flashCopied(t, COPY[t.dataset.copy]);
});
let swipe = 0, swipeT = 0;
drawer.addEventListener("wheel", (ev) => {
  if (Math.abs(ev.deltaX) <= Math.abs(ev.deltaY)) return;
  for (let e = ev.target; e && e !== drawer; e = e.parentElement) if (e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)) return;
  ev.preventDefault();
  const now = performance.now(); if (now - swipeT > 250) swipe = 0; swipeT = now;
  swipe = Math.max(0, swipe - ev.deltaX);
  drawer.style.transition = "none"; drawer.style.transform = `translateX(${Math.min(swipe, 200)}px)`; drawer.style.opacity = String(1 - Math.min(swipe, 200) / 300);
  clearTimeout(drawer._t);
  drawer._t = setTimeout(() => { if (swipe > 110) closeDrawer(); drawer.style.transition = ""; drawer.style.transform = ""; drawer.style.opacity = ""; swipe = 0; }, 140);
}, { passive: false });

new ResizeObserver(() => render()).observe(wrap);
const VIEW_KEY = "tl-view";
function viewState() {
  const p = new URLSearchParams();
  p.set("v", `${Math.round(target[0])},${Math.round(target[1])}`);
  if (sel) {
    p.set("s", D.sessions[sel.si].id);
    if (sel.kind === "a") p.set("a", sel.id);
    p.set("tab", tab);
    const open = [...drawer.querySelectorAll("details")].flatMap((d, i) => (d.open ? [i] : []));
    p.set("open", open.join("."));
    if (drawer.scrollTop) p.set("y", String(Math.round(drawer.scrollTop)));
  }
  if (window.scrollY) p.set("py", String(Math.round(window.scrollY)));
  return p.toString();
}
let lastView = "";
function saveView() {
  const v = viewState(); if (v === lastView) return; lastView = v;
  history.replaceState(null, "", "#" + v);
  try { sessionStorage.setItem(VIEW_KEY, v); } catch {}
}
async function restoreView() {
  let raw = location.hash.slice(1);
  if (!raw) try { raw = sessionStorage.getItem(VIEW_KEY) || ""; } catch {}
  if (!raw) return;
  const p = new URLSearchParams(raw);
  const si = D.sessions.findIndex((s) => s.id === p.get("s"));
  const agentKnown = si >= 0 && D.sessions[si].agents.some((x) => x.id === p.get("a"));
  if (agentKnown) await selectAgent(si, p.get("a"));
  else if (si >= 0) selectSession(si);
  const v = (p.get("v") || "").split(",").map(Number);
  if (v.length === 2 && v.every(Number.isFinite) && v[1] > v[0]) { dom = v.slice(); target = v.slice(); }
  if (sel && p.has("tab")) { tab = p.get("tab"); openDrawer(); }
  if (sel && p.has("open")) { const open = new Set(p.get("open").split(".").filter(Boolean).map(Number)); drawer.querySelectorAll("details").forEach((d, i) => (d.open = open.has(i))); }
  render();
  requestAnimationFrame(() => { if (sel && p.has("y")) drawer.scrollTop = +p.get("y"); if (p.has("py")) window.scrollTo(0, +p.get("py")); });
}

const MSGC = "oklch(66% 0.01 270)", CMPC = "oklch(52% 0.01 270)";
function convItems(d, M) {
  if (!d || !d.steps) return [];
  if (d._it) return d._it;
  const W = d.steps, n = W.length, isW = (x) => x.k === "r" || x.k === "m", ctx = (x) => x.tok.in + x.tok.cw + x.tok.cr;
  if (M) W.forEach((st, i) => { if (i && st.k === "i" && st.t < W[i - 1].t && /^This session is being continued from a previous conversation/.test(st.text)) st.t = W[i - 1].t; });
  const nxt = new Array(n).fill(-1), prv = new Array(n).fill(-1);
  for (let i = n - 2, j = -1; i >= 0; i--) { if (isW(W[i + 1])) j = i + 1; nxt[i] = j; }
  for (let i = 1, j = -1; i < n; i++) { if (isW(W[i - 1])) j = i - 1; prv[i] = j; }
  const out = [], est = (s) => (s || "").length / CHARS_PER_TOKEN, end = (i) => Math.max(W[i].t + 500, W[i + 1]?.t ?? W[i].t + 2000);
  if (d.prompt && n) out.push({ k: "in", i: "p", t: W[0].t, t2: W[0].t + 1000, v: est(d.prompt), label: plain(d.prompt) });
  W.forEach((st, i) => {
    const N = nxt[i] >= 0 ? W[nxt[i]] : null, P = prv[i] >= 0 ? W[prv[i]] : null;
    if (st.k === "i") {
      const iv = P?.k === "m" && N ? ctx(N) - ctx(P) - P.tok.out : -1;
      let k = "in", label = plain(st.text), ag;
      if (M) {
        const tn = st.text.match(/^<task-notification>[\s\S]*?<task-id>(\w+)<\/task-id>[\s\S]*?<summary>([\s\S]*?)<\/summary>/);
        if (tn) { k = "note"; ag = tn[1].slice(0, 8); label = tn[2]; } else if (/^This session is being continued from a previous conversation/.test(st.text)) { k = "cmp"; label = "Context was summarized"; }
      }
      return out.push({ k, i, t: st.t, t2: end(i), v: iv > 0 ? iv : est(st.text), label, ag });
    }
    if (st.k === "m") return out.push({ k: "msg", i, t: st.t, t2: end(i), v: st.tok.out, label: plain(st.text) });
    if (st.k !== "r" || !st.tools.length) return;
    const add = N ? ctx(N) - ctx(st) : st.tok.out, res = Math.max(0, add - st.tok.out), sum = st.tools.reduce((a, t) => a + (t.oc || 0), 0), m = st.tools.length;
    st.tools.forEach((tl, j) => out.push({ k: "tool", i, j, tool: tl.n, t: st.t, t2: end(i), v: m === 1 ? add : Math.round(res * (sum ? (tl.oc || 0) / sum : 1 / m)), label: tl.s, err: tl.err, par: m }));
  });
  return (d._it = out);
}
function itemColor(it, si) {
  if (it.k === "tool") return toolColor(it.tool);
  if (it.k === "msg") return INK;
  if (it.k === "note") return colorOf(D.sessions[si].agents.find((a) => a.id === it.ag)?.type);
  return it.k === "cmp" ? CMPC : MSGC;
}
const BIN_W = 3, BIN_SCALE = 20000;
function drawItems(items, by, si, ag, parent) {
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const it = cur.top, one = cur.list.length === 1, x0 = Math.max(G, cur.x);
    const w = one ? Math.max(2.5, Math.min(x(it.t2) - x0 - 1, G + PW - x0)) : BIN_W - 0.6;
    BINS.push({ list: cur.list, si, ag });
    cur.list.forEach((x2) => { const k = legKey(x2); LEGC[k] = (LEGC[k] || 0) + 1; });
    el("rect", { x: x0.toFixed(1), y: by + 1, width: w.toFixed(1), height: ROW - 2, rx: 1.5, fill: itemColor(it, si), opacity: Math.min(1, 0.4 + 0.6 * Math.sqrt(cur.v / BIN_SCALE)).toFixed(2), "data-bin": BINS.length - 1, class: "it" + (it.err && one ? " it-bad" : "") }, parent);
    if (one && w >= 10 && it.k === "tool") txt(toolLabel(it.tool)[0], { x: (x0 + Math.min(w, 14) / 2).toFixed(1), y: by + 9, "text-anchor": "middle", style: "fill:oklch(15% 0.01 270);font-size:8.5px;font-weight:700;pointer-events:none" }, parent);
    cur = null;
  };
  for (const it of items) {
    if (it.t2 < dom[0] || it.t > dom[1]) continue;
    { const k = legKey(it); LEGS[k] = (LEGS[k] || 0) + 1; if (it.k === "tool") { (LEGT[k] ||= new Set()).add(it.tool); LEGTC[it.tool] = (LEGTC[it.tool] || 0) + 1; } }
    if (!fMatch(CF, it)) continue;
    const px = x(it.t), b = Math.floor((px - G) / BIN_W), v = Math.max(0, it.v);
    if (cur && cur.b === b) { cur.list.push(it); cur.v += v; if (it.v > cur.top.v) cur.top = it; continue; }
    flush(); cur = { b, x: px, list: [it], v, top: it };
  }
  flush();
}
const ITEM_KIND = { in: "Prompt", msg: "Reply", tool: "Tool call", note: "Subagent report", cmp: "Compaction" };
const itemName = (it) => (it.k === "tool" ? toolLabel(it.tool) : ITEM_KIND[it.k]);
function binCard(b) {
  const s = D.sessions[b.si], a = b.ag !== "main" ? s.agents.find((x) => x.id === b.ag) : null;
  const who = a ? `Subagent: ${DETAIL[s.id]?.agents[b.ag]?.description || a.type}` : "Main conversation";
  const tot = b.list.reduce((n, it) => n + Math.max(0, it.v), 0);
  if (b.list.length === 1) {
    const it = b.list[0];
    return `<div class="hd"><b>${esc(itemName(it))}</b>${it.err ? ' <span class="xi">✕</span>' : ""}</div><div class="bc-l">${esc((it.label || "").slice(0, 160))}</div><div class="mute">${when(it.t)} · ${fK(Math.round(tot))} tokens${it.par > 1 ? ` · 1 of ${it.par} parallel` : ""}</div><div class="mute">${esc(who)}</div><div class="ft">Click to open</div>`;
  }
  const g = {}; b.list.forEach((it) => (g[itemName(it)] = (g[itemName(it)] || 0) + 1));
  return `<div class="hd"><b>${b.list.length} items</b></div><div class="bc-l">${Object.entries(g).sort((x, y) => y[1] - x[1]).slice(0, 4).map(([n, c]) => `${esc(n)} ${c}`).join(" · ")}</div><div class="mute">${when(b.list[0].t)} · ${fK(Math.round(tot))} tokens</div><div class="mute">${esc(who)}</div><div class="ft">Zoom in to see them one by one</div>`;
}
function enterFocus(si, id) {
  const a = D.sessions[si].agents.find((x) => x.id === id); if (!a) return;
  if (!FOCUS) FOCUS_PREV = target.slice();
  const same = FOCUS && FOCUS.si === si && FOCUS.id === id;
  FOCUS = { si, id }; syncFocusUi();
  if (!same) focus(a.start, a.end);
}
function exitFocus() { if (!FOCUS) return; FOCUS = null; syncFocusUi(); if (FOCUS_PREV) go(FOCUS_PREV); FOCUS_PREV = null; }
function backOut() {
  if (FOCUS) {
    const s = D.sessions[FOCUS.si], p = DETAIL[s.id]?.agents[FOCUS.id]?.parent;
    return p && p !== "main" && s.agents.some((x) => x.id === p) ? selectAgent(FOCUS.si, p) : selectSession(FOCUS.si);
  }
  return sel ? closeDrawer() : go(FULL);
}
const fbar = document.createElement("nav"); fbar.className = "bc tl-fbar"; fbar.hidden = true; wrap.parentNode.insertBefore(fbar, wrap);
const plotSw = document.createElement("span"); plotSw.className = "seg plot-sw";
plotSw.innerHTML = `<button data-plot="agents" title="One bar per subagent">Subagents</button><button data-plot="all" title="Every message and tool call, with the filters below">Everything</button>`;
pf.after(plotSw);
ctl.before(hint); hint.classList.add("hint-top");
const QUICK = [["1h", "Past hour"], ["4h", "Past 4 hours"], ["1d", "Past day"], ["1w", "Past week"], ["all", "Everything in the data"]];
const quick = document.createElement("span"); quick.className = "seg tq";
quick.innerHTML = QUICK.map(([k, t]) => `<button data-q="${k}" title="${t}">${k === "all" ? "All" : k}</button>`).join("");
picker.after(quick);
const START = clamp([NOW - HOUR, NOW]); dom = START.slice(); target = START.slice(); relKey = "1h"; live = true;
const tReset = document.createElement("button"); tReset.className = "tq-reset"; tReset.title = "Back to the starting view, the past hour, live"; tReset.innerHTML = "Reset time"; quick.after(tReset);
quick.addEventListener("click", (ev) => { const b = ev.target.closest("[data-q]"); if (!b) return; smartPrev = null; if (b.dataset.q === "all") { relKey = null; live = false; go(FULL); } else setRel(b.dataset.q); });
tReset.addEventListener("click", () => { smartPrev = null; relKey = "1h"; live = true; go(START); });
const near = (a, b) => Math.abs(a[0] - b[0]) < MIN && Math.abs(a[1] - b[1]) < MIN;
function syncTime() {
  if (typeof LEG_READY === "undefined" || !LEG_READY) return;
  quick.querySelectorAll("[data-q]").forEach((b) => b.classList.toggle("on", b.dataset.q === "all" ? near(target, FULL) : relKey === b.dataset.q));
  tReset.hidden = near(target, START);
}
const ALL_TOOLS = (() => { const c = {}; Object.values(DETAIL).forEach((S) => [S.main, ...Object.values(S.agents)].forEach((d) => (d?.steps || []).forEach((st) => (st.tools || []).forEach((t) => (c[t.n] = (c[t.n] || 0) + 1))))); return Object.entries(c).sort((a, b) => b[1] - a[1]); })();
const TOOL_NAMES = ALL_TOOLS.map(([n]) => n), KINDS = ["in", "msg", "note", "cmp"];
const famTools = (f) => TOOL_NAMES.filter((n) => familyOf(n) === f);
function syncFocusUi() {
  pf.hidden = !!FOCUS; plotSw.hidden = !!FOCUS;
  plotSw.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.plot === PLOT));
  if (!FOCUS) { fbar.hidden = true; return; }
  const s = D.sessions[FOCUS.si], S = DETAIL[s.id], chain = [];
  for (let id = FOCUS.id; id && id !== "main" && S?.agents[id] && !chain.includes(id); id = S.agents[id].parent) chain.unshift(id);
  fbar.innerHTML = `<a data-fb="all" title="Back to every session">${ICON_PROJ}<span>${esc(s.project)}</span></a>${ICON_CHEV}<a data-fb="ses" title="Back to the whole session">${ICON_SES}<span>${esc(s.title || s.id)}</span></a>${chain.map((c, i) => `${ICON_CHEV}${i === chain.length - 1 ? `<span class="cur">${ICON_AGT}<span>${esc(S.agents[c].description || c)}</span></span>` : `<a data-fb="${c}">${ICON_AGT}<span>${esc(S.agents[c].description || c)}</span></a>`}`).join("")}<span class="fb-hint">Only this subagent's calls · Esc goes back one level</span>`;
  fbar.hidden = false; fitCrumbs(fbar);
}
fbar.addEventListener("click", (ev) => {
  const t = ev.target.closest("[data-fb]"); if (!t || !FOCUS) return;
  const si = FOCUS.si, v = t.dataset.fb;
  if (v === "all") return closeDrawer();
  if (v === "ses") return selectSession(si);
  selectAgent(si, v);
});
plotSw.addEventListener("click", (ev) => { const b = ev.target.closest("[data-plot]"); if (!b) return; PLOT = b.dataset.plot; syncFocusUi(); render(); });
function cfChanged() { render(); drawLegCtl(); if (sel) { const top = drawer.scrollTop; openDrawer(); drawer.scrollTop = top; } }
document.addEventListener("keydown", (ev) => { if (ev.key !== "Escape" || ev.defaultPrevented || ev.target.closest?.("input,textarea,select")) return; if (LMENU) { LMENU = null; leg.dataset.h = ""; syncLegend(); return; } if (!FOCUS && !sel) return; ev.preventDefault(); backOut(); });
function dfFresh() { return { types: new Set(), tools: new Set(), min: 0, menu: false }; }
function fOn(F) { return F.hideK ? !!(F.hideK.size || F.hideT.size || F.min) : !!(F.types.size || F.tools.size || F.min); }
function fMatch(F, it) {
  if (F.hideK) {
    if (F.hideK.has(it.k) || (it.k === "tool" && F.hideT.has(it.tool))) return false;
    return !F.min || (it.v ?? 0) >= F.min;
  }
  const anyT = F.types.size, anyTool = F.tools.size;
  if ((anyT || anyTool) && !(F.types.has(it.k) || (anyTool && it.k === "tool"))) return false;
  if (it.k === "tool" && anyTool && !F.tools.has(it.tool)) return false;
  return !F.min || (it.v ?? 0) >= F.min;
}
function fDesc(F) {
  const L = KIND_L(), size = F.min ? `${fK(F.min)}+ tokens only` : "";
  if (!F.hideK) return [...[...F.types].map((k) => L[k]), ...[...F.tools].map(toolLabel), size].filter(Boolean).join(", ");
  const hid = [...[...F.hideK].map((k) => L[k]), ...[...F.hideT].map(toolLabel)];
  const shown = [...KINDS.filter((k) => !F.hideK.has(k)).map((k) => L[k]), ...TOOL_NAMES.filter((n) => !F.hideT.has(n)).map(toolLabel)];
  const list = (a) => (a.length > 4 ? `${a.slice(0, 4).join(", ")} and ${a.length - 4} more` : a.join(", "));
  return [hid.length ? (shown.length < hid.length ? `only ${list(shown)}` : `hiding ${list(hid)}`) : "", size].filter(Boolean).join("; ");
}
const TOK_STEPS = [0, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
function tokSel(v) { return `<select class="cf-sel" data-minsel title="Hide anything that added fewer tokens than this">${TOK_STEPS.map((n) => `<option value="${n}"${n === v ? " selected" : ""}>${n ? `${fK(n)}+` : "Any size"}</option>`).join("")}</select>`; }
function legKey(it) { return it.k === "tool" ? "f:" + familyOf(it.tool) : "k:" + it.k; }
const LEG_KIND = [["k:in", "Prompts", MSGC], ["k:msg", "Replies", INK], ["k:note", "Subagent reports", "oklch(70% 0.06 300)"], ["k:cmp", "Compactions", CMPC]];
var LEG_READY = true, LMENU = null;
let legChips = null, legCtl = null;
function legState(k) {
  if (k.startsWith("k:")) return CF.hideK.has(k.slice(2)) ? "off" : "on";
  const ts = famTools(k.slice(2)), hid = ts.filter((n) => CF.hideT.has(n)).length;
  return hid === 0 ? "on" : hid === ts.length ? "off" : "part";
}
function legMenu(f) {
  const ts = famTools(f);
  return `<div class="pfm lg-menu" data-lmenu>${ts.map((n) => `<div class="pfi" data-ltool="${esc(n)}"><b class="ck${CF.hideT.has(n) ? "" : " on"}"></b><b class="pn">${esc(toolLabel(n))}</b><button class="only" data-ltonly="${esc(n)}">only</button><em>${LEGTC[n] ? LEGTC[n].toLocaleString("en-US") : "—"}</em></div>`).join("")}<div class="pfh">Counts are what is in this window.</div></div>`;
}
function drawLegCtl() {
  if (!legCtl) return;
  legCtl.innerHTML = `<span class="lg-x">Tokens ${tokSel(CF.min)}</span>${fOn(CF) ? '<a class="lnk lg-all" data-lall>Show all</a>' : ""}`;
}
function syncLegend() {
  if (typeof LEG_READY === "undefined" || !LEG_READY) return;
  if (!(PLOT === "all" || FOCUS)) { if (leg.dataset.mode !== "agents") { leg.dataset.mode = "agents"; leg.dataset.h = ""; LMENU = null; drawLegend(); } return; }
  if (leg.dataset.mode !== "calls") { leg.dataset.mode = "calls"; leg.innerHTML = '<span class="lg-chips"></span><span class="lg-ctl"></span>'; legChips = leg.querySelector(".lg-chips"); legCtl = leg.querySelector(".lg-ctl"); drawLegCtl(); leg.dataset.h = ""; }
  const keys = [...LEG_KIND.map(([k, l, c]) => [k, l, c]), ...FAMILIES.map((f) => { const seen = [...(LEGT["f:" + f] || [])].map(toolLabel); return [`f:${f}`, f === "other" ? "Other tools" : seen.length ? (seen.length > 3 ? `${seen.slice(0, 3).join(" · ")} +${seen.length - 3}` : seen.join(" · ")) : famTools(f).slice(0, 3).map(toolLabel).join(" · "), FAMILY_COLOR[f]]; })]
    .filter(([k]) => LEGS[k] || legState(k) !== "on");
  const h = keys.map(([k, l, c]) => { const st = legState(k), fam = k.startsWith("f:") && famTools(k.slice(2)).length > 1;
    return `<span class="lg ${st}" data-lk="${k}" style="--c:${c}" title="${!CF.hideK.size && !CF.hideT.size ? "Click to focus on these. Click others to add them" : st === "off" ? "Click to add these" : "Click to remove these"}"><i></i>${esc(l)} <em>${(LEGS[k] || 0).toLocaleString("en-US")}</em>${fam ? `<b class="lg-car" data-lcar="${k.slice(2)}" title="Pick tools">${ICON_DOWN}</b>` : ""}<button class="lg-only" data-lonly="${k}">only</button>${fam && LMENU === k.slice(2) ? legMenu(LMENU) : ""}</span>`; }).join("")
    + `<span class="lg-note" title="Counts are marks in this window">${HIDDEN_LANES && !FOCUS ? `${HIDDEN_LANES} quiet sessions hidden · ` : ""}brighter = more tokens</span>`;
  if (leg.dataset.h === h) return;
  leg.dataset.h = h; legChips.innerHTML = h;
}
function onlyKey(k) {
  CF.hideK = new Set(KINDS); CF.hideT = new Set(TOOL_NAMES);
  if (k.startsWith("k:")) CF.hideK.delete(k.slice(2)); else famTools(k.slice(2)).forEach((n) => CF.hideT.delete(n));
}
function toggleKey(k) {
  if (!CF.hideK.size && !CF.hideT.size) return onlyKey(k);
  const st = legState(k);
  if (k.startsWith("k:")) { const v = k.slice(2); st === "off" ? CF.hideK.delete(v) : CF.hideK.add(v); }
  else famTools(k.slice(2)).forEach((n) => (st === "on" ? CF.hideT.add(n) : CF.hideT.delete(n)));
  if (CF.hideK.size >= KINDS.length && CF.hideT.size >= TOOL_NAMES.length) { CF.hideK.clear(); CF.hideT.clear(); }
}
leg.addEventListener("change", (ev) => { const t = ev.target.closest("[data-minsel]"); if (!t) return; CF.min = +t.value; cfChanged(); });
leg.addEventListener("click", (ev) => {
  if (leg.dataset.mode !== "calls") return;
  const t = ev.target.closest("[data-ltonly],[data-ltool],[data-lcar],[data-lonly],[data-lall],[data-lk]"); if (!t) return;
  const ds = t.dataset; ev.stopPropagation();
  if (ds.ltonly) { CF.hideK = new Set(KINDS); CF.hideT = new Set(TOOL_NAMES.filter((n) => n !== ds.ltonly)); }
  else if (ds.ltool) CF.hideT.has(ds.ltool) ? CF.hideT.delete(ds.ltool) : CF.hideT.add(ds.ltool);
  else if (ds.lcar) { LMENU = LMENU === ds.lcar ? null : ds.lcar; leg.dataset.h = ""; return syncLegend(); }
  else if (ds.lonly) onlyKey(ds.lonly);
  else if (ds.lall != null) { CF.hideK.clear(); CF.hideT.clear(); CF.min = 0; }
  else if (ds.lk) { if (ev.altKey) onlyKey(ds.lk); else toggleKey(ds.lk); }
  leg.dataset.h = ""; cfChanged();
});
document.addEventListener("pointerdown", (ev) => { if (LMENU && !ev.target.closest?.("[data-lmenu],[data-lcar]")) { LMENU = null; leg.dataset.h = ""; syncLegend(); } });
function fitCrumbs(nav) {
  nav.classList.remove("stack");
  nav.querySelectorAll(":scope > a, :scope > .cur").forEach((e) => e.style.removeProperty("--lvl"));
  const clipped = nav.scrollWidth > nav.clientWidth + 1 || [...nav.querySelectorAll(":scope > a > span, :scope > .cur > span")].some((sp) => sp.scrollWidth > sp.clientWidth + 1);
  if (!clipped) return;
  nav.classList.add("stack");
  nav.querySelectorAll(":scope > a, :scope > .cur").forEach((e, i) => e.style.setProperty("--lvl", i));
}
function revealItem(it) {
  if (!it || !sel) return;
  const find = () => (it.j != null && drawer.querySelector(`[data-st="${it.i}"][data-tj="${it.j}"]`)) || drawer.querySelector(`[data-st="${it.i}"]`);
  let row = find();
  if (!row && fOn(DF)) { DF = dfFresh(); openDrawer(); row = find(); }
  if (!row) return;
  row.open = true;
  if (it.j != null && !row.dataset.tj) { const sub = row.querySelectorAll(".sub")[it.j]; if (sub) sub.open = true; }
  highlight();
  const r = row.getBoundingClientRect(), dr = drawer.getBoundingClientRect();
  drawer.scrollTop += r.top - dr.top - Math.min(160, dr.height / 4);
  drawer.querySelectorAll(".st.flash").forEach((e) => e.classList.remove("flash"));
  row.classList.add("flash"); setTimeout(() => row.classList.remove("flash"), 2600);
}
PLOT = "all";

syncFocusUi();
restoreView().finally(() => setInterval(saveView, 400));
})();


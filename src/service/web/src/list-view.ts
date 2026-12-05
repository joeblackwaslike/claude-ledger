import type { StartupRow } from "../../src/startup/list";
import { esc, int, pct, when } from "./format";
import { rowKey, type ViewState } from "./state";

const REASONS: Partial<Record<StartupRow["status"], string>> = {
  "no-first-reply": "no first reply in ledger",
  "no-request": "no request record",
  "too-large": "first request is larger than 4 MB, so it isn't itemized",
  "transcript-missing": "transcript deleted by Claude Code",
  error: "couldn't read the transcript",
};

const short = (id: string | null) => (id === null ? "—" : id.slice(0, 8));

function rowHtml(r: StartupRow, sub: boolean, selected: boolean): string {
  const reason = REASONS[r.status];
  const spike = r.spike === null ? "" : `<span class="tag spike">▲ ${r.spike.toFixed(1)}×</span>`;
  const cls = ["row", selected ? "selected" : "", r.spike === null ? "" : "spiked"].join(" ");
  const kindCells = sub
    ? `<span class="dim">${esc(r.agentType ?? "—")}</span><span class="dim mono">${esc(short(r.parentSessionId))}</span>`
    : "";
  return `<button type="button" class="${cls}" data-key="${esc(rowKey(r))}" aria-pressed="${selected}">
<span class="mono">${esc(when(r.ts))}</span>
<span class="ell">${esc(r.project ?? "(no project)")}</span>${kindCells}
<span class="ell dim">${esc(r.model ?? "—")}</span>
<span class="num">${int(r.startup)}${spike}</span>
<span class="num dim">${pct(r.cacheReadShare)}</span>
<span class="num dim">${int(r.turns)}</span>
${reason ? `<span class="why">${esc(reason)}</span>` : ""}</button>`;
}

export type ListModel = {
  state: ViewState;
  rows: StartupRow[];
  total: number;
  selected: string | null;
  loading: boolean;
  error: string | null;
};

/** Renders the startup list, or its loading, error and empty states, into `host`. */
export function renderList(host: HTMLElement, m: ListModel): void {
  const sub = m.state.kind === "subagent";
  const noun = sub ? "subagents" : "sessions";
  host.className = `list ${sub ? "sub" : ""}`;
  if (m.error !== null) {
    host.innerHTML = `<p class="empty err">${esc(m.error)}</p>`;
    return;
  }
  if (m.loading && m.total === 0) {
    host.innerHTML = `<p class="empty">Loading…</p>`;
    return;
  }
  if (m.total === 0) {
    host.innerHTML = `<p class="empty">No ${noun} in this range.</p>`;
    return;
  }
  if (m.rows.length === 0) {
    host.innerHTML = `<p class="empty">No ${noun} match the filters.</p>`;
    return;
  }
  const head = `<div class="head"><span>Started</span><span>Project</span>${
    sub ? "<span>Agent</span><span>Parent</span>" : ""
  }<span>Model</span><span class="r">Startup</span><span class="r">Cache read</span><span class="r">Turns</span></div>`;
  host.innerHTML = head + m.rows.map((r) => rowHtml(r, sub, rowKey(r) === m.selected)).join("");
}

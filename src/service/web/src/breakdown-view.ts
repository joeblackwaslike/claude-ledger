import type { StartupRow } from "../../src/startup/list";
import type { Breakdown, Progress } from "../../src/startup/types";
import { failureText, getJson } from "./api";
import {
  byTokensDesc,
  cardOrder,
  checkTone,
  friendlyFailure,
  groupShare,
  listingRowOrder,
  pollDelay,
} from "./breakdown-model";
import { esc, int, k, pct, when } from "./format";
import { disclosure, mountOutput, rowAttrs } from "./output-view";
import { mountTips } from "./tips-view";

const short = (id: string) => id.slice(0, 8);
const tilde = (label: string) => label.replace(/^\/Users\/[^/]+\//, "~/");

const SOURCE_HINTS: Record<string, string> = {
  "your skills": "your skills (~/.claude/skills)",
  "your commands": "your commands (~/.claude/commands)",
};

const width = (tokens: number, of: number | null) =>
  of === null || of <= 0 ? 0 : Math.min(100, Math.max(0, (tokens / of) * 100));

const bar = (tokens: number, of: number | null) =>
  `<i style="width:${width(tokens, of).toFixed(2)}%"></i>`;

function titleLine(b: Breakdown, row: StartupRow | null): string {
  const date = b.ts === null ? "—" : when(b.ts);
  if (b.agentId !== null) {
    const type = row?.agentType ?? short(b.agentId);
    const parent = row?.parentSessionId ? ` · dispatched by ${short(row.parentSessionId)}` : "";
    return `Subagent startup · ${type}${parent} · ${date}`;
  }
  const project = row ? `${row.project ?? "(no project)"} · ` : "";
  return `Startup cost · ${project}${short(b.sessionId)} · ${date}`;
}

function sourceLabel(source: string): string {
  const plugin = /^plugin · (.+)$/.exec(source);
  if (plugin) return `${esc(plugin[1] ?? "")}<b class="tag">plugin</b>`;
  return esc(SOURCE_HINTS[source] ?? source);
}

function listingsCard(b: Breakdown, groupTokens: number): string {
  const l = b.listings;
  if (l === null) return "";
  const listRows = listingRowOrder(l.rows);
  const max = Math.max(0, ...listRows.map((r) => r.tokens));
  const rows = listRows
    .map(
      (r) =>
        `<div class="lc-g lc-row"${rowAttrs("Listings", r.name, r.tokens)}><span>${disclosure(esc(r.name))}</span><span class="r dim">${int(r.count)}</span><span class="r num">${int(r.tokens)}</span><span class="bar">${bar(r.tokens, max)}</span></div>`,
    )
    .join("");
  const blocks = l.bySource
    .map((s) => {
      const noun = s.listing === "skill" ? "skills" : "commands";
      const top = Math.max(0, ...s.rows.map((r) => r.tokens));
      const body = byTokensDesc(s.rows)
        .map(
          (r) =>
            `<div class="lc-g lc-row"${rowAttrs(s.listing, r.source, r.tokens)}><span>${disclosure(sourceLabel(r.source))}</span><span class="r dim">${int(r.entries)}</span><span class="r num">${int(r.tokens)}</span><span class="bar">${bar(r.tokens, top)}</span></div>`,
        )
        .join("");
      return `<div class="lc-gap"></div><div class="lc-g lc-head"><span>${esc(s.listing === "skill" ? "Skill" : "Command")} listing by source</span><span class="r">${noun}</span><span class="r">tokens</span><span>relative size</span></div>${body}`;
    })
    .join("");
  const note =
    l.header >= 0
      ? `${int(l.header)} more tokens are the one header line Claude Code puts above skills and commands, which it lists together.`
      : `The sources add up to ${int(-l.header)} more tokens than the combined skill and command listing.`;
  return `<section class="grp lc"><div class="lc-title"><span>Listings</span><span class="num">${k(groupTokens)} · ${pct(groupShare(groupTokens, b.recorded))}</span></div><div class="lc-g lc-head"><span>Listing</span><span class="r">count</span><span class="r">tokens</span><span>relative size</span></div>${rows}${blocks}<p class="lc-note">${note}</p></section>`;
}

function groupCard(g: Breakdown["groups"][number], b: Breakdown): string {
  const of = b.recorded ?? b.counted;
  const rows = g.rows
    .map(
      (r) =>
        `<tr${rowAttrs(g.group, r.label, r.tokens)}><td>${disclosure(esc(tilde(r.label)))}</td><td class="n">${k(r.tokens)}</td><td class="bar">${bar(r.tokens, of)}</td></tr>`,
    )
    .join("");
  return `<details class="grp" open><summary>${esc(g.group)}<span>${k(g.tokens)} · ${pct(groupShare(g.tokens, b.recorded))}</span></summary><div class="tw"><table>${rows}</table></div></details>`;
}

const TONE_MARK = { ok: "✓", bad: "✗", none: "—" } as const;

function tiles(b: Breakdown): string {
  const tone = checkTone(b);
  return `<div class="tiles"><div class="tile"><b>${int(b.counted)}</b><span>counted configuration (count_tokens)</span></div><div class="tile"><b>${int(b.recorded)}</b><span>recorded size from the ledger</span></div><div class="tile"><b class="${tone}">${TONE_MARK[tone]}</b><span class="${tone}">${esc(b.check.text)}</span></div></div>`;
}

function notSent(b: Breakdown): string {
  const t = b.notCounted.tokens;
  const labels = b.notCounted.labels.length
    ? esc(b.notCounted.labels.join(" · "))
    : "nothing held back";
  const value = t === null ? `— <span class="dim">no recorded size to compare</span>` : int(t);
  return `<p class="foot"><b>Not sent for counting</b> ${value} · ${labels}</p>`;
}

const SHOW_ALL_BAR = `<p class="outbar"><button type="button" class="btn" data-show-all aria-expanded="false">Show all text</button></p><div data-out-all></div>`;

/** Renders one breakdown as HTML; the title uses the list row's project, agent type and parent when the row is known. */
export function breakdownHtml(b: Breakdown, row: StartupRow | null): string {
  const head = `<h1>${esc(titleLine(b, row))}</h1><p class="sub0">${esc(b.model ?? "—")} · first request${b.status === "ok" ? " · counts from count_tokens" : ""}</p>`;
  if (b.status !== "ok") {
    const reason = b.reason ?? b.check.text;
    return `${head}<div class="tiles"><div class="tile"><b>${int(b.recorded)}</b><span>recorded size from the ledger</span></div></div><p class="empty err">${esc(reason)}</p>${SHOW_ALL_BAR}`;
  }
  const cards = cardOrder(b)
    .map((g) =>
      g.group === "Listings" && b.listings !== null ? listingsCard(b, g.tokens) : groupCard(g, b),
    )
    .join("");
  const framing = `<p class="foot"><b>Request framing</b> ${int(b.framing)} · total minus the sum of the pieces: message and tool-use wrapping.</p>`;
  return `${head}${tiles(b)}${SHOW_ALL_BAR}${cards}${framing}${notSent(b)}`;
}

type Phase =
  | { kind: "loading" }
  | { kind: "progress"; progress: Progress }
  | { kind: "error"; message: string }
  | { kind: "done"; breakdown: Breakdown };

/** Renders a breakdown failure as a plain sentence, keeping the raw reason in a tooltip, with a retry button. */
export function errorHtml(raw: string): string {
  const { text, detail } = friendlyFailure(raw);
  const title = detail === null ? "" : ` title="${esc(detail)}"`;
  return `<p class="empty err"${title}>${esc(text)}</p><p class="retry"><button type="button" class="btn" data-retry>Retry</button></p>`;
}

function paneHtml(phase: Phase, row: StartupRow | null): string {
  switch (phase.kind) {
    case "loading":
      return `<p class="empty">Loading…</p>`;
    case "progress":
      return phase.progress.total === 0
        ? `<p class="empty">Measuring…</p>`
        : `<p class="empty">Measuring… ${int(phase.progress.done)} of ${int(phase.progress.total)} pieces</p>`;
    case "error":
      return `${errorHtml(phase.message)}${SHOW_ALL_BAR}`;
    case "done":
      return breakdownHtml(phase.breakdown, row);
  }
}

/** Mounts the breakdown pane on `host` and returns `show`, which loads (and polls) the breakdown for the selected row key and cancels whatever was loading before; calling it again for the same key only refreshes the title context. */
export function mountPane(host: HTMLElement) {
  let key: string | null = null;
  let row: StartupRow | null = null;
  let phase: Phase = { kind: "loading" };
  let run = 0;
  let rowSig = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let output: ReturnType<typeof mountOutput> | null = null;
  let tips: ReturnType<typeof mountTips> | null = null;

  const paint = () => {
    if (key === null) {
      host.classList.remove("bd");
      host.innerHTML = `<p class="empty">Select a session to see its startup breakdown.</p>`;
      return;
    }
    host.classList.toggle("bd", phase.kind === "done");
    host.innerHTML = paneHtml(phase, row);
    if (phase.kind === "done") void tips?.refresh();
  };

  async function fetchOnce(mine: number, k0: string) {
    const [session, agent] = k0.split("/");
    const q = new URLSearchParams({ session: session ?? "" });
    if (agent) q.set("agent", agent);
    try {
      const r = await getJson<Breakdown & Progress & { error?: string }>(`startup/breakdown?${q}`);
      if (mine !== run) return;
      if (r.status === 200) phase = { kind: "done", breakdown: r.body };
      else if (r.status === 202) {
        phase = { kind: "progress", progress: { done: r.body.done, total: r.body.total } };
        timer = setTimeout(() => void fetchOnce(mine, k0), pollDelay);
      } else
        phase = { kind: "error", message: r.body.error ?? `The service answered ${r.status}.` };
    } catch (e) {
      if (mine !== run) return;
      console.error("Breakdown request failed", e);
      phase = { kind: "error", message: failureText(e) };
    }
    paint();
  }

  function start() {
    clearTimeout(timer);
    const mine = ++run;
    phase = { kind: "loading" };
    const [session, agent] = (key ?? "").split("/");
    output = key === null ? null : mountOutput(host, session ?? "", agent || null);
    tips?.stop();
    tips = key === null ? null : mountTips(host, session ?? "", agent || null);
    paint();
    if (key !== null) void fetchOnce(mine, key);
  }

  host.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement;
    if (target.closest("[data-retry]")) return start();
    if (target.closest("[data-show-all]")) return void output?.showAll();
    const row = target.closest("[data-row]");
    if (row && target.closest("[aria-expanded]"))
      void output?.toggleRow(
        row.getAttribute("data-label") ?? "",
        row.getAttribute("data-scope") ?? "",
      );
  });

  return (next: string | null, nextRow: StartupRow | null) => {
    row = nextRow;
    const sig = JSON.stringify([nextRow?.project, nextRow?.agentType, nextRow?.parentSessionId]);
    if (next === key && next !== null) {
      if (sig !== rowSig) paint();
      rowSig = sig;
      return;
    }
    rowSig = sig;
    key = next;
    start();
  };
}

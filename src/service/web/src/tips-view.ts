import type { TipView } from "../../src/startup/tips";
import { failureText, getJson } from "./api";
import { esc, int } from "./format";

type Native = {
  webkit?: { messageHandlers?: { ledgerApply?: { postMessage(message: unknown): void } } };
  ledgerTipsChanged?: () => Promise<void>;
};

const native = () => globalThis as unknown as Native;

const STATE_TEXT: Record<Exclude<TipView["state"], "overridden">, string> = {
  "not-set": "Not set",
  set: "Already set",
  "set-after-session": "Set after this session started; new sessions won't have this row.",
  admin: "Set by your admin",
};

const stateText = (t: TipView) =>
  t.state === "overridden"
    ? `Overridden by ${t.overriddenBy ?? "a higher-priority"} settings`
    : STATE_TEXT[t.state];

const savingText = (t: TipView) =>
  t.saving === null ? "part of this row" : `saves ${int(t.saving)} tokens in this session`;

const locationText = (l: NonNullable<TipView["locations"]>[number]) => {
  if (l.scope === "user") return "Your user settings";
  if (l.scope === "local")
    return l.applicable ? "This project (local)" : "This project (local, edit it yourself)";
  if (l.scope === "project") return "This project (shared settings.json, edit it yourself)";
  return "Your admin's settings";
};

const locationsHtml = (t: TipView) =>
  t.locations && t.locations.length > 0
    ? `<ul class="dim" data-locations>${t.locations.map((l) => `<li>${esc(locationText(l))}</li>`).join("")}</ul>`
    : "";

function tipHtml(t: TipView, canApply: boolean): string {
  const warning = t.warning ? `<p class="tip-warn">${esc(t.warning)}</p>` : "";
  const scope = t.scopes.includes("user") ? "user" : "local";
  const apply =
    canApply && t.apply
      ? `<button type="button" class="tip-apply" data-apply data-tip="${esc(t.id)}" data-scope="${scope}">Apply</button>`
      : "";
  return `<li class="tip"><div class="tip-head"><b>${esc(t.title)}</b>${apply}</div><p>Removes ${esc(t.removes)} · ${esc(savingText(t))}</p>${warning}${locationsHtml(t)}<p class="dim">${esc(stateText(t))}</p><p class="dim"><a href="${esc(t.docUrl)}" target="_blank" rel="noopener noreferrer">Docs</a> · checked against Claude Code ${esc(t.verifiedVersion)}</p></li>`;
}

const rowKey = (row: Element) =>
  `${row.getAttribute("data-scope")}\u0000${row.getAttribute("data-label")}`;

function holder(row: Element, inner: string): HTMLElement {
  if (row.tagName === "TR") {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 3;
    td.innerHTML = inner;
    tr.append(td);
    return tr;
  }
  const div = document.createElement("div");
  div.innerHTML = inner;
  return div;
}

/** Shows the trim tips for one session/agent under the breakdown rows in `host` and posts Apply requests to the native app when it is present. `refresh` re-fetches and repaints; `stop` cancels any repaint still in flight and unhooks `window.ledgerTipsChanged`. */
export function mountTips(
  host: HTMLElement,
  session: string,
  agent: string | null,
  reenableMs = 5000,
) {
  const openRows = new Set<string>();
  let stopped = false;
  let run = 0;

  const clear = () => {
    for (const el of host.querySelectorAll("[data-tips]")) el.remove();
  };

  function paint(tips: TipView[]) {
    clear();
    const canApply = native().webkit?.messageHandlers?.ledgerApply !== undefined;
    for (const row of host.querySelectorAll("[data-row]")) {
      const label = row.getAttribute("data-label");
      const mine = tips.filter((t) => label !== null && t.rows.includes(label));
      if (mine.length === 0) continue;
      const key = rowKey(row);
      const expanded = openRows.has(key);
      const chip = `<button type="button" class="tips-chip" data-tips-chip aria-expanded="${expanded}">${mine.length} ${mine.length === 1 ? "tip" : "tips"}</button>`;
      const list = `<ul class="tips-list" data-tips-list${expanded ? "" : " hidden"}>${mine.map((t) => tipHtml(t, canApply)).join("")}</ul>`;
      const el = holder(row, `${chip}${list}`);
      el.setAttribute("data-tips", "");
      el.classList.add("tips");
      wire(el, key);
      const after = row.nextElementSibling?.hasAttribute("data-detail")
        ? row.nextElementSibling
        : row;
      after.after(el);
    }
  }

  function wire(el: HTMLElement, key: string) {
    const chip = el.querySelector("[data-tips-chip]");
    const list = el.querySelector("[data-tips-list]");
    chip?.addEventListener("click", () => {
      const open = chip.getAttribute("aria-expanded") !== "true";
      chip.setAttribute("aria-expanded", String(open));
      list?.toggleAttribute("hidden", !open);
      if (open) openRows.add(key);
      else openRows.delete(key);
    });
    for (const button of el.querySelectorAll("[data-apply]"))
      button.addEventListener("click", () => {
        button.setAttribute("disabled", "");
        setTimeout(() => button.removeAttribute("disabled"), reenableMs);
        native().webkit?.messageHandlers?.ledgerApply?.postMessage({
          tipId: button.getAttribute("data-tip"),
          session,
          agent,
          scope: button.getAttribute("data-scope"),
        });
      });
  }

  let loadedOnce = false;

  const clearStatus = () => {
    for (const el of host.querySelectorAll("[data-tips-status]")) el.remove();
  };

  function showFailure() {
    clearStatus();
    const line = document.createElement("p");
    line.className = "empty err";
    line.setAttribute("data-tips-status", "");
    line.textContent = loadedOnce ? "Couldn't refresh tips. " : "Couldn't load trim tips. ";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn";
    retry.textContent = "Retry";
    retry.addEventListener("click", () => void refresh());
    line.append(retry);
    const bar = host.querySelector(".outbar");
    if (bar) bar.before(line);
    else host.append(line);
  }

  async function refresh() {
    const mine = ++run;
    const q = new URLSearchParams({ session });
    if (agent) q.set("agent", agent);
    try {
      const r = await getJson<{ tips?: TipView[]; reason?: string }>(`startup/tips?${q}`);
      if (stopped || mine !== run) return;
      if (!r.body.reason && r.status !== 200) {
        console.error("Tips request answered", r.status);
        return showFailure();
      }
      clearStatus();
      loadedOnce = true;
      paint(r.body.reason ? [] : (r.body.tips ?? []));
    } catch (e) {
      if (stopped || mine !== run) return;
      console.error("Tips request failed", failureText(e), e);
      showFailure();
    }
  }

  function stop() {
    stopped = true;
    if (native().ledgerTipsChanged === refresh) delete native().ledgerTipsChanged;
  }

  native().ledgerTipsChanged = refresh;
  return { refresh, stop };
}

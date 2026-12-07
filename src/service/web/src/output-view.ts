import type { OutputPiece } from "../../src/startup/output";
import { failureText, getJson } from "./api";
import { esc, int } from "./format";

type Loaded = { ok: true; pieces: OutputPiece[] } | { ok: false; message: string; retry: boolean };

const REASONS: Record<string, string> = {
  "transcript-missing": "This session's log is no longer on disk.",
  "no-request": "This session has no startup request to show.",
  "unknown-session": "This session isn't in the ledger.",
};

const STALE = "This text changed since the session was profiled.";

const keyOf = (scope: string, label: string) => `${scope}\u0000${label}`;
const scopeOf = (p: OutputPiece) => p.listing ?? p.group;

/** Wraps a row's label in the button that opens its text. */
export const disclosure = (inner: string) =>
  `<button type="button" class="disc" aria-expanded="false">${inner}</button>`;

/** Returns the attributes that identify a breakdown row: its group (or listing kind for source rows), its label, and its tokens. */
export const rowAttrs = (scope: string, label: string, tokens: number) =>
  ` data-row data-scope="${esc(scope)}" data-label="${esc(label)}" data-tokens="${tokens}"`;

async function fetchPieces(session: string, agent: string | null): Promise<Loaded> {
  const q = new URLSearchParams({ session });
  if (agent) q.set("agent", agent);
  try {
    const r = await getJson<{ pieces?: OutputPiece[]; reason?: string }>(`startup/output?${q}`);
    if (r.body.pieces) return { ok: true, pieces: r.body.pieces };
    const reason = r.body.reason ?? "";
    return {
      ok: false,
      message: REASONS[reason] ?? `The service answered ${r.status}.`,
      retry: !(reason in REASONS),
    };
  } catch (e) {
    return { ok: false, message: failureText(e), retry: true };
  }
}

function commandListing(label: string, scope: string, pieces: OutputPiece[]): OutputPiece | null {
  if (label !== "Command listing" || scope !== "Listings") return null;
  const sources = pieces.filter((p) => p.listing === "command");
  if (sources.length === 0) return null;
  const text = sources.map((p) => `${p.label}\n${p.text}`).join("\n\n");
  return { group: "Listings", label, hash: null, text, stale: false };
}

function note(text: string, className = "empty"): HTMLElement {
  const p = document.createElement("p");
  p.className = className;
  p.textContent = text;
  return p;
}

function body(p: OutputPiece): HTMLElement[] {
  const pre = document.createElement("pre");
  pre.textContent = p.text;
  return p.stale ? [note(STALE, "stale"), pre] : [pre];
}

function detailFor(row: Element): { el: HTMLElement; slot: HTMLElement } {
  if (row.tagName === "TR") {
    const el = document.createElement("tr");
    const slot = document.createElement("td");
    slot.colSpan = 3;
    el.append(slot);
    el.setAttribute("data-detail", "");
    el.className = "piece";
    return { el, slot };
  }
  const el = document.createElement("div");
  el.setAttribute("data-detail", "");
  el.className = "piece";
  return { el, slot: el };
}

/** Wires the text viewer for one session/agent into `host`. Nothing is fetched until a row opens or `showAll` runs; the answer is then kept for this selection. */
export function mountOutput(host: HTMLElement, session: string, agent: string | null) {
  let loaded: Promise<Loaded> | null = null;
  const load = () => {
    loaded ??= fetchPieces(session, agent).then((r) => {
      if (!r.ok && r.retry) loaded = null;
      return r;
    });
    return loaded;
  };

  const rows = () => [...host.querySelectorAll("[data-row]")];
  const findRow = (label: string, scope: string) =>
    rows().find(
      (r) => r.getAttribute("data-label") === label && r.getAttribute("data-scope") === scope,
    );

  async function toggleRow(label: string, scope: string) {
    const row = findRow(label, scope);
    const button = row?.querySelector("[aria-expanded]");
    if (!row || !button) return;
    const next = row.nextElementSibling;
    if (button.getAttribute("aria-expanded") === "true") {
      button.setAttribute("aria-expanded", "false");
      if (next?.hasAttribute("data-detail")) next.remove();
      return;
    }
    button.setAttribute("aria-expanded", "true");
    const { el, slot } = detailFor(row);
    slot.append(note("Loading…"));
    row.after(el);
    const r = await load();
    if (!r.ok) return slot.replaceChildren(note(r.message, "empty err"));
    const found =
      commandListing(label, scope, r.pieces) ??
      r.pieces.find((p) => keyOf(scopeOf(p), p.label) === keyOf(scope, label));
    slot.replaceChildren(...(found ? body(found) : [note("No text for this row.")]));
  }

  async function showAll() {
    const button = host.querySelector("[data-show-all]");
    const slot = host.querySelector("[data-out-all]");
    if (!button || !slot) return;
    if (button.getAttribute("aria-expanded") === "true") {
      button.setAttribute("aria-expanded", "false");
      slot.replaceChildren();
      return;
    }
    button.setAttribute("aria-expanded", "true");
    slot.replaceChildren(note("Loading…"));
    const r = await load();
    if (button.getAttribute("aria-expanded") !== "true") return;
    if (!r.ok) return slot.replaceChildren(note(r.message, "empty err"));
    const tokens = new Map(
      rows().map((row) => [
        keyOf(row.getAttribute("data-scope") ?? "", row.getAttribute("data-label") ?? ""),
        Number(row.getAttribute("data-tokens")),
      ]),
    );
    slot.replaceChildren(
      ...r.pieces.map((p) => {
        const section = document.createElement("section");
        section.className = "piece";
        const h = document.createElement("h3");
        const n = tokens.get(keyOf(scopeOf(p), p.label));
        h.textContent = `${p.group} · ${p.label}${n === undefined ? "" : ` · ${int(n)} tokens`}`;
        section.append(h, ...body(p));
        return section;
      }),
    );
  }

  return { toggleRow, showAll };
}

export type Focus = {
  selector: string;
  value: string | null;
  start: number | null;
  end: number | null;
};

type Probe = { dataset: Record<string, string | undefined>; matches(selector: string): boolean };

const IDENTITY_KEYS = ["key", "pop", "kind", "sort", "shift", "preset", "clear"] as const;
const quote = (v: string) => v.replace(/["\\]/g, "\\$&");

/** Returns a selector that finds a rebuilt copy of `el` by its data-* identity, or null when it has none. */
export function focusSelector(el: Probe): string | null {
  const d = el.dataset;
  if (d.col !== undefined) return `[data-col="${quote(d.col)}"][data-end="${quote(d.end ?? "")}"]`;
  for (const k of IDENTITY_KEYS) {
    const v = d[k];
    if (v !== undefined) return `[data-${k}="${quote(v)}"]`;
  }
  if (el.matches(".range-in")) return ".range-in";
  return el.matches(".project") ? ".project" : null;
}

/** Records which control inside `host` has focus, with its text and caret, so a redraw can put it back. */
export function focusSnapshot(host: HTMLElement): Focus | null {
  const a = document.activeElement;
  if (!(a instanceof HTMLElement) || !host.contains(a)) return null;
  const selector = focusSelector(a);
  if (selector === null) return null;
  const input = a instanceof HTMLInputElement ? a : null;
  return {
    selector,
    value: input ? input.value : null,
    start: input?.type === "text" ? input.selectionStart : null,
    end: input?.type === "text" ? input.selectionEnd : null,
  };
}

/** Puts focus, text and caret back on the rebuilt control a snapshot named. */
export function restoreFocus(host: HTMLElement, kept: Focus | null): void {
  const el = kept ? host.querySelector<HTMLElement>(kept.selector) : null;
  if (!kept || !el) return;
  if (el instanceof HTMLInputElement && kept.value !== null) el.value = kept.value;
  el.focus();
  if (el instanceof HTMLInputElement && kept.start !== null && kept.end !== null)
    el.setSelectionRange(kept.start, kept.end);
}

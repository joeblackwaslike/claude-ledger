import { focusSnapshot, restoreFocus } from "./focus";
import { esc, stamp } from "./format";
import { PRESETS, parseRange, shift } from "./range";
import { COLUMNS, type Column, type ViewState } from "./state";

export type ControlsModel = {
  state: ViewState;
  projects: (string | null)[];
  projectsError: boolean;
};
type Open = "range" | "filters" | null;

/** The project name the service and the page both use for sessions that have no project. */
export const NO_PROJECT = "(no project)";
const FILTER_LABELS: Record<Column, string> = {
  startup: "Startup tokens",
  cacheWrite: "Cache write",
  input: "Input",
  output: "Output",
  turns: "Turns",
};

const seg = (name: string, cur: string, opts: [string, string][]) =>
  `<span class="seg" role="group" aria-label="${name}">${opts
    .map(
      ([v, l]) =>
        `<button type="button" data-${name}="${v}" aria-pressed="${cur === v}">${l}</button>`,
    )
    .join("")}</span>`;

function rangeHtml(s: ViewState, open: boolean, bad: boolean): string {
  const label =
    s.from === null || s.to === null
      ? "Loading…"
      : `${stamp(Date.parse(s.from))} – ${stamp(Date.parse(s.to))}`;
  return `<span class="pop-wrap"><span class="nav"><button type="button" data-shift="-1" title="One window earlier" aria-label="Earlier">‹</button><button type="button" class="pop-btn" data-pop="range" aria-expanded="${open}">${label}</button><button type="button" data-shift="1" title="One window later" aria-label="Later">›</button></span>
<div class="pop" ${open ? "" : "hidden"}><input class="range-in" aria-label="Time range" placeholder="Type a range" autocomplete="off">
<span class="hint ${bad ? "bad" : ""}">${bad ? "Couldn't read that range." : "Try 3h, 45m, 2d, yesterday, or Nov 12 9am - 5pm. Enter to apply."}</span>
<div class="presets">${PRESETS.map((p) => `<button type="button" data-preset="${p.key}">${p.label}</button>`).join("")}</div></div></span>`;
}

function filtersHtml(s: ViewState, open: boolean): string {
  const active = COLUMNS.filter((c) => s.filters[c]).length;
  const rows = COLUMNS.map((c) => {
    const b = s.filters[c];
    return `<div class="frow"><span>${FILTER_LABELS[c]}</span><input type="number" min="0" data-col="${c}" data-end="min" placeholder="min" aria-label="${FILTER_LABELS[c]} minimum" value="${b?.min ?? ""}"><input type="number" min="0" data-col="${c}" data-end="max" placeholder="max" aria-label="${FILTER_LABELS[c]} maximum" value="${b?.max ?? ""}"></div>`;
  }).join("");
  return `<span class="pop-wrap"><button type="button" class="pop-btn" data-pop="filters" aria-expanded="${open}">Filters${active ? ` · ${active}` : ""}</button>
<div class="pop" ${open ? "" : "hidden"}>${rows}<button type="button" data-clear="1">Clear filters</button></div></span>`;
}

/** Wires the controls bar into `host` and returns a function that redraws it from the current model; every change goes through `set` as a state patch. */
export function mountControls(
  host: HTMLElement,
  get: () => ControlsModel,
  set: (patch: Partial<ViewState>) => void,
  retryProjects: () => void,
): () => void {
  let open: Open = null;
  let bad = false;
  let focusRange = false;

  const render = () => {
    const { state: s, projects, projectsError } = get();
    const opts = projects
      .map((p) => (p === null ? NO_PROJECT : p))
      .map(
        (p) => `<option value="${esc(p)}" ${p === s.project ? "selected" : ""}>${esc(p)}</option>`,
      );
    const known = s.project === null || projects.some((p) => (p ?? NO_PROJECT) === s.project);
    if (!known && s.project !== null)
      opts.unshift(`<option value="${esc(s.project)}" selected>${esc(s.project)}</option>`);
    const kept = focusSnapshot(host);
    host.innerHTML = `${rangeHtml(s, open === "range", bad)}
<select class="project" aria-label="Project"><option value="">All projects</option>${opts.join("")}</select>${
      projectsError
        ? `<span class="note err" role="status">Couldn't load the project list. <button type="button" data-retry-projects="1">Retry</button></span>`
        : ""
    }
${seg("kind", s.kind, [
  ["session", "Sessions"],
  ["subagent", "Subagents"],
])}
${seg("sort", s.sort, [
  ["tokens", "By tokens"],
  ["time", "By time"],
])}
${filtersHtml(s, open === "filters")}`;
    if (focusRange) {
      focusRange = false;
      host.querySelector<HTMLInputElement>(".range-in")?.focus();
    } else restoreFocus(host, kept);
  };

  const applyRange = (r: [number, number] | null) => {
    bad = r === null;
    if (r === null) return render();
    open = null;
    set({
      from: new Date(r[0]).toISOString(),
      to: new Date(r[1]).toISOString(),
      moving: false,
    });
  };

  const readFilters = (): ViewState["filters"] => {
    const out: ViewState["filters"] = {};
    for (const c of COLUMNS) {
      const val = (end: string) => {
        const v = host.querySelector<HTMLInputElement>(
          `[data-col="${c}"][data-end="${end}"]`,
        )?.value;
        return v === undefined || v === "" || Number.isNaN(Number(v)) ? undefined : Number(v);
      };
      const min = val("min");
      const max = val("max");
      if (min !== undefined || max !== undefined)
        out[c] = { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
    }
    return out;
  };

  host.addEventListener("click", (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>("button");
    if (!el) return;
    const { state: s } = get();
    const d = el.dataset;
    if (d.pop) {
      open = open === d.pop ? null : (d.pop as Open);
      bad = false;
      focusRange = open === "range";
      return render();
    }
    if (d.retryProjects) return retryProjects();
    if (d.kind) return set({ kind: d.kind as ViewState["kind"], sel: null });
    if (d.sort) return set({ sort: d.sort as ViewState["sort"] });
    if (d.clear) return set({ filters: {} });
    if (d.preset) {
      const p = PRESETS.find((x) => x.key === d.preset);
      return p ? applyRange(p.range(Date.now())) : undefined;
    }
    if (d.shift && s.from !== null && s.to !== null)
      return applyRange(shift([Date.parse(s.from), Date.parse(s.to)], d.shift === "1" ? 1 : -1));
  });

  host.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && open) {
      open = null;
      render();
    } else if (ev.key === "Enter" && (ev.target as HTMLElement).matches(".range-in"))
      applyRange(parseRange((ev.target as HTMLInputElement).value, Date.now()));
  });

  host.addEventListener("change", (ev) => {
    const el = ev.target as HTMLElement;
    if (el.matches(".project"))
      set({ project: (el as HTMLSelectElement).value || null, sel: null });
    else if (el.matches("[data-col]")) set({ filters: readFilters() });
  });

  document.addEventListener("click", (ev) => {
    if (open && !(ev.target as HTMLElement).closest(".pop-wrap")) {
      open = null;
      render();
    }
  });

  return render;
}

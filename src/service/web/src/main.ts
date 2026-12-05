import { getJson, type ProjectsResponse, type StartupResponse } from "./api";
import { mountPane } from "./breakdown-view";
import { mountControls } from "./controls-view";
import { focusSnapshot, restoreFocus } from "./focus";
import { esc } from "./format";
import { renderList } from "./list-view";
import { applyFilters, decodeHash, encodeHash, rowKey, type ViewState } from "./state";

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let state: ViewState = decodeHash(location.hash);
let projects: (string | null)[] = [];
let data: StartupResponse | null = null;
let dataKey = "";
let dataKind: ViewState["kind"] = state.kind;
let error: string | null = null;
let loading = false;
let seq = 0;

const queryKey = (s: ViewState) => [s.from, s.to, s.project, s.kind].join("|");
const short = (key: string) =>
  key
    .split("/")
    .map((p) => p.slice(0, 8))
    .join("/");

const showPane = mountPane(el("pane"));

function go(next: ViewState) {
  const body = encodeHash(next);
  if (location.hash.replace(/^#/, "") === body) {
    state = next;
    render();
  } else location.hash = body;
}

const renderControls = mountControls(
  el("controls"),
  () => ({ state, projects }),
  (patch) => go({ ...state, ...patch }),
);

function crumbs(selectedRow: { project: string | null } | null) {
  const parts = [`<button type="button" class="crumb" data-crumb="startup">Startup</button>`];
  const project = selectedRow ? (selectedRow.project ?? "(no project)") : state.project;
  if (project !== null)
    parts.push(`<button type="button" class="crumb" data-crumb="project">${esc(project)}</button>`);
  if (state.sel !== null) parts.push(`<span class="mono">${esc(short(state.sel))}</span>`);
  el("crumbs").innerHTML = parts.join(`<span class="sep">›</span>`);
}

function render() {
  const all = data?.rows ?? [];
  const rows = applyFilters(all.slice(), state);
  const selectedRow =
    state.sel === null ? null : (all.find((r) => rowKey(r) === state.sel) ?? null);
  crumbs(selectedRow);
  renderControls();
  const list = el("list");
  const kept = focusSnapshot(list);
  renderList(list, { state, rows, total: all.length, selected: state.sel, loading, error });
  restoreFocus(list, kept);
  showPane(state.sel, selectedRow);
}

async function load(s: ViewState) {
  const mine = ++seq;
  const q = new URLSearchParams({ kind: s.kind });
  if (s.from !== null && s.to !== null) {
    q.set("from", s.from);
    q.set("to", s.to);
  }
  if (s.project !== null) q.set("project", s.project);
  if (dataKind !== s.kind) {
    data = null;
    dataKey = "";
  }
  loading = true;
  render();
  try {
    const r = await getJson<StartupResponse & { error?: string }>(`startup?${q}`);
    if (mine !== seq) return;
    if (r.status !== 200) {
      error = r.body.error ?? `The service answered ${r.status}.`;
      data = null;
      dataKey = "";
      return;
    }
    error = null;
    data = r.body;
    dataKind = s.kind;
    const loaded =
      s.from === null
        ? {
            ...s,
            from: r.body.from,
            to: r.body.to,
            sel: s.sel ?? (r.body.selected ? rowKey(r.body.selected) : null),
          }
        : s;
    if (s.from === null) {
      state = loaded;
      history.replaceState(null, "", `#${encodeHash(state)}`);
    }
    dataKey = queryKey(loaded);
  } catch {
    if (mine !== seq) return;
    error = "Can't reach the Claude Ledger service.";
    data = null;
    dataKey = "";
  } finally {
    if (mine === seq) {
      loading = false;
      render();
    }
  }
}

async function sync() {
  state = decodeHash(location.hash);
  if (queryKey(state) !== dataKey) await load(state);
  else {
    seq++;
    loading = false;
    render();
  }
}

el("crumbs").addEventListener("click", (ev) => {
  const c = (ev.target as HTMLElement).closest<HTMLElement>("[data-crumb]")?.dataset.crumb;
  if (c)
    location.hash = encodeHash({
      ...state,
      sel: null,
      ...(c === "startup" ? { project: null } : {}),
    });
});

el("list").addEventListener("click", (ev) => {
  const key = (ev.target as HTMLElement).closest<HTMLElement>("[data-key]")?.dataset.key;
  if (key) location.hash = encodeHash({ ...state, sel: key });
});

window.addEventListener("hashchange", () => void sync());

void (async () => {
  try {
    projects = (await getJson<ProjectsResponse>("projects")).body.projects ?? [];
  } catch {
    projects = [];
  }
  await sync();
})();

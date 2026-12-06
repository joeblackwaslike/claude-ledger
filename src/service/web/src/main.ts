import {
  failureText,
  getJson,
  type ProjectsResponse,
  ResponseError,
  type StartupResponse,
} from "./api";
import { mountPane } from "./breakdown-view";
import { mountControls, NO_PROJECT } from "./controls-view";
import { focusSnapshot, restoreFocus } from "./focus";
import { esc } from "./format";
import { renderList } from "./list-view";
import { applyFilters, decodeHash, encodeHash, rowKey, type ViewState } from "./state";

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let state: ViewState = decodeHash(location.hash);
let projects: (string | null)[] = [];
let data: StartupResponse | null = null;
let dataKey = "";
let projectsError = false;
let error: string | null = null;
let loading = false;
let seq = 0;
let movingBounds: [string, string] | null = null;

const queryKey = (s: ViewState) =>
  [s.moving ? "moving" : `${s.from}|${s.to}`, s.project, s.kind].join("|");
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
  () => ({ state, projects, projectsError }),
  (patch) => go({ ...state, ...patch }),
  () => void loadProjects().then(render),
);

const selectedRowOf = () =>
  state.sel === null ? null : ((data?.rows ?? []).find((r) => rowKey(r) === state.sel) ?? null);

const shownProject = (selectedRow: { project: string | null } | null) =>
  selectedRow ? (selectedRow.project ?? NO_PROJECT) : state.project;

function crumbs(selectedRow: { project: string | null } | null) {
  const parts = [`<button type="button" class="crumb" data-crumb="startup">Startup</button>`];
  const project = shownProject(selectedRow);
  if (project !== null)
    parts.push(`<button type="button" class="crumb" data-crumb="project">${esc(project)}</button>`);
  if (state.sel !== null) parts.push(`<span class="mono">${esc(short(state.sel))}</span>`);
  el("crumbs").innerHTML = parts.join(`<span class="sep">›</span>`);
}

function render() {
  const all = data?.rows ?? [];
  const rows = applyFilters(all.slice(), state);
  const selectedRow = selectedRowOf();
  crumbs(selectedRow);
  renderControls();
  const list = el("list");
  const kept = focusSnapshot(list);
  renderList(list, { state, rows, total: all.length, selected: state.sel, loading, error });
  restoreFocus(list, kept);
  showPane(state.sel, selectedRow);
}

const listedDefault = (body: StartupResponse): string | null => {
  const key = body.selected ? rowKey(body.selected) : null;
  return key !== null && body.rows.some((row) => rowKey(row) === key) ? key : null;
};

async function load(s: ViewState) {
  const mine = ++seq;
  const q = new URLSearchParams({ kind: s.kind });
  if (!s.moving && s.from !== null && s.to !== null) {
    q.set("from", s.from);
    q.set("to", s.to);
  }
  if (s.project !== null) q.set("project", s.project);
  if (queryKey(s) !== dataKey) {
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
    const loaded = s.moving
      ? {
          ...s,
          from: r.body.from,
          to: r.body.to,
          sel: s.sel ?? listedDefault(r.body),
        }
      : s;
    if (s.moving) {
      movingBounds = [r.body.from, r.body.to];
      state = loaded;
      history.replaceState(null, "", `#${encodeHash(state)}`);
    }
    dataKey = queryKey(loaded);
  } catch (e) {
    if (mine !== seq) return;
    console.error("Startup list request failed", e);
    error = failureText(e);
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
  if (state.moving && movingBounds)
    state = { ...state, from: movingBounds[0], to: movingBounds[1] };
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
      project: c === "startup" ? null : shownProject(selectedRowOf()),
    });
});

el("list").addEventListener("click", (ev) => {
  const key = (ev.target as HTMLElement).closest<HTMLElement>("[data-key]")?.dataset.key;
  if (key) location.hash = encodeHash({ ...state, sel: key });
});

window.addEventListener("hashchange", () => void sync());

let projectsSeq = 0;

async function loadProjects() {
  const mine = ++projectsSeq;
  try {
    const r = await getJson<ProjectsResponse>("projects");
    if (r.status !== 200) throw new ResponseError(r.status);
    if (mine !== projectsSeq) return;
    projects = r.body.projects ?? [];
    projectsError = false;
  } catch (e) {
    if (mine !== projectsSeq) return;
    console.error("Project list request failed", e);
    projectsError = true;
  }
}

void (async () => {
  await loadProjects();
  await sync();
})();

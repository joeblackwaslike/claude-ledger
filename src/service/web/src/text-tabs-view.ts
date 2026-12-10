import { int, k } from "./format";
import { filterItems, type Tab, type TabItem } from "./text-tabs-model";

type El = HTMLElement;

const COPIED_MS = 1200;

function el(tag: string, className?: string, text?: string): El {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

const count = (item: TabItem) => `${item.estimated ? "≈" : ""}${int(item.tokens)}`;

const groupCount = (tab: Tab, group: string) =>
  `${tab.items.some((i) => i.group === group && i.estimated) ? "≈" : ""}${int(tab.groupTotals.get(group) ?? 0)}`;

function detail(tab: Tab, item: TabItem): El {
  const box = el("div", "detail");
  const head = el("div", "dhead");
  const title = tab.id === "mcp" && item.group ? `${item.group} · ${item.name}` : item.name;
  head.append(el("h2", undefined, title));
  const meta = el("div", "meta");
  const share = tab.total === 0 ? 0 : Math.round((item.tokens / tab.total) * 100);
  meta.append(
    el("b", undefined, `${count(item)} tokens`),
    document.createTextNode(` · ${share}% of ${tab.label} · ${item.source}`),
  );
  head.append(meta);
  const copy = el("button", "btn", "Copy");
  copy.setAttribute("type", "button");
  const flash = (label: string) => {
    copy.textContent = label;
    setTimeout(() => {
      copy.textContent = "Copy";
    }, COPIED_MS);
  };
  copy.addEventListener("click", () => {
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(item.text))
      .then(
        () => flash("Copied"),
        (e) => {
          console.error("Copy failed", e);
          flash("Copy failed");
        },
      );
  });
  head.append(copy);
  const pre = el("pre", "txt", item.text);
  pre.tabIndex = 0;
  pre.setAttribute("aria-label", `${item.name} text`);
  box.append(head, pre);
  return box;
}

/** Renders the Show all text tabs into `slot`: a tab strip, then for each tab a filterable list beside the selected item's text (just the text when the tab has one item). */
export function mountTextTabs(slot: El, tabs: Tab[]): void {
  const root = el("section", "viewer");
  const strip = el("div", "tabs");
  strip.setAttribute("role", "tablist");
  strip.setAttribute("aria-label", "Startup text groups");
  const panel = el("div", "panel");
  panel.setAttribute("role", "tabpanel");
  root.append(strip, panel);
  slot.replaceChildren(root);

  let active = 0;
  const selected = new Map<string, string>();
  const queries = new Map<string, string>();

  function renderTabs() {
    strip.replaceChildren(
      ...tabs.map((t, i) => {
        const b = el("button", "tab");
        b.id = `tab-${t.id}`;
        b.setAttribute("type", "button");
        b.setAttribute("role", "tab");
        b.setAttribute("aria-selected", String(i === active));
        b.setAttribute("aria-controls", "text-tabpanel");
        b.tabIndex = i === active ? 0 : -1;
        b.append(
          document.createTextNode(t.label),
          el("span", "t", `${t.estimated ? "≈" : ""}${k(t.total)}`),
        );
        b.addEventListener("click", () => select(i, true));
        return b;
      }),
    );
  }

  function select(i: number, focus = false) {
    active = (i + tabs.length) % tabs.length;
    renderTabs();
    renderPanel();
    const current = strip.querySelector<El>('[aria-selected="true"]');
    current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    if (focus) current?.focus();
  }

  strip.addEventListener("keydown", (e) => {
    const target =
      e.key === "ArrowRight"
        ? active + 1
        : e.key === "ArrowLeft"
          ? active - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? tabs.length - 1
              : null;
    if (target === null) return;
    e.preventDefault();
    select(target, true);
  });

  function renderPanel() {
    const tab = tabs[active];
    if (!tab) return panel.replaceChildren();
    panel.id = "text-tabpanel";
    panel.setAttribute("aria-labelledby", `tab-${tab.id}`);
    const only = tab.items.length === 1 ? tab.items[0] : undefined;
    if (only) {
      panel.className = "panel solo";
      return panel.replaceChildren(detail(tab, only));
    }
    panel.className = "panel";
    renderMaster(tab);
  }

  function renderMaster(tab: Tab) {
    const master = el("div", "master");
    const filter = el("div", "filter");
    const input = document.createElement("input");
    input.type = "search";
    input.placeholder = `Filter ${tab.items.length} ${tab.label.toLowerCase()}…`;
    input.value = queries.get(tab.id) ?? "";
    input.setAttribute("aria-label", `Filter ${tab.label}`);
    const counter = el("span", "count");
    filter.append(input, counter);
    const list = el("ul", "list");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", `${tab.label} items`);
    list.tabIndex = 0;
    master.append(filter, list);
    const holder = el("div", "holder");
    panel.replaceChildren(master, holder);
    const max = Math.max(1, ...tab.items.map((i) => i.tokens));

    const visible = () => filterItems(tab, queries.get(tab.id) ?? "");

    function paint(scroll: boolean) {
      const q = queries.get(tab.id) ?? "";
      const vis = visible();
      if (vis.length === 0) {
        list.removeAttribute("aria-activedescendant");
        list.replaceChildren(el("li", "none", `No match for “${q}”.`));
        counter.textContent = `0 of ${tab.items.length}`;
        holder.replaceChildren(el("div", "none", "Nothing selected."));
        return;
      }
      const cur = vis.find((i) => i.key === selected.get(tab.id)) ?? vis[0];
      if (!cur) return;
      selected.set(tab.id, cur.key);
      counter.textContent =
        q === "" ? `${tab.items.length} items` : `${vis.length} of ${tab.items.length}`;
      const rows: El[] = [];
      let last: string | undefined;
      for (const it of vis) {
        if (tab.grouped && it.group !== undefined && it.group !== last) {
          last = it.group;
          const head = el("li", "ghead");
          head.setAttribute("role", "presentation");
          head.append(el("span", "nm", it.group), el("span", "num", groupCount(tab, it.group)));
          rows.push(head);
        }
        const li = el("li", "row");
        li.id = `opt-${it.key}`;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(it === cur));
        li.title = it.name;
        const bar = el("span", "bar");
        const fill = document.createElement("i");
        fill.style.width = `${Math.max(1, (it.tokens / max) * 100)}%`;
        bar.append(fill);
        li.append(el("span", "nm", it.name), el("span", "num", count(it)), bar);
        li.addEventListener("click", () => {
          selected.set(tab.id, it.key);
          paint(false);
        });
        rows.push(li);
      }
      list.replaceChildren(...rows);
      list.setAttribute("aria-activedescendant", `opt-${cur.key}`);
      holder.replaceChildren(detail(tab, cur));
      if (scroll)
        list.querySelector<El>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
    }

    function move(delta: number) {
      const vis = visible();
      if (vis.length === 0) return;
      const i = vis.findIndex((x) => x.key === selected.get(tab.id));
      const next = vis[Math.min(vis.length - 1, Math.max(0, i + delta))];
      if (next) selected.set(tab.id, next.key);
      paint(true);
    }

    function keys(e: KeyboardEvent) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        move(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        move(-1);
      } else if (e.key === "Home" && e.target === list) {
        e.preventDefault();
        move(-Infinity);
      } else if (e.key === "End" && e.target === list) {
        e.preventDefault();
        move(Infinity);
      }
    }

    list.addEventListener("keydown", keys);
    input.addEventListener("keydown", (e) => {
      keys(e);
      if (e.key === "Escape" && input.value !== "") {
        input.value = "";
        queries.set(tab.id, "");
        paint(true);
      }
    });
    input.addEventListener("input", () => {
      queries.set(tab.id, input.value);
      paint(true);
    });
    paint(true);
  }

  root.addEventListener("keydown", (e) => {
    const target = e.target;
    if (e.key !== "/" || !(target instanceof HTMLElement)) return;
    if (/^(INPUT|TEXTAREA)$/.test(target.tagName)) return;
    const input = panel.querySelector<HTMLInputElement>(".filter input");
    if (!input) return;
    e.preventDefault();
    input.focus();
    input.select();
  });

  renderTabs();
  renderPanel();
}

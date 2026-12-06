import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { mountControls } from "../web/src/controls-view";
import { focusSnapshot, restoreFocus } from "../web/src/focus";
import { decodeHash, type ViewState } from "../web/src/state";

const win = new Window({ url: "http://localhost/" });
const doc = win.document;
const saved: Record<string, unknown> = {};
const stub = (name: string, value: unknown) => {
  saved[name] = (globalThis as Record<string, unknown>)[name];
  (globalThis as Record<string, unknown>)[name] = value;
};

const byId = (id: string) => doc.getElementById(id) as unknown as HTMLElement;
const waitFor = async (ok: () => boolean, ms = 500) => {
  for (let waited = 0; !ok(); waited += 5) {
    if (waited >= ms) throw new Error("timed out waiting for the page");
    await Bun.sleep(5);
  }
};
const text = (id: string) => doc.getElementById(id)?.innerHTML ?? "";

const startupAnswer = () =>
  new Response(
    JSON.stringify({
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-02T00:00:00.000Z",
      selected: null,
      rows: [],
    }),
  );

const fakeFetch = (async (url: string) =>
  url.includes("projects")
    ? new Response(JSON.stringify({ projects: [] }))
    : startupAnswer()) as unknown as typeof fetch;

beforeAll(() => {
  stub("document", doc);
  stub("window", win);
  stub("location", win.location);
  stub("history", win.history);
  stub("HTMLElement", win.HTMLElement);
  stub("HTMLInputElement", win.HTMLInputElement);
  stub("HTMLSelectElement", win.HTMLSelectElement);
  stub("fetch", fakeFetch);
});

afterAll(() => {
  for (const [name, value] of Object.entries(saved))
    (globalThis as Record<string, unknown>)[name] = value;
  win.close();
});

const reset = (html: string) => {
  doc.body.innerHTML = html;
};

describe("keyboard focus restore", () => {
  test("puts focus on the rebuilt control with the same identity", () => {
    reset(`<div id="host"><button data-sort="time">By time</button></div>`);
    const host = doc.getElementById("host") as unknown as HTMLElement;
    const before = host.querySelector<HTMLElement>("[data-sort]");
    before?.focus();
    const kept = focusSnapshot(host);
    host.innerHTML = `<button data-sort="tokens">By tokens</button><button data-sort="time">By time</button>`;
    restoreFocus(host, kept);
    const now = doc.activeElement as unknown as HTMLElement;
    expect(now).not.toBe(before);
    expect(now.dataset.sort).toBe("time");
  });

  test("restores typed text and caret in a rebuilt input", () => {
    reset(`<div id="host"><input class="range-in"></div>`);
    const host = doc.getElementById("host") as unknown as HTMLElement;
    const input = host.querySelector<HTMLInputElement>(".range-in");
    if (!input) throw new Error("no input");
    input.focus();
    input.value = "3 hours";
    input.setSelectionRange(2, 4);
    const kept = focusSnapshot(host);
    host.innerHTML = `<input class="range-in">`;
    restoreFocus(host, kept);
    const now = doc.activeElement as unknown as HTMLInputElement;
    expect(now.value).toBe("3 hours");
    expect([now.selectionStart, now.selectionEnd]).toEqual([2, 4]);
  });

  test("does nothing when focus is outside the host", () => {
    reset(`<div id="host"><button data-sort="time">x</button></div><button id="out">y</button>`);
    const host = doc.getElementById("host") as unknown as HTMLElement;
    byId("out").focus();
    expect(focusSnapshot(host)).toBeNull();
  });
});

describe("range popover focus", () => {
  const state: ViewState = {
    tab: "startup",
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-02T00:00:00.000Z",
    moving: false,
    project: null,
    kind: "session",
    sort: "tokens",
    filters: {},
    sel: null,
  };

  test("opening the range popover focuses its input", () => {
    reset(`<div id="controls"></div>`);
    const host = doc.getElementById("controls") as unknown as HTMLElement;
    const render = mountControls(
      host,
      () => ({ state, projects: [], projectsError: false }),
      () => {},
      () => {},
    );
    render();
    host.querySelector<HTMLElement>('[data-pop="range"]')?.click();
    const active = doc.activeElement as unknown as HTMLElement;
    expect(active.matches(".range-in")).toBe(true);
    expect(host.querySelector(".pop")?.hasAttribute("hidden")).toBe(false);
  });
});

describe("page navigation", () => {
  const year = new Date().getFullYear();
  const at = (day: number, hour: number) => new Date(year, 11, day, hour).toISOString();
  const fixed = (day: number, extra: Record<string, string> = {}) =>
    new URLSearchParams({ from: at(day, 9), to: at(day, 17), ...extra }).toString();
  const controls = () => byId("controls");
  const hash = () => win.location.hash;
  const decoded = () => decodeHash(hash());

  beforeAll(async () => {
    const page = await Bun.file(`${import.meta.dir}/../web/index.html`).text();
    reset(/<body[^>]*>([\s\S]*)<\/body>/.exec(page)?.[1] ?? "");
    win.location.hash = "#kind=subagent";
    const entry = "../web/src/main.ts?dom";
    await import(entry);
    await waitFor(() => text("controls").includes("Subagents"));
  });

  const visit = async (body: string, shown: string) => {
    win.location.hash = `#${body}`;
    await waitFor(() => text("controls").includes(shown));
  };

  const openRange = async () => {
    const pop = controls().querySelector(".pop");
    if (pop?.hasAttribute("hidden"))
      controls().querySelector<HTMLElement>('[data-pop="range"]')?.click();
    await waitFor(() => !controls().querySelector(".pop")?.hasAttribute("hidden"));
  };

  const typeRange = async (value: string) => {
    await openRange();
    const input = controls().querySelector<HTMLInputElement>(".range-in");
    if (!input) throw new Error("no range input");
    input.value = value;
    input.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event,
    );
  };

  test("typing a different range pins fixed bounds in the hash", async () => {
    await visit("sort=time", 'data-sort="time" aria-pressed="true"');
    expect(decoded().moving).toBe(true);
    await typeRange("Dec 2 9am - 5pm");
    await waitFor(() => hash().includes("from="));
    expect(decoded()).toMatchObject({ moving: false, from: at(2, 9), to: at(2, 17), sort: "time" });
  });

  test("a preset button pins fixed bounds in the hash", async () => {
    await visit("kind=subagent&sort=time", 'data-kind="subagent" aria-pressed="true"');
    expect(decoded().moving).toBe(true);
    await openRange();
    controls().querySelector<HTMLElement>('[data-preset="1d"]')?.click();
    await waitFor(() => hash().includes("from="));
    const s = decoded();
    expect(s.moving).toBe(false);
    expect(Date.parse(s.to ?? "") - Date.parse(s.from ?? "")).toBe(24 * 3600e3);
  });

  test("typing the range already shown still closes the popover", async () => {
    const body = fixed(3, { startup: "0-" });
    await visit(body, 'aria-label="Startup tokens minimum" value="0"');
    await typeRange("Dec 3 9am - 5pm");
    await waitFor(() => controls().querySelector(".pop")?.hasAttribute("hidden") === true);
    expect(hash()).toBe(`#${body}`);
  });

  test("the new state is what gets rendered, even though the hash did not change", async () => {
    const body = fixed(4, { startup: "0-", turns: "2-" });
    await visit(body, 'aria-label="Turns minimum" value="2"');
    const min = controls().querySelector<HTMLInputElement>('[data-col="startup"][data-end="min"]');
    if (!min) throw new Error("no filter input");
    min.value = "-5";
    min.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
    await waitFor(() =>
      text("controls").includes('aria-label="Startup tokens minimum" value="-5"'),
    );
    expect(hash()).toBe(`#${body}`);
  });
});

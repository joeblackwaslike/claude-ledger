import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { OutputPiece } from "../src/startup/output";
import { mountPane } from "../web/src/breakdown-view";
import { buildTabs } from "../web/src/text-tabs-model";
import { mountTextTabs } from "../web/src/text-tabs-view";

const win = new Window({ url: "http://localhost/" });
const doc = win.document;
const saved: Record<string, unknown> = {};
const stub = (name: string, value: unknown) => {
  if (!(name in saved)) saved[name] = (globalThis as Record<string, unknown>)[name];
  (globalThis as Record<string, unknown>)[name] = value;
};

const piece = (over: Partial<OutputPiece> & { label: string }): OutputPiece => ({
  group: "Other context",
  hash: "h",
  text: `text of ${over.label}`,
  stale: false,
  ...over,
});

const pieces: OutputPiece[] = [
  piece({ group: "System prompt", label: "System prompt · block 0" }),
  piece({ group: "Tool definitions", label: "Bash" }),
  piece({ group: "Tool definitions", label: "Read" }),
  piece({ group: "Tool definitions", label: "mcp__alpha__one" }),
  piece({ group: "Tool definitions", label: "mcp__beta__two" }),
  piece({ group: "Instructions", label: "CLAUDE.md" }),
  piece({
    group: "Listings",
    label: "plugin · demo",
    listing: "skill",
    parts: [
      { name: "skill-a", source: "plugin · demo", text: "- skill-a: first" },
      { name: "skill-b", source: "plugin · other", text: "- skill-b: second" },
    ],
  }),
  piece({
    group: "Tool definitions",
    label: "Agent listing",
    parts: [{ name: "agent-a", source: "built into Claude Code", text: "- agent-a: helper" }],
  }),
  piece({ group: "Hook output", label: "SessionStart hook", hook: "SessionStart · demo" }),
  piece({ group: "Other context", label: "Leftover" }),
];

const mountTabs = (list = pieces) => {
  const host = doc.createElement("div");
  doc.body.replaceChildren(host);
  const el = host as unknown as HTMLElement;
  mountTextTabs(el, buildTabs(list, new Map()));
  return el;
};

const flush = () => new Promise((r) => setTimeout(r, 0));

const fire = (target: Element, event: unknown) =>
  (target as unknown as { dispatchEvent(e: unknown): void }).dispatchEvent(event);

const key = (target: Element, name: string) =>
  fire(target, new win.KeyboardEvent("keydown", { key: name, bubbles: true }));

const typeInto = (input: HTMLInputElement, value: string) => {
  input.value = value;
  fire(input, new win.Event("input", { bubbles: true }));
};

const onTab = (host: HTMLElement, name: string) =>
  key(host.querySelector("[role=tab][aria-selected=true]") as Element, name);

const tabLabels = (host: HTMLElement) =>
  [...host.querySelectorAll("[role=tab]")].map((t) => t.firstChild?.textContent);

beforeAll(() => {
  stub("document", doc);
  stub("window", win);
  stub("HTMLElement", win.HTMLElement);
  stub("fetch", undefined);
});

afterAll(() => {
  for (const [name, value] of Object.entries(saved))
    (globalThis as Record<string, unknown>)[name] = value;
  win.close();
});

describe("text tabs view", () => {
  test("renders all eight tabs in order with ARIA roles", () => {
    const host = mountTabs();
    expect(tabLabels(host)).toEqual([
      "System prompt",
      "Tools",
      "MCP",
      "Instructions",
      "Skills",
      "Agents",
      "Hooks",
      "Other",
    ]);
    expect(host.querySelector("[role=tablist]")).not.toBeNull();
    expect(host.querySelector("[role=tabpanel]")).not.toBeNull();
  });

  test("clicking a tab keeps keyboard focus on the newly selected tab", () => {
    const host = mountTabs();
    const second = host.querySelectorAll("[role=tab]")[1] as unknown as HTMLElement;
    second.focus();
    second.click();
    const selected = host.querySelector('[role=tab][aria-selected="true"]');
    expect(selected?.textContent).toBe(second.textContent);
    expect(doc.activeElement).toBe(selected as unknown as typeof doc.activeElement);
  });

  test("ArrowRight on the focused tab selects the next one", () => {
    const host = mountTabs();
    const first = host.querySelector("[role=tab]") as Element;
    expect(first.getAttribute("aria-selected")).toBe("true");
    key(first, "ArrowRight");
    const tabs = [...host.querySelectorAll("[role=tab]")];
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("false");
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector("[role=tabpanel] h2")?.textContent).toBe("Bash");
  });

  test("a filter that matches nothing shows both empty states", () => {
    const host = mountTabs();
    onTab(host, "ArrowRight");
    onTab(host, "ArrowRight");
    const tools = host.querySelector("[role=tab][aria-selected=true]");
    expect(tools?.firstChild?.textContent).toBe("MCP");
    const input = host.querySelector(".filter input") as HTMLInputElement;
    typeInto(input, "zzz");
    expect(host.querySelector(".list")?.textContent).toBe("No match for “zzz”.");
    expect(host.querySelector(".holder")?.textContent).toBe("Nothing selected.");
  });

  test("Escape clears the filter and the placeholder counts the tab's items", () => {
    const host = mountTabs();
    onTab(host, "ArrowRight");
    const input = host.querySelector(".filter input") as HTMLInputElement;
    expect(input.placeholder).toBe("Filter 2 tools…");
    typeInto(input, "Bash");
    expect(host.querySelectorAll("[role=option]").length).toBe(1);
    key(input, "Escape");
    expect(input.value).toBe("");
    expect(host.querySelectorAll("[role=option]").length).toBe(2);
  });

  test("Up, Down, Home and End move the selection", () => {
    const host = mountTabs();
    onTab(host, "ArrowRight");
    const list = host.querySelector("[role=listbox]") as Element;
    const selected = () => host.querySelector("[role=option][aria-selected=true] .nm")?.textContent;
    const first = selected();
    key(list, "ArrowDown");
    expect(selected()).not.toBe(first);
    key(list, "Home");
    expect(selected()).toBe(first);
    key(list, "End");
    expect(selected()).not.toBe(first);
  });

  test("filtering a grouped tab to one source leaves exactly one header", () => {
    const host = mountTabs();
    const skills = [...host.querySelectorAll("[role=tab]")].find(
      (t) => t.firstChild?.textContent === "Skills",
    ) as Element;
    fire(skills, new win.Event("click", { bubbles: true }));
    expect(host.querySelectorAll("[role=presentation]").length).toBe(2);
    const input = host.querySelector(".filter input") as HTMLInputElement;
    typeInto(input, "plugin · other");
    expect(host.querySelectorAll("[role=presentation]").length).toBe(1);
    expect(host.querySelectorAll("[role=option]").length).toBe(1);
  });

  test("a one-item tab shows only the text, with no listbox", () => {
    const host = mountTabs();
    expect(host.querySelector("[role=listbox]")).toBeNull();
    expect(host.querySelector("pre")?.textContent).toContain("text of System prompt · block 0");
  });

  test("MCP items are titled server and name, and estimated counts carry a tilde", () => {
    const host = mountTabs();
    const mcp = [...host.querySelectorAll("[role=tab]")][2] as Element;
    fire(mcp, new win.Event("click", { bubbles: true }));
    expect(host.querySelector(".dhead h2")?.textContent).toMatch(/^(alpha|beta) · (one|two)$/);
    for (const num of host.querySelectorAll("[role=option] .num"))
      expect(num.textContent?.startsWith("≈")).toBe(true);
  });

  test("inserts item text as text, not markup", () => {
    const host = mountTabs([
      piece({ group: "Other context", label: "x", text: "<img src=x onerror=1>" }),
    ]);
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("pre")?.textContent).toBe("<img src=x onerror=1>");
  });
});

describe("text tabs view interaction", () => {
  const goToTools = (host: HTMLElement) => onTab(host, "ArrowRight");
  const title = (host: HTMLElement) => host.querySelector(".detail h2")?.textContent;

  test("clicking a list row changes the detail title", () => {
    const host = mountTabs();
    goToTools(host);
    expect(title(host)).toBe("Bash");
    fire(host.querySelectorAll("[role=option]")[1] as Element, new win.Event("click"));
    expect(title(host)).toBe("Read");
  });

  test("switching tabs and back keeps the filter query and the selection", () => {
    const host = mountTabs();
    goToTools(host);
    fire(host.querySelectorAll("[role=option]")[1] as Element, new win.Event("click"));
    const input = host.querySelector(".filter input") as HTMLInputElement;
    typeInto(input, "Re");
    onTab(host, "ArrowRight");
    onTab(host, "ArrowLeft");
    const back = host.querySelector(".filter input") as HTMLInputElement;
    expect(back.value).toBe("Re");
    expect(host.querySelectorAll("[role=option]").length).toBe(1);
    expect(title(host)).toBe("Read");
  });

  test("ArrowLeft on the first tab wraps to the last, and Home and End jump to the ends", () => {
    const host = mountTabs();
    onTab(host, "ArrowLeft");
    const selectedLabel = () =>
      host.querySelector("[role=tab][aria-selected=true]")?.firstChild?.textContent;
    expect(selectedLabel()).toBe("Other");
    onTab(host, "Home");
    expect(selectedLabel()).toBe("System prompt");
    onTab(host, "End");
    expect(selectedLabel()).toBe("Other");
  });

  test("selecting a tab scrolls it into view", () => {
    const host = mountTabs();
    const calls: unknown[] = [];
    const proto = win.HTMLElement.prototype as unknown as { scrollIntoView?: unknown };
    const prior = proto.scrollIntoView;
    proto.scrollIntoView = function (this: Element, arg: unknown) {
      if (this.getAttribute("role") === "tab") calls.push([this.firstChild?.textContent, arg]);
    };
    try {
      onTab(host, "ArrowRight");
    } finally {
      proto.scrollIntoView = prior;
    }
    expect(calls).toEqual([["Tools", { block: "nearest", inline: "nearest" }]]);
  });

  test("the detail meta shows the item's share of its tab", () => {
    const host = mountTabs();
    goToTools(host);
    expect(host.querySelector(".detail .meta")?.textContent).toContain("50% of Tools");
  });

  test("a tab whose total is zero shows 0% rather than NaN", () => {
    const host = mountTabs([piece({ group: "Other context", label: "Empty", text: "" })]);
    const meta = host.querySelector(".detail .meta")?.textContent ?? "";
    expect(meta).toContain("0% of Other");
    expect(meta).not.toContain("NaN");
  });
});

describe("estimated totals and copy feedback", () => {
  test("tab buttons and group headers show a tilde when any item is estimated", () => {
    const host = mountTabs();
    const tabTotals = [...host.querySelectorAll("[role=tab] .t")].map((t) => t.textContent);
    for (const t of tabTotals) expect(t?.startsWith("≈")).toBe(true);
    fire(
      host.querySelectorAll("[role=tab]")[2] as Element,
      new win.Event("click", { bubbles: true }),
    );
    for (const n of host.querySelectorAll(".ghead .num"))
      expect(n.textContent?.startsWith("≈")).toBe(true);
  });

  test("an exactly counted tab shows no tilde", () => {
    const host = doc.createElement("div");
    doc.body.replaceChildren(host);
    const el = host as unknown as HTMLElement;
    mountTextTabs(
      el,
      buildTabs(
        [piece({ group: "Other context", label: "Date" })],
        new Map([["Other context\u0000Date", 5]]),
      ),
    );
    expect(el.querySelector("[role=tab] .t")?.textContent).toBe("5");
  });

  const copyButton = (host: HTMLElement) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === "Copy") as HTMLElement;
  test("Copy says Copied only after writeText resolves", async () => {
    let resolve: () => void = () => {};
    stub("navigator", {
      clipboard: { writeText: () => new Promise<void>((r) => (resolve = r)) },
    });
    const host = mountTabs([piece({ group: "Other context", label: "x" })]);
    const button = copyButton(host);
    button.click();
    expect(button.textContent).toBe("Copy");
    await Promise.resolve();
    resolve();
    await flush();
    expect(button.textContent).toBe("Copied");
  });

  test("Copy says Copy failed and logs when writeText rejects", async () => {
    const realError = console.error;
    const errors: unknown[][] = [];
    console.error = (...a: unknown[]) => void errors.push(a);
    try {
      stub("navigator", { clipboard: { writeText: () => Promise.reject(new Error("denied")) } });
      const host = mountTabs([piece({ group: "Other context", label: "x" })]);
      const button = copyButton(host);
      button.click();
      await flush();
      expect(button.textContent).toBe("Copy failed");
      expect(errors.length).toBe(1);
    } finally {
      console.error = realError;
    }
  });
});

describe("Show all text after a non-ok breakdown", () => {
  test("a too-large breakdown still shows the bar, and the bar opens the tabs", async () => {
    const body = (data: unknown) => new Response(JSON.stringify(data), { status: 200 });
    stub("fetch", ((url: string) => {
      if (url.includes("startup/breakdown"))
        return Promise.resolve(
          body({
            sessionId: "s",
            agentId: null,
            status: "too-large",
            model: null,
            recorded: 5,
            counted: null,
            groups: [],
            listings: null,
            framing: 0,
            notCounted: { tokens: null, labels: [] },
            check: { recorded: 5, counted: null, difference: null, text: "too large" },
            reason: "too large",
          }),
        );
      if (url.includes("startup/output")) return Promise.resolve(body({ pieces }));
      return new Promise(() => {});
    }) as unknown as typeof fetch);
    const host = doc.createElement("div");
    doc.body.replaceChildren(host);
    const el = host as unknown as HTMLElement;
    mountPane(el)("s1", null);
    for (let i = 0; i < 20 && !el.querySelector("[data-show-all]"); i++) await flush();
    const button = el.querySelector("[data-show-all]") as HTMLElement;
    expect(button).not.toBeNull();
    button.click();
    for (let i = 0; i < 20 && !el.querySelector("[role=tab]"); i++) await flush();
    expect(el.querySelectorAll("[role=tab]").length).toBe(8);
  });
});

describe("Show all text after a failed breakdown", () => {
  test("the error pane still offers the tabs, with every count estimated", async () => {
    const realError = console.error;
    console.error = () => {};
    const body = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    stub("fetch", ((url: string) => {
      if (url.includes("startup/breakdown"))
        return Promise.resolve(body({ error: "count_tokens failed (HTTP 400)" }, 400));
      if (url.includes("startup/output")) return Promise.resolve(body({ pieces }));
      return new Promise(() => {});
    }) as unknown as typeof fetch);
    const host = doc.createElement("div");
    doc.body.replaceChildren(host);
    const el = host as unknown as HTMLElement;
    mountPane(el)("s1", null);
    for (let i = 0; i < 20 && !el.querySelector("[data-show-all]"); i++)
      await new Promise((r) => setTimeout(r, 0));
    const button = el.querySelector("[data-show-all]") as HTMLElement;
    expect(button).not.toBeNull();
    button.click();
    for (let i = 0; i < 20 && !el.querySelector("[role=tab]"); i++)
      await new Promise((r) => setTimeout(r, 0));
    expect(el.querySelectorAll("[role=tab]").length).toBe(8);
    onTab(el, "ArrowRight");
    const counts = [...el.querySelectorAll("[role=option] .num")].map((n) => n.textContent);
    expect(counts.length).toBeGreaterThan(0);
    for (const c of counts) expect(c?.startsWith("≈")).toBe(true);
    console.error = realError;
  });
});

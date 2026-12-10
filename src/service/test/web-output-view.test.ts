import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { OutputPiece } from "../src/startup/output";
import type { Breakdown } from "../src/startup/types";
import { breakdownHtml } from "../web/src/breakdown-view";
import { mountOutput } from "../web/src/output-view";

const win = new Window({ url: "http://localhost/" });
const doc = win.document;
const saved: Record<string, unknown> = {};
const stub = (name: string, value: unknown) => {
  saved[name] = (globalThis as Record<string, unknown>)[name];
  (globalThis as Record<string, unknown>)[name] = value;
};

let urls: string[] = [];
let answer: { status: number; body: unknown } = { status: 200, body: { pieces: [] } };
let gate: Promise<void> | null = null;
const fakeFetch = (async (url: string) => {
  urls.push(url);
  if (gate) await gate;
  return new Response(JSON.stringify(answer.body), { status: answer.status });
}) as unknown as typeof fetch;

beforeAll(() => {
  stub("document", doc);
  stub("window", win);
  stub("HTMLElement", win.HTMLElement);
  stub("fetch", fakeFetch);
});

afterAll(() => {
  for (const [name, value] of Object.entries(saved))
    (globalThis as Record<string, unknown>)[name] = value;
  win.close();
});

const breakdown: Breakdown = {
  sessionId: "s1",
  agentId: null,
  status: "ok",
  model: "m",
  ts: "2026-12-01T00:00:00.000Z",
  recorded: 100,
  counted: 100,
  groups: [
    {
      group: "System prompt",
      tokens: 30,
      rows: [{ label: "System prompt · block 0", tokens: 30 }],
    },
    { group: "Instructions", tokens: 20, rows: [{ label: "CLAUDE.md", tokens: 20 }] },
    {
      group: "Listings",
      tokens: 50,
      rows: [
        { label: "Skill listing", tokens: 40 },
        { label: "Command listing", tokens: 10 },
      ],
    },
  ],
  listings: {
    rows: [
      { name: "Skill listing", count: 2, tokens: 40 },
      { name: "Command listing", count: 1, tokens: 10 },
    ],
    bySource: [
      { listing: "skill", rows: [{ source: "plugin · shared", entries: 2, tokens: 40 }] },
      { listing: "command", rows: [{ source: "plugin · shared", entries: 1, tokens: 10 }] },
    ],
    header: 0,
  },
  framing: 0,
  notCounted: { tokens: 0, labels: [] },
  check: { recorded: 100, counted: 100, difference: 0, text: "ok" },
  reason: null,
};

const piece = (over: Partial<OutputPiece> & { label: string }): OutputPiece => ({
  group: "System prompt",
  hash: "h",
  text: "t",
  stale: false,
  ...over,
});

const pieces: OutputPiece[] = [
  piece({ label: "System prompt · block 0", text: "<img src=x onerror=alert(1)>" }),
  piece({ group: "Instructions", label: "CLAUDE.md", text: "be brief", stale: true }),
  piece({ group: "Listings", label: "Skill listing", hash: "hs", text: "- a\n- b" }),
  piece({
    group: "Listings",
    label: "plugin · shared",
    hash: null,
    text: "- skill-a",
    listing: "skill",
  }),
  piece({
    group: "Listings",
    label: "plugin · shared",
    hash: null,
    text: "- cmd-b",
    listing: "command",
  }),
];

const mount = (body: unknown, status = 200) => {
  urls = [];
  answer = { status, body };
  const host = doc.createElement("div");
  host.innerHTML = breakdownHtml(breakdown, null);
  doc.body.append(host);
  doc.body.replaceChildren(host);
  const el = host as unknown as HTMLElement;
  return { host: el, out: mountOutput(el, "s1", "a1") };
};

const detailText = (host: HTMLElement) =>
  [...host.querySelectorAll("[data-detail] pre")].map((p) => p.textContent);

describe("startup piece text viewer", () => {
  test("does not fetch until a row opens", () => {
    mount({ pieces });
    expect(urls).toEqual([]);
  });

  test("inserts text as text, not HTML", async () => {
    const { host, out } = mount({ pieces });
    await out.toggleRow("System prompt · block 0", "System prompt");
    expect(host.querySelector("[data-detail] img")).toBeNull();
    expect(detailText(host)).toEqual(["<img src=x onerror=alert(1)>"]);
  });

  test("fetches once per session across rows", async () => {
    const { host, out } = mount({ pieces });
    await out.toggleRow("System prompt · block 0", "System prompt");
    await out.toggleRow("CLAUDE.md", "Instructions");
    await out.showAll();
    expect(urls).toEqual(["api/startup/output?session=s1&agent=a1"]);
    expect(host.querySelectorAll("[data-detail]").length).toBe(2);
  });

  test("toggling a row sets aria-expanded and closes it again", async () => {
    const { host, out } = mount({ pieces });
    await out.toggleRow("CLAUDE.md", "Instructions");
    const btn = host.querySelector('[data-label="CLAUDE.md"] [aria-expanded]');
    expect(btn?.getAttribute("aria-expanded")).toBe("true");
    await out.toggleRow("CLAUDE.md", "Instructions");
    expect(btn?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelectorAll("[data-detail]").length).toBe(0);
  });

  test("a skill source and a command source with the same name each show their own text", async () => {
    const { host, out } = mount({ pieces });
    await out.toggleRow("plugin · shared", "skill");
    await out.toggleRow("plugin · shared", "command");
    expect(detailText(host)).toEqual(["- skill-a", "- cmd-b"]);
  });

  test("shows the missing-log message", async () => {
    const { host, out } = mount({ reason: "transcript-missing" });
    await out.toggleRow("CLAUDE.md", "Instructions");
    expect(host.querySelector("[data-detail]")?.textContent).toContain(
      "This session's log is no longer on disk.",
    );
  });

  test("a hostile row label and piece text never become markup, in a row or in show all", async () => {
    const evil = '"><img src=x onerror=1>';
    const hostile: Breakdown = {
      ...breakdown,
      groups: [{ group: "Instructions", tokens: 20, rows: [{ label: evil, tokens: 20 }] }],
    };
    urls = [];
    answer = {
      status: 200,
      body: { pieces: [piece({ group: "Instructions", label: evil, text: evil })] },
    };
    const host = doc.createElement("div");
    host.innerHTML = breakdownHtml(hostile, null);
    doc.body.replaceChildren(host);
    const el = host as unknown as HTMLElement;
    const out = mountOutput(el, "s1", null);
    expect(el.querySelector("[data-row]")?.getAttribute("data-label")).toBe(evil);
    await out.toggleRow(evil, "Instructions");
    expect(detailText(el)).toEqual([evil]);
    await out.showAll();
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("[data-out-all] .detail h2")?.textContent).toBe(evil);
    expect(el.querySelector("[data-out-all] .detail b")?.textContent).toBe("20 tokens");
    expect(el.querySelector("[data-out-all] pre")?.textContent).toBe(evil);
  });

  test("a transient failure is retried on the next row click", async () => {
    const { host, out } = mount({}, 500);
    await out.toggleRow("CLAUDE.md", "Instructions");
    expect(host.querySelector("[data-detail]")?.textContent).toContain("500");
    await out.toggleRow("CLAUDE.md", "Instructions");
    answer = { status: 200, body: { pieces } };
    await out.toggleRow("CLAUDE.md", "Instructions");
    expect(urls.length).toBe(2);
    expect(detailText(host)).toEqual(["be brief"]);
  });

  test("a missing transcript is not fetched again", async () => {
    const { out } = mount({ reason: "transcript-missing" });
    await out.toggleRow("CLAUDE.md", "Instructions");
    await out.toggleRow("CLAUDE.md", "Instructions");
    await out.toggleRow("CLAUDE.md", "Instructions");
    await out.showAll();
    expect(urls.length).toBe(1);
  });

  test("show all renders tabs with counted tokens from the breakdown rows", async () => {
    const { host, out } = mount({ pieces });
    await out.showAll();
    const tabs = [...host.querySelectorAll("[data-out-all] [role=tab]")].map((t) => t.textContent);
    expect(tabs).toEqual(["System prompt30", "Instructions20", "Skills50"]);
    expect(host.querySelector("[data-out-all] .detail b")?.textContent).toBe("30 tokens");
  });

  test("notes stale pieces above the tabs", async () => {
    const { host, out } = mount({ pieces });
    await out.showAll();
    const stale = host.querySelectorAll("[data-out-all] .stale");
    expect(stale.length).toBe(1);
    expect(stale[0]?.textContent).toBe("This text changed since the session was profiled.");
  });

  test("a stale piece's text is still reachable in its tab", async () => {
    const { host, out } = mount({ pieces });
    await out.showAll();
    const tab = [...host.querySelectorAll("[data-out-all] [role=tab]")].find((t) =>
      t.textContent?.startsWith("Instructions"),
    ) as HTMLElement;
    tab.click();
    expect(host.querySelector("[data-out-all] .txt")?.textContent).toBe("be brief");
  });

  test("clicking Show all text again while loading leaves the panel collapsed", async () => {
    let release: () => void = () => {};
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, out } = mount({ pieces });
    const first = out.showAll();
    await out.showAll();
    release();
    await first;
    gate = null;
    expect(host.querySelector("[data-show-all]")?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("[data-out-all]")?.children.length).toBe(0);
  });

  describe("command listing row", () => {
    const sourcePieces = [
      piece({ group: "Listings", label: "Skill listing", hash: "hs", text: "- a" }),
      piece({
        group: "Listings",
        label: "plugin · one",
        hash: null,
        text: "- s1",
        listing: "skill",
      }),
      piece({
        group: "Listings",
        label: "plugin · one",
        hash: null,
        text: "- c1",
        listing: "command",
      }),
      piece({ group: "Listings", label: "user", hash: null, text: "- c2", listing: "command" }),
    ];

    test("shows the command sources in send order, each under its source label", async () => {
      const { host, out } = mount({ pieces: sourcePieces });
      await out.toggleRow("Command listing", "Listings");
      expect(detailText(host)).toEqual(["plugin · one\n- c1\n\nuser\n- c2"]);
    });

    test("keeps the fallback when no command source exists", async () => {
      const { host, out } = mount({ pieces: sourcePieces.filter((p) => p.listing !== "command") });
      await out.toggleRow("Command listing", "Listings");
      expect(host.querySelector("[data-detail]")?.textContent).toBe("No text for this row.");
    });

    test("leaves the skill listing row as it was", async () => {
      const { host, out } = mount({ pieces: sourcePieces });
      await out.toggleRow("Skill listing", "Listings");
      expect(detailText(host)).toEqual(["- a"]);
    });
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import type { OutputPiece } from "../src/startup/output";
import type { TipView } from "../src/startup/tips";
import type { Breakdown } from "../src/startup/types";
import { breakdownHtml, mountPane } from "../web/src/breakdown-view";
import { mountTips } from "../web/src/tips-view";

const win = new Window({ url: "http://localhost/" });
const doc = win.document;
const saved: Record<string, unknown> = {};
const stub = (name: string, value: unknown) => {
  saved[name] = (globalThis as Record<string, unknown>)[name];
  (globalThis as Record<string, unknown>)[name] = value;
};
const native = globalThis as unknown as Record<string, unknown>;

let urls: string[] = [];
let tipsAnswer: unknown = { tips: [] };
let tipsStatus = 200;
let tipsReject = false;
let piecesAnswer: OutputPiece[] = [];
const fakeFetch = (async (url: string) => {
  urls.push(url);
  if (url.includes("startup/tips")) {
    if (tipsReject) throw new TypeError("network down");
    return new Response(JSON.stringify(tipsAnswer), { status: tipsStatus });
  }
  if (url.includes("startup/output")) return new Response(JSON.stringify({ pieces: piecesAnswer }));
  return new Response(JSON.stringify(breakdown));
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
    { group: "Listings", tokens: 50, rows: [{ label: "Skill listing", tokens: 50 }] },
  ],
  listings: {
    rows: [{ name: "Skill listing", count: 2, tokens: 50 }],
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

const tip = (over: Partial<TipView> = {}): TipView => ({
  id: "t1",
  title: "Skip git instructions",
  removes: "the git status block",
  docUrl: "https://example.com/docs",
  verifiedVersion: "2.1.337",
  scopes: ["user", "local"],
  rows: ["CLAUDE.md"],
  state: "not-set",
  saving: 20,
  apply: true,
  ...over,
});

const mountHost = () => {
  const host = doc.createElement("div");
  host.innerHTML = breakdownHtml(breakdown, null);
  doc.body.replaceChildren(host);
  return host as unknown as HTMLElement;
};

const open = (host: HTMLElement) => {
  for (const chip of host.querySelectorAll("[data-tips-chip]")) (chip as HTMLElement).click();
};

const loadTips = async (tips: TipView[]) => {
  tipsAnswer = { tips };
  const host = mountHost();
  const view = mountTips(host, "s1", null);
  await view.refresh();
  open(host);
  return { host, view };
};

const posted: unknown[] = [];

beforeEach(() => {
  urls = [];
  tipsStatus = 200;
  tipsReject = false;
  posted.length = 0;
  native.webkit = {
    messageHandlers: { ledgerApply: { postMessage: (m: unknown) => posted.push(m) } },
  };
});

describe("tips under rows", () => {
  const states: [TipView["state"], Partial<TipView>, string][] = [
    ["not-set", {}, "Not set"],
    ["set", {}, "Already set"],
    ["overridden", { overriddenBy: "local" }, "Overridden by local settings"],
    ["set-after-session", {}, "Set after this session started; new sessions won't have this row."],
    ["admin", {}, "Set by your admin"],
  ];

  for (const [state, extra, text] of states)
    test(`renders state text for ${state}`, async () => {
      const { host } = await loadTips([tip({ state, ...extra })]);
      expect(host.querySelector('[data-label="CLAUDE.md"] + [data-tips]')?.textContent).toContain(
        text,
      );
    });

  test("shows title, what it removes, docs link and checked version", async () => {
    const { host } = await loadTips([tip()]);
    const box = host.querySelector("[data-tips]");
    expect(box?.textContent).toContain("Skip git instructions");
    expect(box?.textContent).toContain("the git status block");
    expect(box?.textContent).toContain("checked against Claude Code 2.1.337");
    expect(box?.querySelector("a")?.getAttribute("href")).toBe("https://example.com/docs");
  });

  test("shows the saving, or part of this row for a null saving", async () => {
    const { host } = await loadTips([tip(), tip({ id: "t2", saving: null })]);
    const text = host.querySelector("[data-tips]")?.textContent ?? "";
    expect(text).toContain("saves 20 tokens in this session");
    expect(text).toContain("part of this row");
  });

  test("shows the warning", async () => {
    const { host } = await loadTips([tip({ warning: "Hooks stop running." })]);
    expect(host.querySelector("[data-tips]")?.textContent).toContain("Hooks stop running.");
  });

  test("lists each file a hook is in, with the project's shared file marked edit-it-yourself", async () => {
    const { host } = await loadTips([
      tip({
        locations: [
          { scope: "user", applicable: true },
          { scope: "local", applicable: true },
          { scope: "project", applicable: false },
        ],
        warning: "The row only goes away once every copy of the hook is removed.",
      }),
    ]);
    const items = [...host.querySelectorAll("[data-locations] li")].map((li) => li.textContent);
    expect(items).toEqual([
      "Your user settings",
      "This project (local)",
      "This project (shared settings.json, edit it yourself)",
    ]);
  });

  test("marks a symlinked local file as edit-it-yourself and shows no list without locations", async () => {
    const { host } = await loadTips([
      tip({ locations: [{ scope: "local", applicable: false }] }),
      tip({ id: "t2" }),
    ]);
    const lists = host.querySelectorAll("[data-locations]");
    expect(lists.length).toBe(1);
    expect(lists[0]?.textContent).toContain("This project (local, edit it yourself)");
  });

  test("puts a tip on both the skill and command source rows with that label", async () => {
    const { host } = await loadTips([tip({ rows: ["plugin · shared"] })]);
    const labelled = [...host.querySelectorAll('[data-label="plugin · shared"] + [data-tips]')];
    expect(labelled.length).toBe(2);
  });

  test("shows no tips for rows the tip does not name", async () => {
    const { host } = await loadTips([tip({ rows: ["nope"] })]);
    expect(host.querySelectorAll("[data-tips]").length).toBe(0);
  });

  test("starts collapsed behind a count chip", async () => {
    tipsAnswer = { tips: [tip()] };
    const host = mountHost();
    await mountTips(host, "s1", null).refresh();
    const chip = host.querySelector("[data-tips-chip]");
    expect(chip?.textContent).toBe("1 tip");
    expect(chip?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("[data-tips-list]")?.hasAttribute("hidden")).toBe(true);
  });
});

describe("Apply", () => {
  const apply = (host: HTMLElement) => host.querySelector("[data-apply]") as HTMLElement | null;

  test("posts only tipId, session, agent and scope on Apply", async () => {
    const { host } = await loadTips([tip()]);
    apply(host)?.click();
    expect(posted).toEqual([{ tipId: "t1", session: "s1", agent: null, scope: "user" }]);
    expect(Object.keys(posted[0] as object).sort()).toEqual(["agent", "scope", "session", "tipId"]);
  });

  test("uses local scope when the tip only offers local", async () => {
    const { host } = await loadTips([tip({ scopes: ["local"] })]);
    apply(host)?.click();
    expect((posted[0] as { scope: string }).scope).toBe("local");
  });

  test("disables the button after posting and a repaint brings back a fresh one", async () => {
    const { host } = await loadTips([tip()]);
    apply(host)?.click();
    expect((apply(host) as unknown as HTMLButtonElement).disabled).toBe(true);
    apply(host)?.click();
    expect(posted.length).toBe(1);
    await (native.ledgerTipsChanged as () => Promise<void>)();
    expect((apply(host) as unknown as HTMLButtonElement).disabled).toBe(false);
  });

  test("re-enables the button after the fallback delay when no repaint came", async () => {
    tipsAnswer = { tips: [tip()] };
    const host = mountHost();
    await mountTips(host, "s1", null, 20).refresh();
    open(host);
    apply(host)?.click();
    expect((apply(host) as unknown as HTMLButtonElement).disabled).toBe(true);
    await Bun.sleep(60);
    expect((apply(host) as unknown as HTMLButtonElement).disabled).toBe(false);
  });

  test("hides Apply without the native handler", async () => {
    native.webkit = undefined;
    const { host } = await loadTips([tip()]);
    expect(apply(host)).toBeNull();
  });

  test("hides Apply when apply is false", async () => {
    const { host } = await loadTips([tip({ apply: false })]);
    expect(apply(host)).toBeNull();
  });
});

describe("refresh", () => {
  test("refreshes when ledgerTipsChanged is called", async () => {
    const { host } = await loadTips([tip({ state: "not-set" })]);
    tipsAnswer = { tips: [tip({ state: "set", apply: false })] };
    await (native.ledgerTipsChanged as () => Promise<void>)();
    expect(host.querySelector("[data-tips]")?.textContent).toContain("Already set");
    expect(host.querySelectorAll("[data-tips]").length).toBe(1);
  });

  test("keeps a row's tips open across a refresh", async () => {
    const { host, view } = await loadTips([tip()]);
    await view.refresh();
    expect(host.querySelector("[data-tips-chip]")?.getAttribute("aria-expanded")).toBe("true");
  });

  test("a stopped view paints nothing and clears the global hook", async () => {
    tipsAnswer = { tips: [tip()] };
    const host = mountHost();
    const view = mountTips(host, "s1", null);
    const pending = view.refresh();
    view.stop();
    await pending;
    expect(host.querySelectorAll("[data-tips]").length).toBe(0);
    expect(native.ledgerTipsChanged).toBeUndefined();
  });

  test("shows nothing when the answer carries a reason, even with tips in it", async () => {
    tipsAnswer = { tips: [tip()], reason: "no-request" };
    const host = mountHost();
    await mountTips(host, "s1", null).refresh();
    expect(host.querySelectorAll("[data-tips]").length).toBe(0);
  });
});

describe("tips failures", () => {
  const status = (host: HTMLElement) => host.querySelector("[data-tips-status]");
  const retry = (host: HTMLElement) =>
    host.querySelector("[data-tips-status] button") as HTMLElement | null;
  const quiet = () => {
    const spy = spyOn(console, "error").mockImplementation(() => {});
    return { errors: spy.mock.calls as unknown[][], restore: () => spy.mockRestore() };
  };

  test("a non-200 answer on first load shows the load error with Retry, and Retry recovers", async () => {
    const log = quiet();
    tipsStatus = 500;
    tipsAnswer = { error: "boom" };
    const host = mountHost();
    const view = mountTips(host, "s1", null);
    await view.refresh();
    log.restore();
    expect(status(host)?.textContent).toContain("Couldn't load trim tips.");
    expect(retry(host)?.textContent).toBe("Retry");
    expect(log.errors.length).toBe(1);
    expect(String(log.errors[0]?.join(" "))).not.toContain("s1");
    tipsStatus = 200;
    tipsAnswer = { tips: [tip()] };
    retry(host)?.click();
    await Bun.sleep(20);
    expect(status(host)).toBeNull();
    expect(host.querySelectorAll("[data-tips]").length).toBe(1);
  });

  test("a rejected request on first load shows the load error with Retry", async () => {
    const log = quiet();
    tipsReject = true;
    const host = mountHost();
    await mountTips(host, "s1", null).refresh();
    log.restore();
    expect(status(host)?.textContent).toContain("Couldn't load trim tips.");
    expect(retry(host)).not.toBeNull();
  });

  test("a failed refresh after a good load keeps the tips and says it couldn't refresh", async () => {
    const { host, view } = await loadTips([tip()]);
    const log = quiet();
    tipsStatus = 503;
    await view.refresh();
    tipsStatus = 200;
    tipsReject = true;
    await view.refresh();
    log.restore();
    expect(host.querySelectorAll("[data-tips]").length).toBe(1);
    expect(status(host)?.textContent).toContain("Couldn't refresh tips.");
    expect(status(host)?.textContent).not.toContain("Couldn't load");
    expect(host.querySelectorAll("[data-tips-status]").length).toBe(1);
    tipsReject = false;
    tipsAnswer = { tips: [tip()] };
    retry(host)?.click();
    await Bun.sleep(20);
    expect(status(host)).toBeNull();
  });

  test("an answer with a reason stays the empty state, with no error", async () => {
    const log = quiet();
    tipsStatus = 404;
    tipsAnswer = { reason: "unknown-session" };
    const host = mountHost();
    await mountTips(host, "s1", null).refresh();
    log.restore();
    expect(status(host)).toBeNull();
    expect(host.querySelectorAll("[data-tips]").length).toBe(0);
    expect(log.errors.length).toBe(0);
  });
});

describe("hostile text", () => {
  const evil = '"><img src=x onerror=1>';

  test("tip fields and a row label never become markup, and attributes round-trip", async () => {
    const hostile: Breakdown = {
      ...breakdown,
      groups: [{ group: "Instructions", tokens: 20, rows: [{ label: evil, tokens: 20 }] }],
    };
    tipsAnswer = {
      tips: [
        tip({
          id: evil,
          title: evil,
          removes: evil,
          warning: evil,
          docUrl: evil,
          rows: [evil],
          locations: [{ scope: "user", applicable: true }],
        }),
      ],
    };
    const host = doc.createElement("div");
    host.innerHTML = breakdownHtml(hostile, null);
    doc.body.replaceChildren(host);
    const el = host as unknown as HTMLElement;
    await mountTips(el, "s1", null).refresh();
    open(el);
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("[data-row]")?.getAttribute("data-label")).toBe(evil);
    const button = el.querySelector("[data-apply]");
    expect(button?.getAttribute("data-tip")).toBe(evil);
    button?.dispatchEvent(new win.MouseEvent("click") as unknown as Event);
    expect((posted[0] as { tipId: string }).tipId).toBe(evil);
    expect(el.querySelector("[data-tips] a")?.getAttribute("href")).toBe(evil);
  });
});

describe("through mountPane", () => {
  const waitFor = async (ok: () => boolean) => {
    for (let waited = 0; !ok(); waited += 5) {
      if (waited >= 1000) throw new Error("timed out waiting for the page");
      await Bun.sleep(5);
    }
  };

  const mountReal = async () => {
    tipsAnswer = { tips: [tip()] };
    piecesAnswer = [
      { group: "Instructions", label: "CLAUDE.md", hash: "h", text: "be brief", stale: false },
    ];
    const host = doc.createElement("div");
    doc.body.replaceChildren(host);
    const el = host as unknown as HTMLElement;
    mountPane(el)("s1", null);
    await waitFor(() => el.querySelector("[data-tips-chip]") !== null);
    return el;
  };

  test("clicking a row's .disc button shows its text", async () => {
    const host = await mountReal();
    (host.querySelector('[data-label="CLAUDE.md"] .disc') as HTMLElement).click();
    await waitFor(() => host.querySelector("[data-detail] pre") !== null);
    expect(host.querySelector("[data-detail] pre")?.textContent).toBe("be brief");
  });

  test("clicking Show all text shows every piece", async () => {
    const host = await mountReal();
    (host.querySelector("[data-show-all]") as HTMLElement).click();
    await waitFor(() => host.querySelector("[data-out-all] pre") !== null);
    expect(host.querySelector("[data-out-all] pre")?.textContent).toBe("be brief");
  });

  test("clicking Apply in the pane posts the message", async () => {
    const host = await mountReal();
    (host.querySelector("[data-tips-chip]") as HTMLElement).click();
    (host.querySelector("[data-apply]") as HTMLElement).click();
    expect(posted).toEqual([{ tipId: "t1", session: "s1", agent: null, scope: "user" }]);
  });

  test("fetches tips once per selection", async () => {
    await mountReal();
    expect(urls.filter((u) => u.includes("startup/tips"))).toEqual(["api/startup/tips?session=s1"]);
  });
});

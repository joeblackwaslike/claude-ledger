import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { decodeHash } from "../web/src/state";

type Fake = {
  innerHTML: string;
  className: string;
  listeners: Record<string, (ev: unknown) => void>;
  classList: { remove(): void; toggle(): void };
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  contains(): boolean;
  querySelector(): null;
};

const els = new Map<string, Fake>();
const fakeEl = (): Fake => {
  const listeners: Fake["listeners"] = {};
  return {
    innerHTML: "",
    className: "",
    listeners,
    classList: { remove() {}, toggle() {} },
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
    contains: () => false,
    querySelector: () => null,
  };
};

const clickOn = (id: string, match: Record<string, Record<string, string>>) =>
  els.get(id)?.listeners.click?.({
    target: { closest: (sel: string) => match[sel] && { dataset: match[sel] } },
  });

const range = "from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z";
const pending = new Map<string, (rows: unknown[]) => void>();
let hashchange: () => void = () => {};
const loc = { hash: "" };

const row = (project: string) => ({
  sessionId: project,
  agentId: null,
  agentType: null,
  parentSessionId: null,
  project,
  ts: "2026-12-01T10:00:00.000Z",
  model: "m",
  startup: 100,
  cacheWrite: 1,
  input: 1,
  cacheReadShare: 0,
  output: 1,
  turns: 1,
  status: "ok",
  spike: null,
});

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let projectsAnswer = (): Response | Promise<Response> => reply({ projects: [] });

let selectedAnswer: { sessionId: string; agentId: null } | null = null;
const requested: URLSearchParams[] = [];
const replaced: string[] = [];

const fakeFetch = (async (url: string) => {
  const u = new URL(url, "http://x/");
  if (u.pathname.endsWith("/projects")) return projectsAnswer();
  requested.push(u.searchParams);
  const key = `${u.searchParams.get("kind")}|${u.searchParams.get("project")}`;
  const rows = await new Promise<unknown[]>((resolve) => pending.set(key, resolve));
  return reply({
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-02T00:00:00.000Z",
    selected: selectedAnswer,
    rows,
  });
}) as unknown as typeof fetch;

const settle = () => Bun.sleep(5);
const controls = () => els.get("controls")?.innerHTML ?? "";
const list = () => els.get("list")?.innerHTML ?? "";

const saved: Record<string, unknown> = {};
const stub = (name: string, value: unknown) => {
  saved[name] = (globalThis as Record<string, unknown>)[name];
  (globalThis as Record<string, unknown>)[name] = value;
};

beforeAll(async () => {
  stub("HTMLElement", class {});
  stub("HTMLInputElement", class {});
  stub("document", {
    activeElement: null,
    getElementById: (id: string) => {
      const found = els.get(id) ?? fakeEl();
      els.set(id, found);
      return found;
    },
    addEventListener() {},
  });
  stub("location", loc);
  stub("history", {
    replaceState: (_s: unknown, _t: string, url: string) => {
      replaced.push(url);
    },
  });
  stub("window", {
    addEventListener: (type: string, fn: () => void) => {
      if (type === "hashchange") hashchange = fn;
    },
  });
  stub("fetch", fakeFetch);
  stub("console", { ...console, error() {} });
  projectsAnswer = () => reply({ error: "boom" }, 500);
  loc.hash = `#${range}&project=A`;
  await import("../web/src/main");
});

afterAll(() => {
  for (const [name, value] of Object.entries(saved))
    (globalThis as Record<string, unknown>)[name] = value;
});

const go = async (hash: string) => {
  loc.hash = hash;
  hashchange();
  await settle();
};

describe("web main project list", () => {
  test("a failed project list shows a short note with retry while the page stays usable", async () => {
    await settle();
    expect(controls()).toContain("Couldn't load the project list");
    expect(controls()).toContain("data-retry-projects");
    expect(list()).toContain("Loading");
    expect(els.get("list")?.innerHTML).not.toContain("Can&#39;t reach");
  });

  test("retrying while the service answers a non-JSON error keeps the note", async () => {
    projectsAnswer = () => new Response("<html>bad gateway</html>", { status: 503 });
    clickOn("controls", { button: { retryProjects: "1" } });
    await settle();
    expect(controls()).toContain("Couldn't load the project list");
  });

  test("retrying after the service recovers fills the selector and drops the note", async () => {
    projectsAnswer = () => reply({ projects: ["A", "B", null] });
    clickOn("controls", { button: { retryProjects: "1" } });
    await settle();
    expect(controls()).not.toContain("Couldn't load the project list");
    expect(controls()).toContain('<option value="B"');
    expect(controls()).toContain('<option value="(no project)"');
  });

  test("an older retry answering last does not undo a newer result", async () => {
    let releaseOlder: (r: Response) => void = () => undefined;
    projectsAnswer = () =>
      new Promise<Response>((resolve) => {
        releaseOlder = resolve;
      });
    clickOn("controls", { button: { retryProjects: "1" } });
    projectsAnswer = () => reply({ projects: ["C"] });
    clickOn("controls", { button: { retryProjects: "1" } });
    await settle();
    expect(controls()).toContain('<option value="C"');
    releaseOlder(new Response("<html>bad gateway</html>", { status: 503 }));
    await settle();
    expect(controls()).not.toContain("Couldn't load the project list");
    expect(controls()).toContain('<option value="C"');
  });
});

describe("web main load handling", () => {
  test("rows from the previous query are dropped while another query is in flight", async () => {
    pending.get("session|A")?.([row("projA")]);
    await settle();
    expect(list()).toContain("projA");

    await go(`#${range}&project=B`);
    expect(list()).toContain("Loading");
    expect(list()).not.toContain("projA");
    expect(list()).not.toContain("data-key");
  });

  test("going A to B to A while B is in flight ignores B's late answer", async () => {
    await go(`#${range}&project=A`);
    pending.get("session|B")?.([row("projB")]);
    await settle();
    expect(list()).not.toContain("projB");
    pending.get("session|A")?.([row("projA")]);
    await settle();
    expect(list()).toContain("projA");
    expect(list()).not.toContain("projB");
  });

  test("changing only the time range also drops the old rows", async () => {
    await go(`#from=2026-12-01T00:00:00.000Z&to=2026-12-03T00:00:00.000Z&project=A`);
    expect(list()).toContain("Loading");
    expect(list()).not.toContain("projA");
    pending.get("session|A")?.([row("projLater")]);
    await settle();
    expect(list()).toContain("projLater");
  });

  test("switching kind drops the old rows until the new response lands", async () => {
    await go(`#${range}&project=A&kind=subagent`);
    expect(list()).toContain("Loading");
    expect(list()).not.toContain("projA");
    pending.get("subagent|A")?.([row("projS")]);
    await settle();
    expect(list()).toContain("projS");
  });

  test("going A to B of another kind and back to A re-fetches A", async () => {
    await go(`#${range}&project=B`);
    pending.delete("subagent|A");
    await go(`#${range}&project=A&kind=subagent`);
    pending.get("subagent|A")?.([row("projAgain")]);
    await settle();
    expect(list()).toContain("projAgain");
  });
});

describe("web main moving range", () => {
  test("a hash without bounds asks the service for its default and does not pin the answer", async () => {
    requested.length = 0;
    replaced.length = 0;
    await go("#project=M");
    pending.get("session|M")?.([row("projM")]);
    await settle();
    expect(requested.at(-1)?.has("from")).toBe(false);
    expect(requested.at(-1)?.has("to")).toBe(false);
    expect(list()).toContain("projM");
    expect(replaced.at(-1)).toBe("#project=M");
    expect(controls()).not.toContain("Loading");
  });

  test("a default selection that is not among the listed rows is not taken", async () => {
    replaced.length = 0;
    selectedAnswer = { sessionId: "global-newest", agentId: null };
    await go("#kind=subagent&project=S");
    pending.get("subagent|S")?.([row("projS2")]);
    await settle();
    expect(list()).toContain("projS2");
    expect(decodeHash(replaced.at(-1) ?? "").sel).toBeNull();
    expect(replaced.at(-1)).not.toContain("sel=");
    expect(decodeHash(loc.hash).sel).toBeNull();
    selectedAnswer = null;
  });

  test("a default selection that is among the listed rows is taken", async () => {
    replaced.length = 0;
    selectedAnswer = { sessionId: "projT", agentId: null };
    await go("#project=T");
    pending.get("session|T")?.([row("projT"), row("projU")]);
    await settle();
    expect(decodeHash(replaced.at(-1) ?? "").sel).toBe("projT");
    selectedAnswer = null;
  });

  test("a fixed range in the hash is sent as given", async () => {
    requested.length = 0;
    await go(`#${range}&project=F`);
    expect(requested.at(-1)?.get("from")).toBe("2026-12-01T00:00:00.000Z");
    pending.get("session|F")?.([]);
    await settle();
  });
});

describe("web main project breadcrumb", () => {
  const crumbHash = () => decodeHash(loc.hash);

  test("clicking it filters to the project of the selected session", async () => {
    await go(`#${range}&sel=projX`);
    pending.get("session|null")?.([row("projX")]);
    await settle();
    expect(els.get("crumbs")?.innerHTML).toContain("projX");

    clickOn("crumbs", { "[data-crumb]": { crumb: "project" } });
    expect(crumbHash().project).toBe("projX");
    expect(crumbHash().sel).toBeNull();
  });

  test("clicking it for a session without a project filters to the no-project bucket", async () => {
    await go(`#from=2026-12-01T00:00:00.000Z&to=2026-12-04T00:00:00.000Z&sel=orphan`);
    pending.get("session|null")?.([{ ...row("orphan"), project: null }]);
    await settle();
    expect(els.get("crumbs")?.innerHTML).toContain("(no project)");

    clickOn("crumbs", { "[data-crumb]": { crumb: "project" } });
    expect(crumbHash().project).toBe("(no project)");
  });

  test("the startup crumb still clears the project", async () => {
    clickOn("crumbs", { "[data-crumb]": { crumb: "startup" } });
    expect(crumbHash().project).toBeNull();
  });
});

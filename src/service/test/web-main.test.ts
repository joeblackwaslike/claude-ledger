import { afterAll, beforeAll, describe, expect, test } from "bun:test";

type Fake = {
  innerHTML: string;
  className: string;
  classList: { remove(): void; toggle(): void };
  addEventListener(type: string, fn: () => void): void;
  contains(): boolean;
  querySelector(): null;
};

const els = new Map<string, Fake>();
const fakeEl = (): Fake => ({
  innerHTML: "",
  className: "",
  classList: { remove() {}, toggle() {} },
  addEventListener() {},
  contains: () => false,
  querySelector: () => null,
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

const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const fakeFetch = (async (url: string) => {
  const u = new URL(url, "http://x/");
  if (u.pathname.endsWith("/projects")) return reply({ projects: [] });
  const key = `${u.searchParams.get("kind")}|${u.searchParams.get("project")}`;
  const rows = await new Promise<unknown[]>((resolve) => pending.set(key, resolve));
  return reply({
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-02T00:00:00.000Z",
    selected: null,
    rows,
  });
}) as unknown as typeof fetch;

const settle = () => Bun.sleep(5);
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
  stub("history", { replaceState() {} });
  stub("window", {
    addEventListener: (type: string, fn: () => void) => {
      if (type === "hashchange") hashchange = fn;
    },
  });
  stub("fetch", fakeFetch);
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

describe("web main load handling", () => {
  test("going A to B to A while B is in flight keeps A's rows", async () => {
    await settle();
    pending.get("session|A")?.([row("projA")]);
    await settle();
    expect(list()).toContain("projA");

    await go(`#${range}&project=B`);
    await go(`#${range}&project=A`);
    pending.get("session|B")?.([row("projB")]);
    await settle();
    expect(list()).toContain("projA");
    expect(list()).not.toContain("projB");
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

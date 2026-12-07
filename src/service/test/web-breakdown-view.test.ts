import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import type { Breakdown } from "../src/startup/types";
import { pollDelay } from "../web/src/breakdown-model";
import { mountPane } from "../web/src/breakdown-view";

type Answer = { status: number; json: () => Promise<unknown> };
type Call = { url: URL; answer: (a: Answer) => void; fail: (e: Error) => void };

const calls: Call[] = [];
const realFetch = globalThis.fetch;
const realError = console.error;

const json = (status: number, body: unknown): Answer => ({ status, json: async () => body });
const notJson = (status: number): Answer => ({
  status,
  json: async () => {
    throw new SyntaxError("Unexpected token <");
  },
});

const sessionOf = (c: Call) => c.url.searchParams.get("session");
const callsFor = (session: string) => calls.filter((c) => sessionOf(c) === session);

const breakdown = (sessionId: string): Breakdown => ({
  sessionId,
  agentId: null,
  status: "ok",
  model: "claude-sonnet-5-5",
  ts: "2026-12-01T10:00:00.000Z",
  recorded: 1000,
  counted: 900,
  groups: [],
  listings: null,
  framing: 10,
  notCounted: { tokens: 100, labels: [] },
  check: { recorded: 1000, counted: 900, difference: 100, text: "ok" },
  reason: null,
});

type Host = {
  innerHTML: string;
  classList: { remove(): void; toggle(): void };
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  click(): void;
};

const makeHost = (): Host => {
  let onClick: (ev: unknown) => void = () => {};
  return {
    innerHTML: "",
    classList: { remove() {}, toggle() {} },
    addEventListener: (type, fn) => {
      if (type === "click") onClick = fn;
    },
    click: () => onClick({ target: { closest: () => ({}) } }),
  };
};

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const mount = () => {
  const host = makeHost();
  const show = mountPane(host as unknown as HTMLElement);
  return { host, show };
};

beforeEach(() => {
  calls.length = 0;
  jest.useFakeTimers();
  console.error = () => {};
  globalThis.fetch = ((url: string) =>
    new Promise<Answer>((answer, fail) => {
      if (url.includes("startup/tips")) return;
      calls.push({ url: new URL(url, "http://x/"), answer, fail });
    })) as unknown as typeof fetch;
});

afterEach(() => {
  jest.useRealTimers();
  console.error = realError;
  globalThis.fetch = realFetch;
});

describe("breakdown pane polling", () => {
  test("keeps polling through two 202 answers and renders the 200 result", async () => {
    const { host, show } = mount();
    show("s1", null);
    expect(calls).toHaveLength(1);
    calls[0]?.answer(json(202, { done: 1, total: 3 }));
    await flush();
    expect(host.innerHTML).toContain("Measuring… 1 of 3 pieces");

    jest.advanceTimersByTime(pollDelay);
    expect(calls).toHaveLength(2);
    calls[1]?.answer(json(202, { done: 2, total: 3 }));
    await flush();
    expect(host.innerHTML).toContain("Measuring… 2 of 3 pieces");

    jest.advanceTimersByTime(pollDelay);
    expect(calls).toHaveLength(3);
    calls[2]?.answer(json(200, breakdown("s1")));
    await flush();
    expect(host.innerHTML).toContain("Startup cost");
    expect(host.innerHTML).not.toContain("Measuring");

    jest.advanceTimersByTime(pollDelay * 5);
    expect(calls).toHaveLength(3);
  });

  test("selecting B while A is pending shows only B even when A answers late", async () => {
    const { host, show } = mount();
    show("a", null);
    show("b", null);
    callsFor("b")[0]?.answer(json(200, breakdown("b")));
    await flush();
    expect(host.innerHTML).toContain("Startup cost");
    callsFor("a")[0]?.answer(json(200, breakdown("a")));
    await flush();
    expect(host.innerHTML).toContain("· b ·");
  });

  test("selecting B cancels A's scheduled poll", async () => {
    const { host, show } = mount();
    show("a", null);
    callsFor("a")[0]?.answer(json(202, { done: 1, total: 2 }));
    await flush();
    show("b", null);
    jest.advanceTimersByTime(pollDelay * 10);
    expect(callsFor("a")).toHaveLength(1);
    callsFor("b")[0]?.answer(json(200, breakdown("b")));
    await flush();
    expect(host.innerHTML).toContain("· b ·");
    expect(callsFor("a")).toHaveLength(1);
  });
});

describe("breakdown pane failures", () => {
  test("retry after an HTTP failure fetches again and renders the result", async () => {
    const { host, show } = mount();
    show("s1", null);
    calls[0]?.answer(json(500, { error: "internal error" }));
    await flush();
    expect(host.innerHTML).toContain("internal error");
    expect(host.innerHTML).toContain("data-retry");

    host.click();
    expect(calls).toHaveLength(2);
    calls[1]?.answer(json(200, breakdown("s1")));
    await flush();
    expect(host.innerHTML).toContain("Startup cost");
  });

  test("a JSON-less error answer is reported by its status, not as unreachable", async () => {
    const { host, show } = mount();
    show("s1", null);
    calls[0]?.answer(notJson(503));
    await flush();
    expect(host.innerHTML).toContain("The service answered 503.");
    expect(host.innerHTML).not.toContain("reach the Claude Ledger");
    expect(host.innerHTML).toContain("data-retry");
  });

  test("retry after a network failure fetches again and renders the result", async () => {
    const { host, show } = mount();
    show("s1", null);
    calls[0]?.fail(new TypeError("network down"));
    await flush();
    expect(host.innerHTML).toContain("reach the Claude Ledger service");

    host.click();
    expect(calls).toHaveLength(2);
    calls[1]?.answer(json(200, breakdown("s1")));
    await flush();
    expect(host.innerHTML).toContain("Startup cost");
  });
});

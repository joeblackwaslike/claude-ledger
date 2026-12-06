import { describe, expect, test } from "bun:test";
import { CountFailed, countTokensClient, NoToken } from "../src/startup/count-tokens";

const TOKEN = "fake-token-abc123";
const readToken = () => ({ ok: true as const, token: TOKEN });
const REQ = { model: "claude-test-1", messages: [{ role: "user" as const, content: "x" }] };

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

const scripted = (...responses: (() => Response)[]) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    return next?.() ?? json(500, {});
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
};

const failure = async (p: Promise<unknown>): Promise<Error> => {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected rejection");
};

describe("countTokensClient", () => {
  test("sends the documented headers and returns input_tokens", async () => {
    const { calls, fetchFn } = scripted(() => json(200, { input_tokens: 42 }));
    const count = countTokensClient({ readToken, fetchFn, sleep: async () => {} });
    expect(await count(REQ)).toBe(42);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.anthropic.com/v1/messages/count_tokens");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "oauth-2025-04-20",
      "content-type": "application/json",
    });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(REQ);
  });

  test("sends the request's betas with oauth, deduplicated, and never in the body", async () => {
    const { calls, fetchFn } = scripted(() => json(200, { input_tokens: 1 }));
    const count = countTokensClient({ readToken, fetchFn });
    await count({ ...REQ, betas: ["oauth-2025-04-20", "advisor-tool-2026-03-01", "a", "a"] });
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["anthropic-beta"]).toBe("oauth-2025-04-20,advisor-tool-2026-03-01,a");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(REQ);
  });

  describe("rejected betas", () => {
    const bad = (names: string) =>
      json(400, {
        error: {
          message: `Unexpected value(s) ${names} for the \`anthropic-beta\` header. Please consult our documentation.`,
        },
      });
    const betaOf = (calls: { init: RequestInit }[], i: number) =>
      (calls[i]?.init.headers as Record<string, string> | undefined)?.["anthropic-beta"];
    const req = { ...REQ, betas: ["oauth-2025-04-20", "keep-1", "bad-1", "bad-2"] };

    test("drops one named beta and retries", async () => {
      const { calls, fetchFn } = scripted(
        () => bad("`bad-1`"),
        () => json(200, { input_tokens: 5 }),
      );
      const count = countTokensClient({ readToken, fetchFn });
      expect(await count(req)).toBe(5);
      expect(betaOf(calls, 1)).toBe("oauth-2025-04-20,keep-1,bad-2");
      expect([...count.droppedBetas]).toEqual(["bad-1"]);
    });

    test("drops two names from one message", async () => {
      const { calls, fetchFn } = scripted(
        () => bad("`bad-1`, `bad-2`"),
        () => json(200, { input_tokens: 5 }),
      );
      const count = countTokensClient({ readToken, fetchFn });
      await count(req);
      expect(betaOf(calls, 1)).toBe("oauth-2025-04-20,keep-1");
      expect([...count.droppedBetas]).toEqual(["bad-1", "bad-2"]);
    });

    test("does not loop when the same name is named again", async () => {
      const { calls, fetchFn } = scripted(() => bad("`bad-1`"));
      const e = await failure(countTokensClient({ readToken, fetchFn })(req));
      expect(e.message).toBe("HTTP 400");
      expect(calls).toHaveLength(2);
    });

    test("never drops oauth", async () => {
      const { calls, fetchFn } = scripted(() => bad("`oauth-2025-04-20`"));
      const count = countTokensClient({ readToken, fetchFn });
      expect((await failure(count(req))).message).toBe("HTTP 400");
      expect(calls).toHaveLength(1);
      expect(count.droppedBetas.size).toBe(0);
    });

    test("later calls on the same client skip the dropped beta", async () => {
      const { calls, fetchFn } = scripted(
        () => bad("`bad-1`"),
        () => json(200, { input_tokens: 5 }),
      );
      const count = countTokensClient({ readToken, fetchFn });
      await count(req);
      await count(req);
      expect(calls).toHaveLength(3);
      expect(betaOf(calls, 2)).toBe("oauth-2025-04-20,keep-1,bad-2");
    });
  });

  test("reads the token once per client", async () => {
    let reads = 0;
    const { fetchFn } = scripted(() => json(200, { input_tokens: 1 }));
    const count = countTokensClient({
      readToken: () => {
        reads++;
        return { ok: true, token: TOKEN };
      },
      fetchFn,
    });
    await count(REQ);
    await count(REQ);
    expect(reads).toBe(1);
  });

  test("waits and retries on 429 with retry-after", async () => {
    const { calls, fetchFn } = scripted(
      () => json(429, {}, { "retry-after": "3" }),
      () => json(200, { input_tokens: 7 }),
    );
    const waits: number[] = [];
    const count = countTokensClient({
      readToken,
      fetchFn,
      sleep: async (ms) => void waits.push(ms),
    });
    expect(await count(REQ)).toBe(7);
    expect(waits).toEqual([3000]);
    expect(calls).toHaveLength(2);
  });

  test("backs off in steps when 429 has no retry-after", async () => {
    const { fetchFn } = scripted(
      () => json(429, {}),
      () => json(429, {}),
      () => json(200, { input_tokens: 1 }),
    );
    const waits: number[] = [];
    const count = countTokensClient({
      readToken,
      fetchFn,
      sleep: async (ms) => void waits.push(ms),
    });
    await count(REQ);
    expect(waits).toEqual([2000, 4000]);
  });

  test("gives up after the deadline", async () => {
    const { fetchFn } = scripted(() => json(429, {}));
    const waits: number[] = [];
    const count = countTokensClient({
      readToken,
      fetchFn,
      deadlineMs: 10000,
      sleep: async (ms) => void waits.push(ms),
    });
    const e = await failure(count(REQ));
    expect(e).toBeInstanceOf(CountFailed);
    expect(e.message).toBe("rate limited");
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(10000);
  });

  test("maps 401 to token expired", async () => {
    const { fetchFn } = scripted(() => json(401, {}));
    const e = await failure(countTokensClient({ readToken, fetchFn })(REQ));
    expect(e).toBeInstanceOf(CountFailed);
    expect(e.message).toBe("token expired");
  });

  test("maps other statuses and network errors to fixed reasons", async () => {
    const e404 = await failure(
      countTokensClient({ readToken, fetchFn: scripted(() => json(404, {})).fetchFn })(REQ),
    );
    expect(e404.message).toBe("HTTP 404");
    const down = (async () => {
      throw new Error(`boom ${TOKEN}`);
    }) as unknown as typeof fetch;
    const eNet = await failure(countTokensClient({ readToken, fetchFn: down })(REQ));
    expect(eNet).toBeInstanceOf(CountFailed);
    expect(eNet.message).toBe("network error");
  });

  describe("transient server errors", () => {
    const run = (statuses: number[], o: { deadlineMs?: number } = {}) => {
      const { calls, fetchFn } = scripted(
        ...statuses.map((st) => () => (st === 200 ? json(200, { input_tokens: 9 }) : json(st, {}))),
      );
      const waits: number[] = [];
      const count = countTokensClient({
        readToken,
        fetchFn,
        sleep: async (ms) => void waits.push(ms),
        ...o,
      });
      return { calls, waits, count };
    };

    for (const status of [500, 502, 503, 504, 529])
      test(`retries a ${status} and returns the count`, async () => {
        const { calls, waits, count } = run([status, 200]);
        expect(await count(REQ)).toBe(9);
        expect(waits).toEqual([2000]);
        expect(calls).toHaveLength(2);
      });

    test("honors retry-after on a 5xx", async () => {
      const { fetchFn } = scripted(
        () => json(503, {}, { "retry-after": "5" }),
        () => json(200, { input_tokens: 2 }),
      );
      const waits: number[] = [];
      const count = countTokensClient({
        readToken,
        fetchFn,
        sleep: async (ms) => void waits.push(ms),
      });
      expect(await count(REQ)).toBe(2);
      expect(waits).toEqual([5000]);
    });

    test("gives up after two retries with the last status", async () => {
      const { calls, waits, count } = run([503]);
      const e = await failure(count(REQ));
      expect(e).toBeInstanceOf(CountFailed);
      expect(e.message).toBe("HTTP 503");
      expect(calls).toHaveLength(3);
      expect(waits).toEqual([2000, 4000]);
    });

    test("each call gets its own retries", async () => {
      const { count } = run([503, 200, 503, 200]);
      expect(await count(REQ)).toBe(9);
      expect(await count(REQ)).toBe(9);
    });

    test("a 503 chain under a 5000 ms budget waits once and stops", async () => {
      const { calls, waits, count } = run([503, 503, 503], { deadlineMs: 5000 });
      expect((await failure(count(REQ))).message).toBe("HTTP 503");
      expect(waits).toEqual([2000]);
      expect(calls).toHaveLength(2);
    });

    test("429 and 5xx waits draw on one budget", async () => {
      const { fetchFn, calls } = scripted(
        () => json(429, {}, { "retry-after": "4" }),
        () => json(503, {}),
      );
      const waits: number[] = [];
      const count = countTokensClient({
        readToken,
        fetchFn,
        deadlineMs: 5000,
        sleep: async (ms) => void waits.push(ms),
      });
      expect((await failure(count(REQ))).message).toBe("HTTP 503");
      expect(waits).toEqual([4000]);
      expect(calls).toHaveLength(2);
    });

    test("a retry-after beyond the budget fails at once without sleeping", async () => {
      const { fetchFn, calls } = scripted(() => json(503, {}, { "retry-after": "60" }));
      const waits: number[] = [];
      const count = countTokensClient({
        readToken,
        fetchFn,
        deadlineMs: 5000,
        sleep: async (ms) => void waits.push(ms),
      });
      expect((await failure(count(REQ))).message).toBe("HTTP 503");
      expect(waits).toEqual([]);
      expect(calls).toHaveLength(1);
    });

    test("the wait budget is shared by every call on one client", async () => {
      const { fetchFn } = scripted(
        () => json(503, {}),
        () => json(200, { input_tokens: 1 }),
        () => json(503, {}),
        () => json(200, { input_tokens: 1 }),
      );
      const waits: number[] = [];
      const count = countTokensClient({
        readToken,
        fetchFn,
        deadlineMs: 3000,
        sleep: async (ms) => void waits.push(ms),
      });
      expect(await count(REQ)).toBe(1);
      expect((await failure(count(REQ))).message).toBe("HTTP 503");
      expect(waits).toEqual([2000]);
    });

    test("cancels a retried response body before sleeping", async () => {
      for (const status of [429, 503]) {
        let cancelled = false;
        const body = new ReadableStream({
          cancel() {
            cancelled = true;
          },
        });
        const first = () => new Response(body, { status, headers: { "retry-after": "1" } });
        const { fetchFn } = scripted(first, () => json(200, { input_tokens: 1 }));
        let cancelledAtSleep = false;
        const count = countTokensClient({
          readToken,
          fetchFn,
          sleep: async () => {
            cancelledAtSleep = cancelled;
          },
        });
        await count(REQ);
        expect(cancelledAtSleep).toBe(true);
      }
    });

    test("cancels the response body when the wait would exceed the budget", async () => {
      for (const status of [429, 503]) {
        let cancelled = false;
        const body = new ReadableStream({
          cancel() {
            cancelled = true;
          },
        });
        const { fetchFn } = scripted(
          () => new Response(body, { status, headers: { "retry-after": "60" } }),
        );
        const count = countTokensClient({
          readToken,
          fetchFn,
          deadlineMs: 5000,
          sleep: async () => {},
        });
        await failure(count(REQ));
        expect(cancelled).toBe(true);
      }
    });

    test("a body that already errored does not stop the retry", async () => {
      for (const status of [429, 503]) {
        const broken = () =>
          new Response(
            new ReadableStream({
              start(c) {
                c.error(new Error("connection reset"));
              },
            }),
            { status, headers: { "retry-after": "1" } },
          );
        const { fetchFn } = scripted(broken, () => json(200, { input_tokens: 4 }));
        const count = countTokensClient({ readToken, fetchFn, sleep: async () => {} });
        expect(await count(REQ)).toBe(4);
      }
    });

    test("does not retry other 4xx statuses", async () => {
      for (const status of [403, 404, 413]) {
        const { calls, waits, count } = run([status, 200]);
        expect((await failure(count(REQ))).message).toBe(`HTTP ${status}`);
        expect(calls).toHaveLength(1);
        expect(waits).toEqual([]);
      }
    });

    test("stops when the shared wait budget would be exceeded", async () => {
      const { calls, count } = run([503], { deadlineMs: 1500 });
      expect((await failure(count(REQ))).message).toBe("HTTP 503");
      expect(calls).toHaveLength(1);
    });
  });

  test("strips a field the endpoint rejects and retries", async () => {
    const { calls, fetchFn } = scripted(
      () =>
        json(400, {
          error: { message: "tools.0.defer_loading: Extra inputs are not permitted" },
        }),
      () => json(200, { input_tokens: 9 }),
    );
    const count = countTokensClient({ readToken, fetchFn });
    const req = {
      ...REQ,
      tools: [
        { name: "t", description: "d", input_schema: { type: "object" }, defer_loading: true },
      ],
    };
    expect(await count(req)).toBe(9);
    expect(JSON.parse(String(calls[0]?.init.body)).tools[0].defer_loading).toBe(true);
    expect(JSON.parse(String(calls[1]?.init.body)).tools[0]).toEqual({
      name: "t",
      description: "d",
      input_schema: { type: "object" },
    });
    expect([...count.stripped]).toEqual(["defer_loading"]);
    await count(req);
    expect(JSON.parse(String(calls[2]?.init.body)).tools[0].defer_loading).toBeUndefined();
  });

  test("does not loop when a stripped field is rejected again", async () => {
    const { fetchFn } = scripted(() =>
      json(400, { error: { message: "tools.0.defer_loading: Extra inputs are not permitted" } }),
    );
    const e = await failure(countTokensClient({ readToken, fetchFn })(REQ));
    expect(e.message).toBe("HTTP 400");
  });

  test("only strips allowlisted tool keys, and fails on any other named field", async () => {
    const { calls, fetchFn } = scripted(() =>
      json(400, { error: { message: "tools.0.name: Extra inputs are not permitted" } }),
    );
    const count = countTokensClient({ readToken, fetchFn });
    const req = {
      ...REQ,
      tools: [{ name: "t", description: "d", input_schema: { type: "object" } }],
    };
    expect((await failure(count(req))).message).toBe("HTTP 400");
    expect(calls).toHaveLength(1);
    expect(count.stripped.size).toBe(0);
  });

  test("strips cache_control as well as defer_loading", async () => {
    const { fetchFn } = scripted(
      () =>
        json(400, { error: { message: "tools.1.cache_control: Extra inputs are not permitted" } }),
      () => json(200, { input_tokens: 3 }),
    );
    const count = countTokensClient({ readToken, fetchFn });
    expect(await count({ ...REQ, tools: [{ name: "t" }, { name: "u", cache_control: {} }] })).toBe(
      3,
    );
    expect([...count.stripped]).toEqual(["cache_control"]);
  });

  test("caps 400 retries per client at five, across strips and beta drops", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `b${i + 1}`);
    const { calls, fetchFn } = scripted(
      ...names.map(
        (n) => () =>
          json(400, {
            error: {
              message: `Unexpected value(s) \`${n}\` for the \`anthropic-beta\` header. Please consult our documentation.`,
            },
          }),
      ),
    );
    const count = countTokensClient({ readToken, fetchFn });
    const e = await failure(count({ ...REQ, betas: names }));
    expect(e.message).toBe("HTTP 400");
    expect(calls).toHaveLength(6);
    const again = await failure(count({ ...REQ, betas: names }));
    expect(again.message).toBe("HTTP 400");
    expect(calls).toHaveLength(7);
  });

  test("shares the 429 wait budget across calls on one client", async () => {
    const responses = [429, 200, 429, 200];
    let i = 0;
    const fetchFn = (async () =>
      responses[i++] === 429
        ? json(429, {}, { "retry-after": "6" })
        : json(200, { input_tokens: 1 })) as unknown as typeof fetch;
    const waits: number[] = [];
    const count = countTokensClient({
      readToken,
      fetchFn,
      deadlineMs: 10000,
      sleep: async (ms) => void waits.push(ms),
    });
    await count(REQ);
    const e = await failure(count(REQ));
    expect(e.message).toBe("rate limited");
    expect(waits).toEqual([6000]);
  });

  test("never waits less than one second on a 429", async () => {
    const { fetchFn } = scripted(
      () => json(429, {}, { "retry-after": "0.2" }),
      () => json(200, { input_tokens: 1 }),
    );
    const waits: number[] = [];
    const count = countTokensClient({
      readToken,
      fetchFn,
      sleep: async (ms) => void waits.push(ms),
    });
    await count(REQ);
    expect(waits).toEqual([1000]);
  });

  test("throws NoToken when the keychain read fails", async () => {
    const { calls, fetchFn } = scripted(() => json(200, { input_tokens: 1 }));
    const count = countTokensClient({
      readToken: () => ({ ok: false, state: "no-credentials" }),
      fetchFn,
    });
    expect(await failure(count(REQ))).toBeInstanceOf(NoToken);
    expect(calls).toHaveLength(0);
  });

  test("never logs or returns the token", async () => {
    const errors: Error[] = [];
    for (const res of [json(401, {}), json(500, {}), json(429, {})]) {
      const count = countTokensClient({
        readToken,
        fetchFn: scripted(() => res.clone()).fetchFn,
        deadlineMs: 0,
        sleep: async () => {},
      });
      errors.push(await failure(count(REQ)));
    }
    const down = (async () => {
      throw new Error(TOKEN);
    }) as unknown as typeof fetch;
    errors.push(await failure(countTokensClient({ readToken, fetchFn: down })(REQ)));
    for (const e of errors)
      expect(JSON.stringify({ e, m: e.message, s: String(e), st: e.stack })).not.toContain(TOKEN);
  });
});

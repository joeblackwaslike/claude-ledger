import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type LineCtx, parseLine } from "../src/transcript";
import { workKind } from "../src/work-kind";

const ctx: LineCtx = {
  sessionId: "sess-1",
  agentId: null,
  parentSessionId: null,
  agentType: null,
  spawnDepth: null,
};
const lines = (f: string) =>
  readFileSync(join(import.meta.dir, "fixtures", f), "utf8")
    .trim()
    .split("\n");

describe("parseLine", () => {
  const s = lines("session.jsonl");

  test("usage line maps tokens and key", () => {
    const r = parseLine(s[0] as string, ctx);
    if (r.kind !== "usage") throw new Error("expected usage");
    expect(r.usage).toMatchObject({
      source: "transcript",
      dedupeKey: "msg_a|req_a",
      input: 2,
      output: 1110,
      cacheWrite5m: 5721,
      cacheWrite1h: 50000,
      cacheRead: 34585,
      model: "claude-sonnet-5-5",
      exact: 1,
      sessionId: "sess-1",
      project: "/Users/joe/proj",
      branch: "main",
      ts: "2026-11-08T08:45:04.845Z",
    });
    expect(r.tools).toEqual([]);
  });

  test("split reply lines share a dedupeKey", () => {
    const keys = s.slice(0, 3).map((l) => {
      const r = parseLine(l, ctx);
      return r.kind === "usage" ? r.usage.dedupeKey : null;
    });
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBe("msg_a|req_a");
  });

  test("tool_use rows carry bash class", () => {
    const r = parseLine(s[3] as string, ctx);
    if (r.kind !== "usage") throw new Error("expected usage");
    expect(r.tools).toEqual([
      {
        sessionId: "sess-1",
        toolUseId: "toolu_1",
        tool: "Bash",
        bashClass: "git",
        ts: "2026-11-08T08:45:04.845Z",
        usageDedupeKey: "msg_b|req_b",
        inputHash: expect.stringMatching(/^[0-9a-f]{16}$/),
      },
    ]);
  });

  test("user line is skip", () => {
    expect(parseLine(s[4] as string, ctx)).toEqual({ kind: "skip" });
  });

  test("unknown type reports a shape", () => {
    const r = parseLine(s[5] as string, ctx);
    expect(r.kind).toBe("unknown");
    if (r.kind === "unknown") expect(r.shape).toContain("mystery");
  });

  test("invalid json is unknown", () => {
    expect(parseLine("{nope", ctx).kind).toBe("unknown");
  });

  test("missing cache_creation falls back to 5m", () => {
    const r = parseLine(lines("subagent.jsonl")[0] as string, {
      ...ctx,
      agentId: "a1",
      parentSessionId: "p",
      agentType: "Explore",
      spawnDepth: 1,
    });
    if (r.kind !== "usage") throw new Error("expected usage");
    expect(r.usage).toMatchObject({
      cacheWrite5m: 100,
      cacheWrite1h: 0,
      agentId: "a1",
      parentSessionId: "p",
      agentType: "Explore",
      spawnDepth: 1,
    });
    expect(r.tools[0]).toMatchObject({ tool: "Read", bashClass: null });
  });
});

describe("cache write breakdown", () => {
  const mk = (usage: object) =>
    parseLine(
      JSON.stringify({
        type: "assistant",
        timestamp: "t",
        requestId: "r",
        message: { id: "m", usage, content: [] },
      }),
      ctx,
    );
  const writes = (usage: object) => {
    const r = mk(usage);
    if (r.kind !== "usage") throw new Error("expected usage");
    return [r.usage.cacheWrite5m, r.usage.cacheWrite1h];
  };

  test("empty cache_creation falls back to total", () => {
    expect(writes({ cache_creation_input_tokens: 700, cache_creation: {} })).toEqual([700, 0]);
  });

  test("one-field breakdown zero-fills the other", () => {
    const only1h = {
      cache_creation_input_tokens: 9,
      cache_creation: { ephemeral_1h_input_tokens: 9 },
    };
    expect(writes(only1h)).toEqual([0, 9]);
    const only5m = {
      cache_creation_input_tokens: 4,
      cache_creation: { ephemeral_5m_input_tokens: 4 },
    };
    expect(writes(only5m)).toEqual([4, 0]);
  });
});

describe("streamed lines and bad tool blocks", () => {
  const line = (output: number, content: object[]) =>
    JSON.stringify({
      type: "assistant",
      timestamp: "t",
      requestId: "r",
      message: { id: "m", usage: { input_tokens: 1, output_tokens: output }, content },
    });

  test("different output_tokens still share a dedupeKey", () => {
    const a = parseLine(line(10, []), ctx);
    const b = parseLine(line(250, []), ctx);
    if (a.kind !== "usage" || b.kind !== "usage") throw new Error("expected usage");
    expect(a.usage.dedupeKey).toBe(b.usage.dedupeKey);
    expect([a.usage.output, b.usage.output]).toEqual([10, 250]);
  });

  test("malformed tool_use block is counted", () => {
    const r = parseLine(line(1, [{ type: "tool_use", name: "Bash" }]), ctx);
    if (r.kind !== "usage") throw new Error("expected usage");
    expect(r.tools).toEqual([]);
    expect(r.unknownTools).toBe(1);
  });
});

describe("tool input hash", () => {
  const hash = (input?: object) => {
    const block = { type: "tool_use", id: "u", name: "Read", ...(input ? { input } : {}) };
    const r = parseLine(
      JSON.stringify({
        type: "assistant",
        timestamp: "t",
        requestId: "r",
        message: { id: "m", usage: { input_tokens: 1, output_tokens: 1 }, content: [block] },
      }),
      ctx,
    );
    if (r.kind !== "usage") throw new Error("expected usage");
    return r.tools[0]?.inputHash;
  };

  test("same tool input in a different key order hashes the same", () => {
    expect(hash({ a: 1, b: { c: 2, d: [1, { y: 1, x: 2 }] } })).toBe(
      hash({ b: { d: [1, { x: 2, y: 1 }], c: 2 }, a: 1 }),
    );
  });

  test("different inputs hash differently", () => {
    expect(hash({ a: 1 })).not.toBe(hash({ a: 2 }));
    expect(hash({ a: [1, 2] })).not.toBe(hash({ a: [2, 1] }));
  });

  test("tool_use with no input has a null hash", () => {
    expect(hash()).toBeNull();
  });
});

describe("non-billing records are skipped", () => {
  test.each([
    "user",
    "system",
    "summary",
    "attachment",
    "last-prompt",
    "ai-title",
    "permission-mode",
    "mode",
    "atis-latch",
    "file-history-snapshot",
    "file-history-delta",
    "recall-record",
    "cost-state",
    "pr-link",
    "queue-operation",
    "tools-used",
    "api-request",
    "api-request-blob",
    "api-request-shape",
    "fork-context-ref",
    "custom-title",
    "agent-name",
    "relocated",
    "started",
    "result",
    "launched",
    "progress",
    "worktree-state",
    "frame-link",
    "agent-setting",
    "continued-in",
  ])("%s", (type) => {
    expect(parseLine(JSON.stringify({ type }), ctx)).toEqual({ kind: "skip" });
  });

  const reply = (extra: object, usage: object) =>
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-11-08T08:45:04.845Z",
      requestId: "r",
      message: { id: "m", model: "claude-sonnet-5-5", usage, content: [], ...extra },
    });

  test("synthetic model reply is skip", () => {
    expect(parseLine(reply({ model: "<synthetic>" }, { input_tokens: 0 }), ctx)).toEqual({
      kind: "skip",
    });
  });

  test("api error reply is skip", () => {
    const line = JSON.stringify({ type: "assistant", isApiErrorMessage: true, message: {} });
    expect(parseLine(line, ctx)).toEqual({ kind: "skip" });
  });

  test("all-zero usage is skip", () => {
    const zero = { input_tokens: 0, output_tokens: 0 };
    expect(parseLine(reply({}, zero), ctx)).toEqual({ kind: "skip" });
  });

  test("nonzero usage on a synthetic reply is parsed", () => {
    const r = parseLine(reply({ model: "<synthetic>" }, { output_tokens: 5 }), ctx);
    expect(r.kind).toBe("usage");
  });

  test("usage with only cache_creation breakdown nonzero is not skipped", () => {
    const u = { input_tokens: 0, cache_creation: { ephemeral_1h_input_tokens: 9 } };
    expect(parseLine(reply({}, u), ctx).kind).toBe("usage");
  });

  test("empty usage object is unknown", () => {
    expect(parseLine(reply({}, {}), ctx).kind).toBe("unknown");
    expect(parseLine(reply({ model: "<synthetic>" }, {}), ctx).kind).toBe("unknown");
  });

  test("assistant without usage stays unknown", () => {
    const line = JSON.stringify({ type: "assistant", timestamp: "t", message: { id: "m" } });
    expect(parseLine(line, ctx).kind).toBe("unknown");
  });

  test("reply without requestId is parsed with an id-only key", () => {
    const line = JSON.stringify({
      type: "assistant",
      timestamp: "2026-11-08T08:45:04.845Z",
      message: { id: "m1", model: "claude-opus-4-7", usage: { output_tokens: 7 }, content: [] },
    });
    const r = parseLine(line, ctx);
    expect(r.kind).toBe("usage");
    if (r.kind === "usage") expect(r.usage.dedupeKey).toBe("m1|");
  });

  test("reply from a non-Claude model is skip", () => {
    expect(parseLine(reply({ model: "glm-4.7" }, { output_tokens: 5 }), ctx)).toEqual({
      kind: "skip",
    });
  });

  test("unrecognized type stays unknown", () => {
    expect(parseLine('{"type":"brand-new"}', ctx).kind).toBe("unknown");
  });
});

describe("workKind", () => {
  test.each([
    [["Edit"], null, "coding"],
    [["Read", "Grep"], "review this PR", "review"],
    [["WebSearch"], null, "research"],
    [["ExitPlanMode"], null, "planning"],
    [["Bash"], "git commit", "git"],
    [[], null, "background"],
  ])("%p %p -> %p", (tools, prompt, want) => {
    expect(workKind(tools as string[], prompt as string | null)).toBe(want);
  });
});

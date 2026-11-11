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

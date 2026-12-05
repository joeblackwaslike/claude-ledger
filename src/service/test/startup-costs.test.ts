import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import { cachedCount, configCost, pieceCost, textCost } from "../src/startup/costs";
import { CountFailed, type CountFn, type CountRequest } from "../src/startup/count-tokens";
import { extractPieces, hashPiece } from "../src/startup/pieces";
import { readHead, rebuildFirstRequest } from "../src/startup/request";

const fixtures = `${import.meta.dir}/fixtures/startup`;
const MODEL = "claude-test-1";

let dir: string;
let ledger: Ledger;
let bodies: CountRequest[];

const count: CountFn = async (req) => {
  bodies.push(req);
  return JSON.stringify(req).length;
};
const len = (v: unknown) => JSON.stringify(v).length;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-costs-"));
  ledger = new Ledger(join(dir, "ledger.db"));
  bodies = [];
});
afterEach(() => {
  ledger.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const USER_X = { role: "user", content: "x" };
const MIN_TOOL = { name: "x", description: "x", input_schema: { type: "object" } };

describe("pieceCost", () => {
  test("counts a piece once per model and reuses the cache", async () => {
    const p = { hash: hashPiece("system", "hello"), kind: "system" as const, payload: "hello" };
    const first = await pieceCost(ledger, count, MODEL, p);
    const calls = bodies.length;
    expect(calls).toBe(2);
    expect(await pieceCost(ledger, count, MODEL, p)).toBe(first);
    expect(bodies).toHaveLength(calls);
    expect(cachedCount(ledger, MODEL, p.hash)).toBe(first);
    expect(cachedCount(ledger, "other-model", p.hash)).toBeNull();
    await pieceCost(ledger, count, "other-model", p);
    expect(bodies).toHaveLength(calls + 2);
  });

  test("refuses to store a probe that counts below its baseline", async () => {
    let n = 0;
    const shrinking: CountFn = async () => 100 - 10 * n++;
    const p = { hash: hashPiece("system", "hello"), kind: "system" as const, payload: "hello" };
    const err = await pieceCost(ledger, shrinking, MODEL, p).catch((e) => e);
    expect(err).toBeInstanceOf(CountFailed);
    expect((err as Error).message).toBe("unexpected response");
    expect(cachedCount(ledger, MODEL, p.hash)).toBeNull();
  });

  test("shares one baseline per kind across pieces", async () => {
    for (const text of ["a", "bb", "ccc"])
      await pieceCost(ledger, count, MODEL, {
        hash: hashPiece("message", text),
        kind: "message",
        payload: text,
      });
    expect(bodies).toHaveLength(4);
  });

  test("subtracts the kind's baseline", async () => {
    const block = "hello";
    expect(
      await pieceCost(ledger, count, MODEL, { hash: "s", kind: "system", payload: block }),
    ).toBe(
      len({ system: [{ type: "text", text: block }], messages: [USER_X] }) -
        len({ messages: [USER_X] }),
    );
    const tool = { name: "t", description: "d", input_schema: { type: "object" } };
    expect(await pieceCost(ledger, count, MODEL, { hash: "t", kind: "tool", payload: tool })).toBe(
      len({ tools: [MIN_TOOL, tool], messages: [USER_X] }) -
        len({ tools: [MIN_TOOL], messages: [USER_X] }),
    );
    expect(await textCost(ledger, count, MODEL, "body")).toBe(
      len({ messages: [{ role: "user", content: "x\nbody" }] }) - len({ messages: [USER_X] }),
    );
    expect(cachedCount(ledger, MODEL, hashPiece("message", "body"))).not.toBeNull();
    expect(cachedCount(ledger, MODEL, "baseline:system")).toBe(
      len({ model: MODEL, messages: [USER_X] }),
    );
  });
});

describe("beta sets", () => {
  const p = { hash: hashPiece("system", "hello"), kind: "system" as const, payload: "hello" };

  test("betas are sent with every probe but never key the cache", async () => {
    const first = await pieceCost(ledger, count, MODEL, p, ["b", "a"]);
    expect(bodies.every((b) => b.betas?.join() === "b,a")).toBe(true);
    expect(cachedCount(ledger, MODEL, p.hash)).toBe(first);
    const calls = bodies.length;
    expect(await pieceCost(ledger, count, MODEL, p, ["z"])).toBe(first);
    expect(await pieceCost(ledger, count, MODEL, p)).toBe(first);
    expect(bodies).toHaveLength(calls);
  });

  test("textCost and configCost pass the betas", async () => {
    await textCost(ledger, count, MODEL, "t", ["a"]);
    await configCost(ledger, count, MODEL, { system: [], tools: [], sentParts: ["z"] }, "c", ["a"]);
    expect(bodies.every((b) => b.betas?.join() === "a")).toBe(true);
  });
});

describe("configCost", () => {
  test("counts system, tools and the sent parts once, cached by config hash", async () => {
    const req = {
      system: [{ type: "text" as const, text: "s" }],
      tools: [MIN_TOOL],
      sentParts: ["a", "b"],
    };
    const n = await configCost(ledger, count, MODEL, req, "cfg-1");
    expect(bodies[0]).toEqual({
      model: MODEL,
      system: req.system,
      tools: req.tools,
      messages: [{ role: "user", content: "a\nb" }],
    });
    expect(await configCost(ledger, count, MODEL, req, "cfg-1")).toBe(n);
    expect(bodies).toHaveLength(1);
  });
});

describe("system-only request", () => {
  test("configCost never sends an empty user message", async () => {
    await configCost(ledger, count, MODEL, { system: [], tools: [], sentParts: [] }, "empty");
    expect(bodies[0]?.messages[0]?.content).toBe("x");
  });
});

describe("held-back text", () => {
  test("sends no held-back text", async () => {
    for (const [name, subagent] of [
      ["session.jsonl", false],
      ["subagent.jsonl", true],
      ["wrapped.jsonl", false],
      ["two-message.jsonl", false],
    ] as const) {
      const lines = await readHead(`${fixtures}/${name}`);
      const req = rebuildFirstRequest(lines);
      if (!req) throw new Error(`no request in ${name}`);
      const ex = extractPieces(req, (p) => p, subagent);
      for (const p of ex.pieces) await pieceCost(ledger, count, req.model, p, req.betas);
      const sentParts = ex.pieces
        .filter((p) => p.kind === "message")
        .map((p) => p.payload as string);
      await configCost(
        ledger,
        count,
        req.model,
        { system: ex.system, tools: req.tools, sentParts },
        `cfg-${name}`,
        req.betas,
      );
      expect(ex.heldBack.length).toBeGreaterThan(0);
    }
    expect(bodies.length).toBeGreaterThan(10);
    for (const b of bodies) expect(JSON.stringify(b)).not.toContain("SENTINEL-");
  });
});

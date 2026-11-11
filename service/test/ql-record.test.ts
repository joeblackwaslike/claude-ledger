import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bin = join(import.meta.dir, "..", "bin", "ql-record.ts");
const run = async (args: string[], stdin: string, inbox: string) => {
  const p = Bun.spawn(["bun", bin, ...args], {
    stdin: new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, QL_INBOX: inbox },
  });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { out, err, code };
};

test("appends one JSON line and prints nothing", async () => {
  const inbox = join(mkdtempSync(join(tmpdir(), "qlr-")), "sub", "inbox.jsonl");
  const env = { usage: { input_tokens: 1 }, total_cost_usd: 0.1 };
  const r = await run(["--source", "mistake-mining:label"], JSON.stringify(env), inbox);
  expect(r).toEqual({ out: "", err: "", code: 0 });
  const lines = readFileSync(inbox, "utf8").trim().split("\n");
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0] as string)).toMatchObject({
    source: "mistake-mining:label",
    envelope: env,
  });
});

test("garbage stdin or missing source exits 0 and writes nothing", async () => {
  const inbox = join(mkdtempSync(join(tmpdir(), "qlr-")), "inbox.jsonl");
  expect((await run(["--source", "x"], "not json", inbox)).code).toBe(0);
  expect((await run([], "{}", inbox)).code).toBe(0);
  expect(existsSync(inbox)).toBe(false);
});

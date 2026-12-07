import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { type OutputResult, startupOutput } from "../src/startup/output";
import { loadProfile, profilePass } from "../src/startup/profile";

const fixtures = `${import.meta.dir}/fixtures/startup`;
const HELD_BACK = [
  "SENTINEL-PROMPT-7731",
  "SENTINEL-ENV-7731",
  "SENTINEL-GIT-7731",
  "SENTINEL-SYSENV-7731",
  "SENTINEL-SYSGIT-7731",
];

let dir: string;
let home: string;
let ledger: Ledger;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-output-"));
  home = join(dir, "home");
  cpSync(`${fixtures}/home`, home, { recursive: true });
  ledger = new Ledger(join(dir, "ledger.db"));
});
afterEach(() => {
  ledger.db.close();
  rmSync(dir, { recursive: true, force: true });
});

function ingestable(text: string, salt: string): string {
  return text
    .split("\n")
    .filter(Boolean)
    .map((l, i) => {
      const rec = JSON.parse(l);
      if (rec.type !== "assistant") return l;
      rec.timestamp = `2026-12-01T10:00:0${i}.000Z`;
      rec.requestId = `req_${salt}_${i}`;
      rec.message.id = `msg_${salt}_${i}`;
      rec.message.model = "claude-sonnet-5-5";
      return JSON.stringify(rec);
    })
    .join("\n");
}

async function profiled(
  fixture: string,
  rel: string,
  edit: (text: string) => string = (t) => t,
): Promise<string> {
  const file = join(dir, "projects", rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(
    file,
    `${ingestable(edit(await Bun.file(`${fixtures}/${fixture}`).text()), rel)}\n`,
  );
  await ingestFile(ledger, file, {});
  await profilePass(ledger, { home, log: () => {} });
  return file;
}

function piecesOf(r: OutputResult) {
  if (!("pieces" in r)) throw new Error(`expected pieces, got ${r.reason}`);
  return r.pieces;
}

describe("startupOutput", () => {
  test("returns every counted piece in send order", async () => {
    await profiled("session.jsonl", "p/o1.jsonl");
    const stored = loadProfile(ledger, "o1", null);
    const out = piecesOf(await startupOutput(ledger, "o1", null, home));
    const counted = out.filter((p) => p.hash !== null);
    expect(counted.map((p) => p.group)).toEqual(stored?.pieces.map((p) => p.group) ?? []);
    expect(counted.map((p) => p.hash)).toEqual(stored?.pieces.map((p) => p.hash) ?? []);
    expect(counted.every((p) => !p.stale)).toBe(true);
  });

  test("emits a per-source row right after the skill listing with the breakdown's source label", async () => {
    await profiled("session.jsonl", "p/o2.jsonl");
    const out = piecesOf(await startupOutput(ledger, "o2", null, home));
    const at = out.findIndex((p) => p.label === "Skill listing");
    const rows = out.slice(at + 1).filter((p) => p.hash === null);
    expect(rows.length).toBeGreaterThan(0);
    expect(out.slice(at + 1, at + 1 + rows.length).every((p) => p.hash === null)).toBe(true);
    expect(rows.every((p) => p.group === "Listings" && p.text.startsWith("- "))).toBe(true);
    expect(rows.map((p) => p.label)).toContain("plugin · plugin-a");
    expect(rows.every((p) => p.listing === "skill" || p.listing === "command")).toBe(true);
  });

  test("never returns held-back sections", async () => {
    await profiled("session.jsonl", "p/o3.jsonl");
    const json = JSON.stringify(await startupOutput(ledger, "o3", null, home));
    for (const marker of HELD_BACK) expect(json).not.toContain(marker);
  });

  test("pretty-prints tool definitions", async () => {
    await profiled("session.jsonl", "p/o4.jsonl");
    const tool = piecesOf(await startupOutput(ledger, "o4", null, home)).find(
      (p) => p.group === "Tool definitions",
    );
    expect(tool?.text).toContain('"\n  ');
  });

  test("reports a missing transcript", async () => {
    const file = await profiled("session.jsonl", "p/o5.jsonl");
    unlinkSync(file);
    expect(await startupOutput(ledger, "o5", null, home)).toEqual({
      reason: "transcript-missing",
    });
  });

  test("reports a transcript with no request record", async () => {
    await profiled("no-request.jsonl", "p/o6.jsonl");
    expect(await startupOutput(ledger, "o6", null, home)).toEqual({ reason: "no-request" });
  });

  test("reports a session the ledger has no profile for", async () => {
    expect(await startupOutput(ledger, "nope", null, home)).toEqual({
      reason: "unknown-session",
    });
  });

  test("marks pieces whose hash changed as stale", async () => {
    const file = await profiled("session.jsonl", "p/o7.jsonl");
    writeFileSync(file, readFileSync(file, "utf8").replace("Block zero.", "Block changed."));
    const out = piecesOf(await startupOutput(ledger, "o7", null, home));
    expect(out.filter((p) => p.stale).map((p) => p.label)).toEqual(["System prompt · block 0"]);
  });

  test("serves a subagent's own pieces", async () => {
    await profiled("subagent.jsonl", "p/o8/subagents/agent-x1.jsonl");
    const stored = loadProfile(ledger, "o8", "x1");
    const out = piecesOf(await startupOutput(ledger, "o8", "x1", home));
    expect(out.filter((p) => p.hash !== null).map((p) => p.hash)).toEqual(
      stored?.pieces.map((p) => p.hash) ?? [],
    );
  });

  test("never returns a subagent's task text or earlier messages", async () => {
    await profiled("subagent.jsonl", "p/o9/subagents/agent-x9.jsonl", (t) =>
      t
        .replace("SENTINEL-TASK-7731", "MARKER_SUBTASK_9k")
        .replace("SENTINEL-INHERITED-7731", "MARKER_EARLIER_9k"),
    );
    const json = JSON.stringify(await startupOutput(ledger, "o9", "x9", home));
    expect(json).not.toContain("MARKER_SUBTASK_9k");
    expect(json).not.toContain("MARKER_EARLIER_9k");
    expect(json).toContain("ALPHA HOOK ACTIVE synthetic text.");
    expect(json).toContain("Synthetic rules block one");
  });
});

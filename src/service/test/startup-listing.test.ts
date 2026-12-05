import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  classifyEntries,
  countEntries,
  listingGroups,
  newClassifyMemo,
  splitListing,
} from "../src/startup/listing";
import { extractPieces } from "../src/startup/pieces";
import { rebuildFirstRequest } from "../src/startup/request";

const dir = `${import.meta.dir}/fixtures/startup`;

async function fixtureBlocks() {
  const lines = (await Bun.file(`${dir}/session.jsonl`).text()).split("\n").filter(Boolean);
  const req = rebuildFirstRequest(lines);
  if (!req) throw new Error("no request");
  return extractPieces(req, (p) => p);
}

function fakeHome(): string {
  const home = mkdtempSync(join(tmpdir(), "ledger-home-"));
  cpSync(`${dir}/home`, home, { recursive: true });
  mkdirSync(`${home}/vendor/skills/ecc/tdd`, { recursive: true });
  mkdirSync(`${home}/.claude/skills`, { recursive: true });
  symlinkSync("../../vendor/skills/ecc/tdd", `${home}/.claude/skills/tdd`);
  return home;
}

describe("splitListing", () => {
  test("splits entries and keeps continuation lines", async () => {
    const { listingText } = await fixtureBlocks();
    const { header, entries } = splitListing(listingText ?? "");
    expect(header).toBe("The following skills are available for use with the Skill tool:");
    expect(entries).toHaveLength(6);
    const wrapped = splitListing("Header:\n\n- a: first line\n  second line\n- b: next");
    expect(wrapped.entries).toEqual(["- a: first line\n  second line", "- b: next"]);
  });

  test("stops at the next block boundary", () => {
    const { entries } = splitListing(
      "Header:\n- a: x\nAvailable agent types for the Agent tool:\n- Explore: y",
    );
    expect(entries).toEqual(["- a: x"]);
  });
});

describe("classifyEntries", () => {
  const entry = (n: string) => `- ${n}: desc`;

  test("classifies plugin skills and commands from the manifest", () => {
    const out = classifyEntries([entry("plugin-a:skill-x"), entry("plugin-a:cmd-y")], fakeHome());
    expect(out.map((e) => [e.name, e.kind, e.source])).toEqual([
      ["plugin-a:skill-x", "skill", "plugin · plugin-a"],
      ["plugin-a:cmd-y", "command", "plugin · plugin-a"],
    ]);
  });

  test("maps the lessons prefix to lessons-learned", () => {
    const [e] = classifyEntries([entry("lessons:add")], fakeHome());
    expect([e?.kind, e?.source]).toEqual(["command", "plugin · lessons"]);
  });

  test("resolves unprefixed entries through symlinks", () => {
    const out = classifyEntries([entry("tdd"), entry("my-cmd"), "- builtin-thing"], fakeHome());
    expect(out.map((e) => [e.kind, e.source])).toEqual([
      ["skill", "ECC skills"],
      ["command", "your commands"],
      ["skill", "built into Claude Code"],
    ]);
  });

  test("classifies harness skills, other skills and ECC commands", () => {
    const home = fakeHome();
    mkdirSync(`${home}/vendor/skills/harness/h1`, { recursive: true });
    mkdirSync(`${home}/vendor/skills/mine/m1`, { recursive: true });
    mkdirSync(`${home}/vendor/commands/ecc`, { recursive: true });
    writeFileSync(`${home}/vendor/commands/ecc/e1.md`, "x");
    symlinkSync("../../vendor/skills/harness/h1", `${home}/.claude/skills/h1`);
    symlinkSync("../../vendor/skills/mine/m1", `${home}/.claude/skills/m1`);
    symlinkSync("../../vendor/commands/ecc/e1.md", `${home}/.claude/commands/e1.md`);
    const out = classifyEntries([entry("h1"), entry("m1"), entry("e1")], home);
    expect(out.map((e) => e.source)).toEqual([
      "agent-harness skills",
      "your skills",
      "ECC commands",
    ]);
  });

  test("classifies project-scoped skills and commands from the session's project", () => {
    const home = fakeHome();
    const project = mkdtempSync(join(tmpdir(), "ledger-project-"));
    mkdirSync(`${project}/.claude/skills/proj-skill`, { recursive: true });
    mkdirSync(`${project}/.claude/commands`, { recursive: true });
    writeFileSync(`${project}/.claude/commands/proj-cmd.md`, "x");
    const names = [entry("proj-skill"), entry("proj-cmd"), entry("tdd"), entry("other")];
    const out = classifyEntries(names, home, project);
    expect(out.map((e) => [e.kind, e.source])).toEqual([
      ["skill", "project skills"],
      ["command", "project commands"],
      ["skill", "ECC skills"],
      ["skill", "built into Claude Code"],
    ]);
    expect(classifyEntries(names, home)[0]?.source).toBe("built into Claude Code");
  });

  test("treats names that could leave the skills and commands dirs as built in", () => {
    const home = fakeHome();
    const out = classifyEntries(
      [
        entry("../../vendor/skills/ecc/tdd"),
        entry("plugin-a:../skill-x"),
        entry(".."),
        entry("."),
        entry("p:.."),
        entry("p:."),
      ],
      home,
    );
    expect(out.map((e) => e.source)).toEqual([
      "built into Claude Code",
      "built into Claude Code",
      "built into Claude Code",
      "built into Claude Code",
      "built into Claude Code",
      "built into Claude Code",
    ]);
  });

  test("a shared memo reuses the plugin scan and earlier results", () => {
    const home = fakeHome();
    const memo = newClassifyMemo();
    const names = [entry("plugin-a:skill-x"), entry("tdd")];
    const first = classifyEntries(names, home, undefined, memo);
    rmSync(`${home}/.claude`, { recursive: true });
    expect(classifyEntries(names, home, undefined, memo)).toEqual(first);
    expect(classifyEntries(names, home).map((e) => e.source)).not.toEqual(
      first.map((e) => e.source),
    );
  });

  test("falls back to built in when the plugin root is unknown", () => {
    const [e] = classifyEntries([entry("nope:thing")], fakeHome());
    expect([e?.kind, e?.source]).toEqual(["skill", "plugin · nope"]);
  });
});

describe("counting and grouping", () => {
  test("counts agent and deferred entries", async () => {
    const { agentText, deferredText } = await fixtureBlocks();
    expect(countEntries(agentText ?? "")).toBe(3);
    expect(countEntries(deferredText ?? "")).toBe(5);
  });

  test("groups entries by listing and source", () => {
    const out = classifyEntries(["- plugin-a:skill-x: a", "- plugin-a:cmd-y: b"], fakeHome());
    const groups = listingGroups(out);
    expect(groups).toEqual([
      { listing: "skill", source: "plugin · plugin-a", entries: 1, text: "- plugin-a:skill-x: a" },
      { listing: "command", source: "plugin · plugin-a", entries: 1, text: "- plugin-a:cmd-y: b" },
    ]);
  });
});

describe("classifyEntries plugin manifests", () => {
  const entry = ["- plugin-a:cmd-y: A plugin command."];
  const manifest = (home: string) =>
    `${home}/.claude/plugins/cache/mkt/plugin-a/1.0.0/.claude-plugin/plugin.json`;

  test("treats a plugin version without a manifest as absent", () => {
    const home = fakeHome();
    rmSync(manifest(home));
    expect(classifyEntries(entry, home)[0]).toMatchObject({
      kind: "skill",
      source: "plugin · plugin-a",
    });
    rmSync(home, { recursive: true, force: true });
  });

  test("treats a malformed manifest as an absent plugin", () => {
    const home = fakeHome();
    writeFileSync(manifest(home), "{");
    expect(classifyEntries(entry, home)[0]).toMatchObject({
      kind: "skill",
      source: "plugin · plugin-a",
    });
    rmSync(home, { recursive: true, force: true });
  });

  test("treats an unreadable manifest as an absent plugin", () => {
    const home = fakeHome();
    chmodSync(manifest(home), 0o000);
    try {
      expect(classifyEntries(entry, home)[0]).toMatchObject({
        kind: "skill",
        source: "plugin · plugin-a",
      });
    } finally {
      chmodSync(manifest(home), 0o644);
      rmSync(home, { recursive: true, force: true });
    }
  });
});

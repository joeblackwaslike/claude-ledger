import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asLoadedFor, classifyPart, extractPieces, userLinks } from "../src/startup/pieces";
import { readHead, rebuildFirstRequest } from "../src/startup/request";
import { GROUP_ORDER } from "../src/startup/types";

const dir = `${import.meta.dir}/fixtures/startup`;
const linesOf = async (name: string) =>
  (await Bun.file(`${dir}/${name}`).text()).split("\n").filter(Boolean);
const asLoaded = (p: string) => p.replace("/Users/test", "~");

async function extract(name: string, subagent: boolean) {
  const lines = await linesOf(name);
  expect(lines.join("\n")).toContain("SENTINEL-");
  const req = rebuildFirstRequest(lines);
  if (!req) throw new Error("no request");
  return extractPieces(req, asLoaded, subagent);
}

describe("rebuildFirstRequest", () => {
  test("rebuilds the first request from shape, tail and blobs", async () => {
    const req = rebuildFirstRequest(await linesOf("session.jsonl"));
    expect(req?.model).toBe("claude-test-1");
    expect(req?.system).toHaveLength(3);
    expect(req?.tools).toHaveLength(4);
    expect(req?.messages).toHaveLength(1);
  });

  test("keeps only well-formed beta names", async () => {
    const lines = (await linesOf("session.jsonl")).map((l) =>
      l.includes('"api-request"') && l.includes("betas")
        ? JSON.stringify({
            ...JSON.parse(l),
            params: JSON.stringify({
              model: "m",
              betas: ["ok-beta_1.2", "a\r\nX: 1", "a,b", 7],
            }),
          })
        : l,
    );
    expect(rebuildFirstRequest(lines)?.betas).toEqual(["ok-beta_1.2"]);
  });

  test("returns null when the transcript has no request record", async () => {
    expect(rebuildFirstRequest(await linesOf("no-request.jsonl"))).toBeNull();
  });

  test("throws on a malformed record instead of reporting it as absent", async () => {
    const lines = await linesOf("session.jsonl");
    const corrupt = (field: string, value: string) =>
      lines.map((l) =>
        l.includes('"type":"api-request"')
          ? JSON.stringify({ ...JSON.parse(l), [field]: value })
          : l,
      );
    expect(() => rebuildFirstRequest(corrupt("params", "{"))).toThrow(SyntaxError);
    expect(() => rebuildFirstRequest(corrupt("tail", "{"))).toThrow(SyntaxError);
    expect(() => rebuildFirstRequest(corrupt("tail", '"not-a-list"'))).toThrow(TypeError);
    expect(() => rebuildFirstRequest([...lines, '{"type":"api-request-blob", broken'])).toThrow(
      SyntaxError,
    );
  });

  test("returns null when a tail blob is missing", async () => {
    const lines = (await linesOf("session.jsonl")).filter((l) => !l.includes('"hash":"b1"'));
    expect(rebuildFirstRequest(lines)).toBeNull();
  });
});

describe("classifyPart instruction paths", () => {
  test("keeps a path that contains spaces up to the annotation", () => {
    const text = (path: string, note: string) => `Contents of ${path} (${note}):\n\n# Rules`;
    expect(
      classifyPart(
        text("/Users/test/My Project/CLAUDE.md", "synthetic project instructions"),
        asLoaded,
        false,
      ),
    ).toEqual({ group: "Instructions", label: "~/My Project/CLAUDE.md" });
    expect(
      classifyPart(text("/Users/test/My (Old) Project/CLAUDE.md", "note x"), asLoaded, false),
    ).toEqual({ group: "Instructions", label: "~/My (Old) Project/CLAUDE.md" });
    expect(classifyPart("Contents of /Users/test/a.md\n# Rules", asLoaded, false)).toEqual({
      group: "Instructions",
      label: "~/a.md",
    });
  });
});

describe("readHead", () => {
  test("reads only up to the first assistant line", async () => {
    const head = await readHead(`${dir}/session.jsonl`);
    expect(head.length).toBeGreaterThan(0);
    expect(head.some((l) => l.includes('"type":"assistant"'))).toBe(false);
  });

  test("stops at maxBytes and drops the incomplete trailing line", async () => {
    const head = await readHead(`${dir}/session.jsonl`, 200);
    for (const l of head) expect(() => JSON.parse(l)).not.toThrow();
  });
});

describe("extractPieces", () => {
  test("classifies each part into the approved groups", async () => {
    const { pieces, listingText, agentText, deferredText } = await extract("session.jsonl", false);
    const labels = (g: string) => pieces.filter((p) => p.group === g).map((p) => p.label);
    expect(labels("Listings")).toEqual(["Skill listing", "Agent listing", "Deferred tool list"]);
    expect(labels("Instructions")).toContain("~/.claude/AGENTS.md");
    expect(labels("Instructions")).toContain("Instructions wrapper");
    expect(labels("Hook output")).toEqual(["SessionStart:startup hook 1"]);
    expect(labels("Tool definitions")).toEqual(["Read", "Edit", "Bash", "Grep"]);
    expect(labels("System prompt")).toEqual([
      "System prompt · block 0",
      "System prompt · block 1",
      "System prompt · block 2",
    ]);
    expect(listingText).toContain("- tdd:");
    expect(agentText).toContain("Explore");
    expect(deferredText).toContain("Monitor");
    for (const p of pieces) expect(GROUP_ORDER).toContain(p.group);
  });

  test("holds back prompt, task, environment, git status and inherited messages", async () => {
    const session = await extract("session.jsonl", false);
    expect(JSON.stringify(session.pieces.map((p) => p.payload))).not.toContain("SENTINEL-");
    expect(session.heldBack).toEqual(["Environment", "Git status and user context", "Your prompt"]);

    const sub = await extract("subagent.jsonl", true);
    expect(JSON.stringify(sub.pieces.map((p) => p.payload))).not.toContain("SENTINEL-");
    expect(sub.heldBack).toContain("Subagent task");
    expect(sub.heldBack).toContain("Inherited messages (2)");
    expect(sub.pieces.some((p) => p.label === "SubagentStart:startup hook 1")).toBe(true);
  });

  test("hashes the same block identically across sessions", async () => {
    const hashOf = async (name: string, subagent: boolean) =>
      (await extract(name, subagent)).pieces.find((p) => p.label === "~/.claude/AGENTS.md")?.hash;
    const a = await hashOf("session.jsonl", false);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashOf("subagent.jsonl", true)).toBe(a);
  });

  test("labels never carry block text", async () => {
    const { pieces } = await extract("session.jsonl", false);
    expect(pieces.map((p) => p.label).join("|")).not.toContain("Synthetic");
  });
});

describe("wrapped blocks", () => {
  test("classifies <system-reminder> wrapped blocks the same as bare ones", async () => {
    const { pieces, heldBack } = await extract("wrapped.jsonl", false);
    const labels = (g: string) => pieces.filter((p) => p.group === g).map((p) => p.label);
    expect(labels("Listings")).toEqual(["Skill listing", "Agent listing", "Deferred tool list"]);
    expect(labels("Hook output")).toEqual(["SessionStart:startup hook 1"]);
    expect(labels("Instructions")).toEqual([
      "Instructions wrapper",
      "~/.claude/AGENTS.md",
      "~/proj/CLAUDE.md",
    ]);
    expect(heldBack).toEqual(["Environment", "Git status and user context", "Your prompt"]);
  });

  test("stores the payload without the wrapper tags, so wrapping does not change the hash", async () => {
    const wrapped = (await extract("wrapped.jsonl", false)).pieces;
    const bare = (await extract("session.jsonl", false)).pieces;
    for (const p of wrapped.filter((x) => x.kind === "message")) {
      expect(String(p.payload)).not.toContain("<system-reminder>");
      expect(String(p.payload)).not.toContain("</system-reminder>");
    }
    const hook = (ps: typeof wrapped) => ps.find((p) => p.group === "Hook output");
    expect(hook(wrapped)?.label).toBe(hook(bare)?.label);
  });

  test("splits Contents blocks out of a user-context block", () => {
    const text = [
      "<system-reminder>",
      "As you answer the user's questions, you can use the following context:",
      "# gitStatus",
      "Contents of /Users/test/proj/CLAUDE.md (synthetic):",
      "# Synthetic rules",
      "</system-reminder>",
    ].join("\n");
    const req = {
      model: "m",
      betas: [],
      system: [],
      tools: [],
      prompts: ["a synthetic recorded prompt"],
      messages: [{ role: "user" as const, content: [{ type: "text", text }] }],
    };
    const { pieces, heldBack } = extractPieces(req, asLoaded);
    expect(pieces.map((p) => [p.group, p.label])).toEqual([["Instructions", "~/proj/CLAUDE.md"]]);
    expect(heldBack).toEqual(["Git status and user context"]);
  });
});

describe("messages before the first reply", () => {
  test("classifies a system-role message holding hooks and listings, with nothing inherited", async () => {
    const { pieces, heldBack, listingText, agentText, deferredText } = await extract(
      "two-message.jsonl",
      false,
    );
    const labels = (g: string) => pieces.filter((p) => p.group === g).map((p) => p.label);
    expect(labels("Listings")).toEqual(["Skill listing", "Agent listing", "Deferred tool list"]);
    expect(labels("Hook output")).toEqual(["SessionStart:startup hook 1"]);
    expect(labels("Instructions")).toEqual(["Instructions wrapper", "~/.claude/AGENTS.md"]);
    expect(heldBack).toEqual(["Environment", "Git status and user context", "Your prompt"]);
    expect(listingText).toContain("- tdd:");
    expect(agentText).toContain("Explore");
    expect(deferredText).toContain("Monitor");
  });

  test("counts only messages from the first assistant message onward as inherited", async () => {
    const { heldBack } = await extract("subagent.jsonl", true);
    expect(heldBack.filter((h) => h.startsWith("Inherited"))).toEqual(["Inherited messages (2)"]);
  });
});

describe("system prompt environment section", () => {
  test("keeps the environment and git sections out of the system piece", async () => {
    const { pieces, system, heldBack } = await extract("session.jsonl", false);
    const sys = pieces.filter((p) => p.kind === "system");
    expect(JSON.stringify(sys.map((p) => p.payload))).not.toContain("SENTINEL-SYS");
    expect(JSON.stringify(system)).not.toContain("SENTINEL-SYS");
    expect(String(sys[2]?.payload)).toContain("Closing guidance");
    expect(sys.map((p) => p.label)).toEqual([
      "System prompt · block 0",
      "System prompt · block 1",
      "System prompt · block 2",
    ]);
    expect(heldBack.filter((h) => h === "Environment")).toHaveLength(1);
    expect(heldBack).toContain("Git status and user context");
  });

  test("hashes the system piece identically when only the environment section differs", async () => {
    const req = rebuildFirstRequest(await linesOf("session.jsonl"));
    if (!req) throw new Error("no request");
    const other = structuredClone(req);
    const block = other.system[2];
    if (!block) throw new Error("no block");
    block.text = block.text
      .replace("SENTINEL-SYSENV-7731", "/Users/other/place")
      .replace("SENTINEL-SYSGIT-7731", "branch x");
    const a = extractPieces(req, asLoaded).pieces.find(
      (p) => p.label === "System prompt · block 2",
    );
    const b = extractPieces(other, asLoaded).pieces.find(
      (p) => p.label === "System prompt · block 2",
    );
    expect(a?.hash).toBe(b?.hash);
  });
});

describe("classifyPart", () => {
  test("falls back to generic hook and other-context labels", () => {
    expect(classifyPart("SessionStart:x hook output: nothing known", asLoaded, false)).toEqual({
      group: "Hook output",
      label: "SessionStart hook",
    });
    expect(classifyPart("SubagentStart:x hook output: nothing known", asLoaded, true)).toEqual({
      group: "Hook output",
      label: "SubagentStart hook",
    });
    expect(
      classifyPart("When you launch multiple agents, do so at once.", asLoaded, false),
    ).toEqual({ group: "Other context", label: "Parallel-agents note" });
    expect(classifyPart("something unrecognized", asLoaded, true)).toEqual({
      held: "Subagent task",
    });
  });
});

describe("hook labels", () => {
  const MARKER = "ZZ-DISTINCT-MARKER-4471";
  const hookPart = (event: string, body: string) => `${event} hook additional context: ${body}`;
  const labelsOf = (parts: string[]) => {
    const text = parts.join("\n");
    const req = {
      model: "m",
      betas: [],
      system: [],
      tools: [],
      prompts: ["a synthetic recorded prompt"],
      messages: [
        {
          role: "user" as const,
          content: [{ type: "text", text: `<system-reminder>\n${text}\n</system-reminder>` }],
        },
      ],
    };
    return extractPieces(req, asLoaded).pieces.map((p) => p.label);
  };

  test("numbers hooks by order of appearance within each event", () => {
    expect(
      labelsOf([
        hookPart("SessionStart:startup", "Beta"),
        hookPart("SessionStart:startup", "Gamma"),
        hookPart("SessionStart:compact", "Delta"),
      ]),
    ).toEqual([
      "SessionStart:startup hook 1",
      "SessionStart:startup hook 2",
      "SessionStart:compact hook 1",
    ]);
  });

  test("no stored label carries any of the hook's output text", () => {
    const labels = labelsOf([
      hookPart("SessionStart:startup", `${MARKER} first line\nsecond`),
      hookPart("SessionStart:startup", `\n# ${MARKER}-other`),
      hookPart("SubagentStart:x", MARKER),
    ]);
    expect(labels).toHaveLength(3);
    expect(labels.join("|")).not.toContain("ZZ");
    expect(new Set(labels).size).toBe(3);
  });

  test("an unrecognized matcher segment never reaches a label", () => {
    const labels = labelsOf([
      hookPart("SessionStart:ZZ-MARKER", "one"),
      hookPart("SessionStart:startup-ZZ-MARKER", "two"),
      hookPart("SessionStart:compact", "three"),
    ]);
    expect(labels).toEqual([
      "SessionStart hook 1",
      "SessionStart hook 2",
      "SessionStart:compact hook 1",
    ]);
    expect(labels.join("|")).not.toContain("ZZ");
  });

  test("a bare event header without hook words still labels", () => {
    const c = classifyPart(hookPart("SessionStart", "x"), asLoaded, false);
    expect(c).toEqual({ group: "Hook output", label: "SessionStart hook" });
  });
});

describe("userLinks", () => {
  test("skips an entry that cannot be inspected instead of throwing", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "startup-home-")));
    const rules = join(root, ".claude", "rules");
    mkdirSync(rules, { recursive: true });
    writeFileSync(join(rules, "a.md"), "x");
    chmodSync(rules, 0o444);
    try {
      expect(userLinks(root)).toEqual([]);
    } finally {
      chmodSync(rules, 0o755);
    }
  });
});

describe("asLoadedFor", () => {
  test("maps a symlink target back to its as-loaded path with ~ for home", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "startup-home-")));
    mkdirSync(join(root, ".claude", "rules"), { recursive: true });
    mkdirSync(join(root, "harness"));
    writeFileSync(join(root, "harness", "AGENTS.md"), "x");
    symlinkSync(join(root, "harness", "AGENTS.md"), join(root, ".claude", "AGENTS.md"));
    const fn = asLoadedFor(root);
    expect(fn(join(root, "harness", "AGENTS.md"))).toBe("~/.claude/AGENTS.md");
    expect(fn(`${root}/other/file.md`)).toBe("~/other/file.md");
    expect(fn("/elsewhere/file.md")).toBe("/elsewhere/file.md");
  });

  test("tolerates a home with no .claude directory", () => {
    expect(asLoadedFor(join(tmpdir(), "startup-no-such-home"))("/x/y")).toBe("/x/y");
  });
});

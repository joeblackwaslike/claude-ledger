import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backfill, ingestFile, reattributeProjects, sessionCwdOf } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { cachedPr, ghPrLookup, refreshPr } from "../src/pr";
import { projectOf } from "../src/project";

const line = (n: number, out: number, extra: object = {}) =>
  JSON.stringify({
    type: "assistant",
    timestamp: `2026-11-08T08:45:0${n}.000Z`,
    cwd: `${repo}/.worktrees/quota-ledger`,
    gitBranch: "feat",
    requestId: `req_${n}`,
    message: {
      id: `msg_${n}`,
      model: "claude-sonnet-5-5",
      usage: { input_tokens: 1, output_tokens: out, cache_read_input_tokens: 2 },
      content: [{ type: "tool_use", id: `tu_${n}`, name: "Edit", input: {} }],
      ...extra,
    },
  });

let dir: string;
let repo: string;
let ledger: Ledger;
let calls: number;
const lookupRoots: string[] = [];
const opts = {
  prLookup: async (_b: string, root: string) => {
    calls++;
    lookupRoots.push(root);
    return 42;
  },
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-ingest-"));
  ledger = new Ledger(join(dir, "l.db"));
  repo = join(dir, "agent-harness");
  mkdirSync(join(repo, ".git"), { recursive: true });
  calls = 0;
  lookupRoots.length = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const rows = (where = "1=1") =>
  ledger.db.query(`SELECT * FROM usage WHERE ${where} ORDER BY ts`).all() as Array<
    Record<string, unknown>
  >;

describe("ingestFile", () => {
  test("sums distinct replies, fills project/pr/turn/kind, and resumes with zero new rows", async () => {
    const f = join(dir, "sess-1.jsonl");
    writeFileSync(f, `${[line(1, 10), line(2, 20), line(2, 20), line(3, 30)].join("\n")}\n`);
    expect((await ingestFile(ledger, f, opts)).rows).toBe(3);
    const r = rows();
    expect(r.reduce((s, x) => s + (x.output as number), 0)).toBe(60);
    expect(r.map((x) => x.kind)).toEqual(["startup", "turn", "turn"]);
    expect(r.map((x) => x.turn_index)).toEqual([0, 1, 2]);
    expect(r[0]).toMatchObject({ project: "agent-harness", pr: 42, work_kind: "coding" });
    expect(calls).toBe(1);
    expect(lookupRoots).toEqual([repo]);
    expect((await ingestFile(ledger, f, opts)).rows).toBe(0);
    expect(rows().length).toBe(3);
  });

  test("partial last line is deferred until completed", async () => {
    const f = join(dir, "sess-2.jsonl");
    const last = line(2, 20);
    writeFileSync(f, `${line(1, 10)}\n${last.slice(0, 40)}`);
    expect((await ingestFile(ledger, f, opts)).rows).toBe(1);
    appendFileSync(f, `${last.slice(40)}\n`);
    expect((await ingestFile(ledger, f, opts)).rows).toBe(1);
    expect(rows().length).toBe(2);
  });

  test("truncated file restarts from zero", async () => {
    const f = join(dir, "sess-3.jsonl");
    writeFileSync(f, `${line(1, 10)}\n${line(2, 20)}\n`);
    await ingestFile(ledger, f, opts);
    writeFileSync(f, `${line(4, 40)}\n`);
    expect((await ingestFile(ledger, f, opts)).rows).toBe(1);
    expect(rows().length).toBe(3);
    expect(new Set(rows().map((x) => x.dedupe_key)).size).toBe(3);
    expect(ledger.getOffset(f)?.offset).toBe(statSync(f).size);
  });

  test("unknown lines and unknown tools are counted", async () => {
    const f = join(dir, "sess-4.jsonl");
    const bad = line(1, 10, {
      content: [{ type: "tool_use", name: 5 }],
    });
    writeFileSync(f, `${bad}\n{"type":"weird"}\n`);
    const res = await ingestFile(ledger, f, opts);
    expect(res.unknown).toBe(2);
    const shapes = ledger.db.query("SELECT shape FROM unknown_shapes").all() as Array<{
      shape: string;
    }>;
    expect(shapes.map((x) => x.shape).sort()).toEqual(["tool_use", "type:weird"]);
  });

  test("subagent file gets meta, parent session, and its own startup", async () => {
    const sub = join(dir, "proj", "sid-1", "subagents");
    mkdirSync(sub, { recursive: true });
    const f = join(sub, "agent-a1.jsonl");
    writeFileSync(f, `${line(1, 10)}\n${line(2, 20)}\n`);
    writeFileSync(
      join(sub, "agent-a1.meta.json"),
      JSON.stringify({ agentType: "skill-reviewer", spawnDepth: 1 }),
    );
    await ingestFile(ledger, f, opts);
    const r = rows();
    expect(r.map((x) => x.kind)).toEqual(["startup", "turn"]);
    expect(r[0]).toMatchObject({
      agent_type: "skill-reviewer",
      spawn_depth: 1,
      parent_session_id: "sid-1",
      agent_id: "a1",
      session_id: "sid-1",
    });
  });

  test("missing meta leaves agentType null", async () => {
    const sub = join(dir, "proj", "sid-2", "subagents");
    mkdirSync(sub, { recursive: true });
    const f = join(sub, "agent-a2.jsonl");
    writeFileSync(f, `${line(1, 10)}\n`);
    await ingestFile(ledger, f, opts);
    expect(rows()[0]).toMatchObject({ agent_type: null, parent_session_id: "sid-2" });
  });
});

describe("ingestFile resume details", () => {
  test("multi-chunk file with lines split across chunk boundaries", async () => {
    const f = join(dir, "big.jsonl");
    const all = [1, 2, 3, 4, 5].map((n) => line(n, n * 10));
    writeFileSync(f, `${all.join("\n")}\n`);
    const res = await ingestFile(ledger, f, { ...opts, chunkBytes: 100 });
    expect(res.rows).toBe(5);
    expect(rows().reduce((a, x) => a + (x.output as number), 0)).toBe(150);
    expect(rows().map((x) => x.turn_index)).toEqual([0, 1, 2, 3, 4]);
    expect(ledger.getOffset(f)?.offset).toBe(statSync(f).size);
  });

  test("first prompt containing review yields kind review, also on resume", async () => {
    const f = join(dir, "rev.jsonl");
    const user = JSON.stringify({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "please review this diff" }] },
    });
    writeFileSync(f, `${user}\n${line(1, 10)}\n`);
    await ingestFile(ledger, f, opts);
    appendFileSync(f, `${line(2, 20)}\n`);
    await ingestFile(ledger, f, opts);
    expect(rows().map((x) => x.work_kind)).toEqual(["review", "review"]);
  });

  test("a throw inside the transaction leaves no rows and no offset", async () => {
    const f = join(dir, "boom.jsonl");
    writeFileSync(f, `${line(1, 10)}\n`);
    ledger.insertToolUse = () => {
      throw new Error("boom");
    };
    await expect(ingestFile(ledger, f, opts)).rejects.toThrow("boom");
    expect(rows().length).toBe(0);
    expect(ledger.getOffset(f)).toBeNull();
  });

  test("higher-output replacement keeps turn_index and startup kind", async () => {
    const f = join(dir, "repl.jsonl");
    writeFileSync(f, `${line(1, 10)}\n${line(2, 20)}\n`);
    await ingestFile(ledger, f, opts);
    appendFileSync(f, `${line(1, 50)}\n`);
    expect((await ingestFile(ledger, f, opts)).rows).toBe(1);
    const r = rows("dedupe_key = 'msg_1|req_1'");
    expect(r[0]).toMatchObject({ output: 50, turn_index: 0, kind: "startup" });
    expect(rows().length).toBe(2);
  });

  test("replayed duplicates do not count unknown tools", async () => {
    const f = join(dir, "dup.jsonl");
    const bad = line(1, 10, { content: [{ type: "tool_use", name: 5 }] });
    writeFileSync(f, `${bad}\n`);
    await ingestFile(ledger, f, opts);
    appendFileSync(f, `${bad}\n`);
    await ingestFile(ledger, f, opts);
    const c = ledger.db
      .query("SELECT count FROM unknown_shapes WHERE shape = 'tool_use'")
      .get() as {
      count: number;
    };
    expect(c.count).toBe(1);
  });

  test("failed lookups are negative-cached", async () => {
    const f = join(dir, "fail.jsonl");
    writeFileSync(f, `${line(1, 10)}\n`);
    await ingestFile(ledger, f, {
      prLookup: async () => {
        throw new Error("gh down");
      },
    });
    expect(rows()[0]?.pr).toBeNull();
    expect(ledger.db.query("SELECT count(*) AS n FROM pr_cache").get()).toEqual({ n: 1 });
  });
});

describe("multi-line replies", () => {
  const block = (content: object, out = 5) =>
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-11-08T08:45:01.000Z",
      cwd: repo,
      gitBranch: "feat",
      requestId: "req_m",
      message: {
        id: "msg_m",
        model: "claude-sonnet-5-5",
        usage: { input_tokens: 1, output_tokens: out, cache_read_input_tokens: 2 },
        content: [content],
      },
    });

  test("every block line of one reply stores its tool_uses and work_kind uses all of them", async () => {
    const f = join(dir, "multi.jsonl");
    const lines = [
      block({ type: "thinking", thinking: "hm" }),
      block({ type: "text", text: "ok" }),
      block({ type: "tool_use", id: "tu_a", name: "Read", input: {} }),
      block({ type: "tool_use", id: "tu_b", name: "Edit", input: {} }),
    ];
    writeFileSync(f, `${lines.join("\n")}\n`);
    await ingestFile(ledger, f, opts);
    expect(ledger.db.query("SELECT count(*) AS n FROM tool_uses").get()).toEqual({ n: 2 });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ work_kind: "coding", turn_index: 0, kind: "startup" });
    await ingestFile(ledger, f, opts);
    appendFileSync(f, `${lines.join("\n")}\n`);
    await ingestFile(ledger, f, opts);
    expect(ledger.db.query("SELECT count(*) AS n FROM tool_uses").get()).toEqual({ n: 2 });
    expect(rows()).toHaveLength(1);
  });
});

describe("work_kind on replacement", () => {
  test("a larger later line without tools keeps work_kind derived from earlier tool_uses", async () => {
    const f = join(dir, "wk.jsonl");
    const mk = (content: object[], out: number) =>
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-11-08T08:45:01.000Z",
        cwd: repo,
        gitBranch: "feat",
        requestId: "req_w",
        message: {
          id: "msg_w",
          model: "claude-sonnet-5-5",
          usage: { input_tokens: 1, output_tokens: out },
          content,
        },
      });
    writeFileSync(
      f,
      `${mk([{ type: "tool_use", id: "tu_w", name: "Edit", input: {} }], 5)}\n${mk([{ type: "text", text: "done" }], 9)}\n`,
    );
    await ingestFile(ledger, f, opts);
    expect(rows()[0]).toMatchObject({ output: 9, work_kind: "coding" });
  });
});

describe("turn counter", () => {
  test("only transcript rows of the session are counted", async () => {
    ledger.upsertUsage({
      source: "spawn:x",
      dedupeKey: "k",
      ts: "2026-11-08T00:00:00.000Z",
      input: 1,
      output: 1,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      cacheRead: 0,
      model: null,
      exact: 0,
      costUsd: null,
      kind: null,
      sessionId: "sess-9",
      agentId: null,
      parentSessionId: null,
      agentType: null,
      spawnDepth: null,
      project: null,
      branch: null,
      pr: null,
      workKind: null,
      turnIndex: null,
    });
    const f = join(dir, "sess-9.jsonl");
    writeFileSync(f, `${line(1, 10)}\n`);
    await ingestFile(ledger, f, opts);
    expect(rows("source = 'transcript'")[0]).toMatchObject({ turn_index: 0, kind: "startup" });
  });
});

describe("pr lookup skips and negative cache", () => {
  const T0 = Date.parse("2026-11-08T00:00:00Z");
  const counting = () => {
    let n = 0;
    return { count: () => n, lookup: async () => ++n };
  };

  test("empty branch and HEAD are skipped", async () => {
    const c = counting();
    await refreshPr(ledger, c.lookup, "", "r", repo, T0);
    await refreshPr(ledger, c.lookup, "HEAD", "r", repo, T0);
    expect(c.count()).toBe(0);
  });

  test("a repo root without .git is skipped, a .git file counts", async () => {
    const c = counting();
    const bare = join(dir, "bare");
    mkdirSync(bare);
    await refreshPr(ledger, c.lookup, "b", "r", bare, T0);
    expect(c.count()).toBe(0);
    const wt = join(dir, "wt");
    mkdirSync(wt);
    writeFileSync(join(wt, ".git"), "gitdir: x");
    await refreshPr(ledger, c.lookup, "b", "r", wt, T0);
    expect(c.count()).toBe(1);
  });

  test("failure is cached for an hour, success for a day", async () => {
    let n = 0;
    const lookup = async () => {
      n++;
      throw new Error("gh down");
    };
    await refreshPr(ledger, lookup, "b", "r", repo, T0);
    await refreshPr(ledger, lookup, "b", "r", repo, T0 + 30 * 60_000);
    expect(n).toBe(1);
    expect(cachedPr(ledger, "b", "r", T0 + 30 * 60_000)).toEqual({ hit: true, pr: null });
    await refreshPr(ledger, lookup, "b", "r", repo, T0 + 61 * 60_000);
    expect(n).toBe(2);
  });
});

describe("pr", () => {
  const spawnOk = (stdout: string, exitCode = 0) => {
    const seen: Array<{ cmd: string[]; cwd: string }> = [];
    return {
      seen,
      spawn: async (cmd: string[], cwd: string) => {
        seen.push({ cmd, cwd });
        return { exitCode, stdout };
      },
    };
  };

  test("gh args, cwd, and JSON parse", async () => {
    const s = spawnOk('[{"number":7}]');
    expect(await ghPrLookup(s.spawn)("feat", "/x/repo")).toBe(7);
    expect(s.seen[0]).toEqual({
      cmd: [
        "gh",
        "pr",
        "list",
        "--head",
        "feat",
        "--state",
        "all",
        "--json",
        "number",
        "--limit",
        "1",
      ],
      cwd: "/x/repo",
    });
  });

  test("empty result is null, non-zero exit throws", async () => {
    expect(await ghPrLookup(spawnOk("[]").spawn)("b", "/r")).toBeNull();
    await expect(ghPrLookup(spawnOk("", 1).spawn)("b", "/r")).rejects.toThrow();
  });

  test("cache TTL expires via injected now", async () => {
    let n = 0;
    const lookup = async () => ++n;
    const t0 = Date.parse("2026-11-08T00:00:00Z");
    await refreshPr(ledger, lookup, "b", "r", repo, t0);
    await refreshPr(ledger, lookup, "b", "r", repo, t0 + 23 * 3600_000);
    expect(n).toBe(1);
    expect(cachedPr(ledger, "b", "r", t0 + 23 * 3600_000)).toEqual({ hit: true, pr: 1 });
    await refreshPr(ledger, lookup, "b", "r", repo, t0 + 25 * 3600_000);
    expect(n).toBe(2);
  });
});

describe("backfill", () => {
  test("ingests every jsonl under root", async () => {
    mkdirSync(join(dir, "root", "p"), { recursive: true });
    writeFileSync(join(dir, "root", "p", "a.jsonl"), `${line(1, 10)}\n`);
    writeFileSync(join(dir, "root", "p", "b.jsonl"), `${line(2, 20)}\n`);
    await backfill(ledger, join(dir, "root"), opts);
    expect(rows().length).toBe(2);
  });
});

describe("projectOf", () => {
  test("maps worktree paths to parent repo", async () => {
    expect(projectOf("/x/agent-harness/.worktrees/quota-ledger")).toBe("agent-harness");
    expect(projectOf("/x/other")).toBe("other");
  });

  test("maps claude-mem observer session cwds to claude-mem", async () => {
    expect(projectOf("/Users/joe/.claude-mem/observer-sessions")).toBe("claude-mem");
    expect(projectOf("/Users/joe/.claude-mem/observer-sessions-2/abc")).toBe("claude-mem");
  });
});

describe("session project attribution", () => {
  const elsewhere = (n: number) =>
    JSON.stringify({
      ...JSON.parse(line(n, 10)),
      cwd: "/tmp/plugins/superpowers/7.0.1/skills",
      gitBranch: undefined,
    });
  const writeMain = (sid: string, cwd: string) =>
    writeFileSync(
      join(dir, `${sid}.jsonl`),
      `${JSON.stringify({ type: "user", cwd, message: { content: "go" } })}\n`,
    );
  const writeSub = (sid: string, first = 1) => {
    mkdirSync(join(dir, sid, "subagents"), { recursive: true });
    const f = join(dir, sid, "subagents", "agent-abc.jsonl");
    writeFileSync(f, `${elsewhere(first)}\n${elsewhere(first + 1)}\n`);
    return f;
  };

  test("files a subagent's rows under the session's project when it works from another directory", async () => {
    writeMain("sess-9", `${repo}/.worktrees/quota-ledger`);
    await ingestFile(ledger, writeSub("sess-9"), opts);
    expect(rows().map((r) => r.project)).toEqual(["agent-harness", "agent-harness"]);
  });

  test("falls back to the row's directory when the session has no main transcript", async () => {
    await ingestFile(ledger, writeSub("sess-10"), opts);
    expect(rows().map((r) => r.project)).toEqual(["skills", "skills"]);
  });

  test("reattributeProjects re-files rows already stored under the wrong project", async () => {
    await ingestFile(ledger, writeSub("sess-11"), opts);
    writeMain("sess-11", repo);
    expect(await reattributeProjects(ledger, dir)).toBe(2);
    expect(rows().map((r) => r.project)).toEqual(["agent-harness", "agent-harness"]);
    expect(await reattributeProjects(ledger, dir)).toBe(0);
  });

  test("uses the first cwd in the main transcript, skipping lines without one", async () => {
    writeFileSync(
      join(dir, "sess-12.jsonl"),
      `${[{ type: "summary" }, { type: "user", cwd: repo }, { type: "user", cwd: "/x/other" }].map((o) => JSON.stringify(o)).join("\n")}\n`,
    );
    await ingestFile(ledger, writeSub("sess-12"), opts);
    expect(rows().map((r) => r.project)).toEqual(["agent-harness", "agent-harness"]);
  });

  test("finds the cwd on a first line longer than the head window", async () => {
    writeFileSync(
      join(dir, "sess-13.jsonl"),
      `${JSON.stringify({ type: "user", cwd: repo, message: { content: "x".repeat(100_000) } })}\n`,
    );
    await ingestFile(ledger, writeSub("sess-13"), opts);
    expect(rows().map((r) => r.project)).toEqual(["agent-harness", "agent-harness"]);
  });

  test("files a main session's own rows under its launch project after it changes directory", async () => {
    const f = join(dir, "sess-14.jsonl");
    writeFileSync(f, `${JSON.stringify({ type: "user", cwd: repo })}\n${elsewhere(1)}\n`);
    await ingestFile(ledger, f, opts);
    expect(rows().map((r) => r.project)).toEqual(["agent-harness"]);
  });

  test("looks up the PR in the row's own repo, where its branch lives", async () => {
    const other = join(dir, "other-repo");
    mkdirSync(join(other, ".git"), { recursive: true });
    writeMain("sess-15", repo);
    mkdirSync(join(dir, "sess-15", "subagents"), { recursive: true });
    const f = join(dir, "sess-15", "subagents", "agent-abc.jsonl");
    writeFileSync(f, `${JSON.stringify({ ...JSON.parse(line(1, 10)), cwd: other })}\n`);
    await ingestFile(ledger, f, opts);
    expect(lookupRoots).toEqual([other]);
    expect(rows()[0]).toMatchObject({ project: "agent-harness", pr: 42 });
  });

  test("reattributeProjects leaves correct rows, other sessions, non-transcript rows and sessions without a cwd alone", async () => {
    await ingestFile(ledger, writeSub("sess-16"), opts);
    writeMain("sess-16", repo);
    mkdirSync(join(dir, "elsewhere"), { recursive: true });
    await ingestFile(ledger, writeSub("sess-17", 5), opts);
    writeFileSync(join(dir, "sess-17.jsonl"), `${JSON.stringify({ type: "summary" })}\n`);
    ledger.db
      .query(
        "UPDATE usage SET project = 'agent-harness' WHERE session_id = 'sess-16' AND turn_index = 0",
      )
      .run();
    ledger.db
      .query(
        "INSERT INTO usage (source, dedupe_key, ts, session_id, project, exact) VALUES ('claude-mem', 'k1', '2026-11-08T00:00:00Z', 'sess-16', 'claude-mem', 1)",
      )
      .run();
    expect(await reattributeProjects(ledger, dir)).toBe(1);
    const by = (sid: string) =>
      rows(`session_id = '${sid}' AND source = 'transcript'`).map((r) => r.project);
    expect(by("sess-16")).toEqual(["agent-harness", "agent-harness"]);
    expect(by("sess-17")).toEqual(["skills", "skills"]);
    expect(rows("source = 'claude-mem'")[0]).toMatchObject({ project: "claude-mem" });
  });
});

describe("sessionCwdOf on corrupt input", () => {
  test("skips a cut-off line whose cwd has a bad escape instead of throwing", async () => {
    const f = join(dir, "bad.jsonl");
    writeFileSync(
      f,
      `{"type":"user","cwd":"/a\\x","message":{"content":"${"y".repeat(100_000)}"}}\n`,
    );
    expect(await sessionCwdOf(f)).toBeNull();
  });

  test("decodes escapes in a cwd read from a cut-off line", async () => {
    const f = join(dir, "esc.jsonl");
    writeFileSync(
      f,
      `${JSON.stringify({ type: "user", cwd: "C:\\work\\repo", message: { content: "z".repeat(100_000) } })}\n`,
    );
    expect(await sessionCwdOf(f)).toBe("C:\\work\\repo");
  });
});

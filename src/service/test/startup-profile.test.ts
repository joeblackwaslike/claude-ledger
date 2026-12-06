import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";
import {
  buildProfile,
  loadProfile,
  PROFILE_VERSION,
  profileOne,
  profilePass,
} from "../src/startup/profile";

const fixtures = `${import.meta.dir}/fixtures/startup`;

let dir: string;
let home: string;
let ledger: Ledger;
const logs: string[] = [];
const log = (m: string) => void logs.push(m);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-profile-"));
  home = join(dir, "home");
  cpSync(`${fixtures}/home`, home, { recursive: true });
  ledger = new Ledger(join(dir, "ledger.db"));
  logs.length = 0;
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

async function ingestFixture(fixture: string, rel: string): Promise<string> {
  const file = join(dir, "projects", rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${ingestable(await Bun.file(`${fixtures}/${fixture}`).text(), rel)}\n`);
  await ingestFile(ledger, file, {});
  return file;
}

const row = (sessionId: string, agentId = "") =>
  ledger.db
    .query("SELECT * FROM startup_profiles WHERE session_id = ? AND agent_id = ?")
    .get(sessionId, agentId) as Record<string, unknown> | null;

describe("profilePass", () => {
  test("builds a profile from the request record", async () => {
    await ingestFixture("session.jsonl", "p/sess-a.jsonl");
    expect(await profilePass(ledger, { home, log })).toBe(1);
    const r = row("sess-a");
    expect(r?.status).toBe("ok");
    expect(r?.recorded).toBe(1005);
    expect(r?.version).toBe(PROFILE_VERSION);
    expect(r?.profile).not.toContain("SENTINEL-");
    expect(r?.profile).not.toContain('"payload"');
    const loaded = loadProfile(ledger, "sess-a", null);
    expect(loaded?.pieces.length).toBeGreaterThan(0);
    expect(loaded?.listing?.skillCount).toBeGreaterThan(0);
    expect(loaded?.configHash).toHaveLength(64);
  });

  test("builds subagent profiles keyed by agent id", async () => {
    await ingestFixture("subagent.jsonl", "p/sess-b/subagents/agent-x1.jsonl");
    await profilePass(ledger, { home, log });
    expect(row("sess-b", "x1")?.status).toBe("ok");
    expect(loadProfile(ledger, "sess-b", "x1")?.status).toBe("ok");
    expect(loadProfile(ledger, "sess-b", null)).toBeNull();
  });

  test("marks a transcript without request lines", async () => {
    await ingestFixture("no-request.jsonl", "p/sess-c.jsonl");
    await profilePass(ledger, { home, log });
    expect(row("sess-c")?.status).toBe("no-request");
    expect(loadProfile(ledger, "sess-c", null)?.pieces).toEqual([]);
  });

  test("re-profiles a no-request session when its transcript grows", async () => {
    const file = await ingestFixture("no-request.jsonl", "p/sess-g.jsonl");
    await profilePass(ledger, { home, log });
    expect(row("sess-g")?.status).toBe("no-request");
    expect(await profilePass(ledger, { home, log })).toBe(0);

    writeFileSync(file, `${ingestable(await Bun.file(`${fixtures}/session.jsonl`).text(), "g")}\n`);
    await ingestFile(ledger, file, {});
    expect(await profilePass(ledger, { home, log })).toBe(1);
    expect(row("sess-g")?.status).toBe("ok");
  });

  const growBy = async (file: string) => {
    appendFileSync(
      file,
      `${(await Bun.file(`${fixtures}/no-request.jsonl`).text()).split("\n")[0]}\n`,
    );
    await ingestFile(ledger, file, {});
  };

  test("stops re-profiling a no-request session after the attempt cap", async () => {
    const file = await ingestFixture("no-request.jsonl", "p/sess-cap.jsonl");
    await profilePass(ledger, { home, log });
    const rebuilt: number[] = [];
    for (let i = 0; i < 5; i++) {
      await growBy(file);
      rebuilt.push(await profilePass(ledger, { home, log }));
    }
    expect(rebuilt).toEqual([1, 1, 1, 0, 0]);
    expect(row("sess-cap")?.status).toBe("no-request");
  });

  test("re-profiles a no-request subagent when its transcript grows", async () => {
    const file = await ingestFixture("no-request.jsonl", "p/sess-sub/subagents/agent-a1.jsonl");
    await profilePass(ledger, { home, log });
    expect(row("sess-sub", "a1")?.status).toBe("no-request");
    await growBy(file);
    expect(await profilePass(ledger, { home, log })).toBe(1);
  });

  test("growth leaves too-large and error rows alone", async () => {
    const big = await ingestFixture("no-request.jsonl", "p/sess-big2.jsonl");
    const bad = await ingestFixture("no-request.jsonl", "p/sess-bad2.jsonl");
    await profilePass(ledger, { home, log });
    ledger.db
      .query("UPDATE startup_profiles SET status = 'too-large' WHERE session_id = 'sess-big2'")
      .run();
    ledger.db
      .query("UPDATE startup_profiles SET status = 'error' WHERE session_id = 'sess-bad2'")
      .run();
    await growBy(big);
    await growBy(bad);
    expect(row("sess-big2")?.retry_at).toBeNull();
    expect(row("sess-bad2")?.retry_at).toBeNull();
    expect(row("sess-big2")?.attempts).toBe(0);
    expect(row("sess-bad2")?.attempts).toBe(0);
  });

  test("a no-request session whose transcript did not grow is not rebuilt", async () => {
    const file = await ingestFixture("no-request.jsonl", "p/sess-h.jsonl");
    await profilePass(ledger, { home, log });
    await ingestFile(ledger, file, {});
    expect(await profilePass(ledger, { home, log })).toBe(0);
  });

  test("marks a transcript whose first request outgrows the read limit as too large", async () => {
    const file = join(dir, "projects", "p", "sess-big.jsonl");
    mkdirSync(join(file, ".."), { recursive: true });
    const filler = JSON.stringify({ type: "user", pad: "x".repeat(100_000) });
    writeFileSync(file, `${Array.from({ length: 45 }, () => filler).join("\n")}\n`);
    const built = await buildProfile(file, home);
    expect(built.status).toBe("too-large");
    expect(built.profile).toBeNull();
  });

  test("marks a deleted transcript that was never profiled", async () => {
    const file = await ingestFixture("session.jsonl", "p/sess-d.jsonl");
    rmSync(file);
    await profilePass(ledger, { home, log });
    expect(row("sess-d")?.status).toBe("transcript-missing");
  });

  test("keeps profiles whose transcript was deleted", async () => {
    const file = await ingestFixture("session.jsonl", "p/sess-e.jsonl");
    await profilePass(ledger, { home, log });
    ledger.db.query("UPDATE startup_profiles SET version = 0").run();
    const before = row("sess-e");
    rmSync(file);
    expect(await profilePass(ledger, { home, log })).toBe(0);
    expect(row("sess-e")).toEqual({ ...before, version: 0, checked_version: PROFILE_VERSION });
  });

  test("rebuilds an older version when the transcript exists", async () => {
    await ingestFixture("session.jsonl", "p/sess-f.jsonl");
    await profilePass(ledger, { home, log });
    ledger.db.query("UPDATE startup_profiles SET version = 0, status = 'error'").run();
    expect(await profilePass(ledger, { home, log })).toBe(1);
    expect(row("sess-f")).toMatchObject({ version: PROFILE_VERSION, status: "ok" });
  });

  test("skips sessions already profiled and sessions with no startup row", async () => {
    await ingestFixture("session.jsonl", "p/sess-g.jsonl");
    ledger.db.query("UPDATE usage SET kind = 'turn'").run();
    expect(await profilePass(ledger, { home, log })).toBe(0);
    ledger.db.query("UPDATE usage SET kind = 'startup'").run();
    const fresh = new Ledger(join(dir, "ledger.db"));
    expect(await profilePass(fresh, { home, log })).toBe(1);
    expect(await profilePass(fresh, { home, log })).toBe(0);
    fresh.db.close();
  });

  test("skips the candidate query until a new startup row arrives", async () => {
    await ingestFixture("session.jsonl", "p/sess-i.jsonl");
    expect(await profilePass(ledger, { home, log })).toBe(1);
    expect(await profilePass(ledger, { home, log })).toBe(0);
    ledger.db.query("UPDATE startup_profiles SET version = 0, checked_version = NULL").run();
    expect(await profilePass(ledger, { home, log })).toBe(0);
    await ingestFixture("session.jsonl", "p/sess-j.jsonl");
    expect(await profilePass(ledger, { home, log })).toBe(2);
  });

  test("honors the limit and yields without dropping rows", async () => {
    for (const n of [1, 2, 3]) await ingestFixture("session.jsonl", `p/s${n}.jsonl`);
    expect(await profilePass(ledger, { home, log, limit: 2 })).toBe(2);
    expect(await profilePass(ledger, { home, log, limit: 2 })).toBe(1);
  });

  test("stops once the time budget is spent and resumes on the next call", async () => {
    for (const n of [1, 2, 3, 4, 5]) await ingestFixture("session.jsonl", `p/t${n}.jsonl`);
    let t = 0;
    const now = () => {
      t += 100;
      return t;
    };
    const opts = { home, log, budgetMs: 250, now };
    expect(await profilePass(ledger, opts)).toBe(3);
    expect(await profilePass(ledger, opts)).toBe(2);
    expect(await profilePass(ledger, opts)).toBe(0);
  });

  test("checking deleted older-version rows spends the time budget", async () => {
    const files: string[] = [];
    for (const n of [1, 2, 3, 4, 5])
      files.push(await ingestFixture("session.jsonl", `p/b${n}.jsonl`));
    await profilePass(ledger, { home, log });
    ledger.db.query("UPDATE startup_profiles SET version = 0").run();
    for (const f of files) rmSync(f);
    ledger.db.query("UPDATE usage SET ts = '2026-12-02T00'").run();
    await ingestFixture("session.jsonl", "p/bfresh.jsonl");
    ledger.db.query("UPDATE usage SET ts = '2026-12-01T00' WHERE session_id = 'bfresh'").run();
    let t = 0;
    const opts = {
      home,
      log,
      budgetMs: 250,
      now: () => {
        t += 100;
        return t;
      },
    };
    const checked = () =>
      (
        ledger.db
          .query("SELECT count(*) AS n FROM startup_profiles WHERE checked_version = ?")
          .get(PROFILE_VERSION) as { n: number }
      ).n;
    expect(await profilePass(ledger, opts)).toBe(0);
    expect(checked()).toBe(3);
    expect(row("bfresh")).toBeNull();
    expect(await profilePass(ledger, opts)).toBe(1);
    expect(checked()).toBe(5);
    expect(row("bfresh")?.status).toBe("ok");
  });

  test("deleted older-version rows do not starve newer work", async () => {
    const old = [1, 2, 3];
    const files: string[] = [];
    for (const n of old) files.push(await ingestFixture("session.jsonl", `p/o${n}.jsonl`));
    await profilePass(ledger, { home, log });
    ledger.db.query("UPDATE startup_profiles SET version = 0").run();
    for (const f of files) rmSync(f);
    for (const n of old)
      ledger.db
        .query("UPDATE usage SET ts = ? WHERE session_id = ?")
        .run(`2026-12-02T0${n}`, `o${n}`);
    await ingestFixture("session.jsonl", "p/fresh.jsonl");
    ledger.db.query("UPDATE usage SET ts = '2026-12-01T00' WHERE session_id = 'fresh'").run();
    const opts = { home, log, limit: 2 };
    expect(await profilePass(ledger, opts)).toBe(0);
    expect(await profilePass(ledger, opts)).toBe(1);
    expect(row("fresh")?.status).toBe("ok");
    expect(row("o1")).toMatchObject({ version: 0, status: "ok" });
  });

  test("finds transcripts ingested after an earlier pass and tolerates many ingest rows", async () => {
    const insert = ledger.db.query(
      "INSERT INTO ingest_state (file, byte_offset, mtime) VALUES (?, 0, 0)",
    );
    ledger.db.transaction(() => {
      for (let i = 0; i < 3000; i++) insert.run(`/nowhere/filler/${i}.jsonl`);
    })();
    await ingestFixture("session.jsonl", "p/early.jsonl");
    expect(await profilePass(ledger, { home, log, now: () => 0 })).toBe(1);
    for (const n of [1, 2, 3]) await ingestFixture("session.jsonl", `p/late${n}.jsonl`);
    expect(await profilePass(ledger, { home, log, now: () => 0 })).toBe(3);
    expect(row("late3")?.status).toBe("ok");
  });

  test("records an error status and logs only the error name", async () => {
    const file = await ingestFixture("session.jsonl", "p/sess-h.jsonl");
    rmSync(file);
    mkdirSync(file);
    await profilePass(ledger, { home, log });
    expect(row("sess-h")?.status).toBe("error");
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain(dir);
  });
});

describe("profilePass error handling", () => {
  async function breakTranscript(rel: string): Promise<{ file: string; content: string }> {
    const file = await ingestFixture("session.jsonl", rel);
    const content = await Bun.file(file).text();
    return { file, content };
  }

  test("an error rebuild keeps the existing older-version profile", async () => {
    const { file } = await breakTranscript("p/sess-k.jsonl");
    await profilePass(ledger, { home, log });
    ledger.db.query("UPDATE startup_profiles SET version = 0").run();
    const before = row("sess-k");
    rmSync(file);
    mkdirSync(file);
    await profilePass(ledger, { home, log });
    expect(row("sess-k")).toMatchObject({
      status: "ok",
      version: 0,
      profile: before?.profile,
    });
    expect(loadProfile(ledger, "sess-k", null)?.pieces.length).toBeGreaterThan(0);
  });

  test("an error row is retried after its backoff and stops after the attempt cap", async () => {
    const { file, content } = await breakTranscript("p/sess-l.jsonl");
    rmSync(file);
    mkdirSync(file);
    let t = 1_000_000;
    const opts = { home, log, now: () => t };
    expect(await profilePass(ledger, opts)).toBe(1);
    expect(row("sess-l")?.status).toBe("error");
    expect(await profilePass(ledger, opts)).toBe(0);
    t += 3_600_000;
    expect(await profilePass(ledger, opts)).toBe(1);
    expect(row("sess-l")?.attempts).toBe(2);
    t += 3_600_000;
    expect(await profilePass(ledger, opts)).toBe(1);
    t += 3_600_000;
    expect(await profilePass(ledger, opts)).toBe(0);
    expect(row("sess-l")?.status).toBe("error");
    rmSync(file, { recursive: true });
    writeFileSync(file, content);
    t += 3_600_000;
    expect(await profilePass(ledger, opts)).toBe(0);
    expect(row("sess-l")?.status).toBe("error");
  });

  test("a retried error that now succeeds becomes a final ok profile", async () => {
    const { file, content } = await breakTranscript("p/sess-m.jsonl");
    rmSync(file);
    mkdirSync(file);
    let t = 1_000_000;
    const opts = { home, log, now: () => t };
    await profilePass(ledger, opts);
    rmSync(file, { recursive: true });
    writeFileSync(file, content);
    t += 3_600_000;
    expect(await profilePass(ledger, opts)).toBe(1);
    expect(row("sess-m")).toMatchObject({ status: "ok", attempts: 0 });
  });

  test("an exhausted older-version profile is given up on until the next version", async () => {
    const { file } = await breakTranscript("p/sess-n.jsonl");
    await profilePass(ledger, { home, log });
    ledger.db.query("UPDATE startup_profiles SET version = 0").run();
    rmSync(file);
    mkdirSync(file);
    let t = 1_000_000;
    const opts = { home, log, now: () => t };
    let runs = 0;
    for (let i = 0; i < 6; i++) {
      runs += await profilePass(ledger, opts);
      t += 3_600_000;
    }
    expect(runs).toBe(3);
    expect(row("sess-n")).toMatchObject({ status: "ok", version: 0 });
  });
});

describe("malformed request data", () => {
  test("rebuilding an existing profile from malformed request JSON keeps it and schedules a retry", async () => {
    const file = await ingestFixture("session.jsonl", "p/sess-bad.jsonl");
    await profilePass(ledger, { home, log });
    ledger.db.query("UPDATE startup_profiles SET version = 0").run();
    const before = row("sess-bad");
    const broken = (await Bun.file(file).text())
      .split("\n")
      .map((l) =>
        l.includes('"type":"api-request"') ? JSON.stringify({ ...JSON.parse(l), params: "{" }) : l,
      )
      .join("\n");
    writeFileSync(file, broken);
    const t = 1_000_000;
    expect(await profilePass(ledger, { home, log, now: () => t })).toBe(1);
    expect(row("sess-bad")).toMatchObject({
      status: "ok",
      version: 0,
      profile: before?.profile,
      attempts: 1,
    });
    expect(row("sess-bad")?.retry_at).toBeGreaterThan(t);
    expect(logs).toEqual(["claude-ledger: profile failed (SyntaxError)"]);
  });

  test("a never-profiled session with malformed request JSON is an error, not no-request", async () => {
    const file = await ingestFixture("session.jsonl", "p/sess-bad2.jsonl");
    const broken = (await Bun.file(file).text())
      .split("\n")
      .map((l) =>
        l.includes('"type":"api-request-shape"')
          ? JSON.stringify({ ...JSON.parse(l), shape: "{" })
          : l,
      )
      .join("\n");
    writeFileSync(file, broken);
    await profilePass(ledger, { home, log });
    expect(row("sess-bad2")?.status).toBe("error");
  });
});

describe("profileOne", () => {
  test("keeps an existing profile when its transcript is gone", async () => {
    const file = await ingestFixture("session.jsonl", "p/sess-one.jsonl");
    await profilePass(ledger, { home, log });
    const before = row("sess-one");
    expect(before?.status).toBe("ok");
    rmSync(file);
    expect(await profileOne(ledger, "sess-one", null, { home, log })).toBe(true);
    expect(row("sess-one")).toEqual(before as Record<string, unknown>);
  });

  test("marks a never-profiled session whose transcript is gone", async () => {
    const file = await ingestFixture("session.jsonl", "p/sess-two.jsonl");
    rmSync(file);
    await profileOne(ledger, "sess-two", null, { home, log });
    expect(row("sess-two")?.status).toBe("transcript-missing");
  });
});

describe("listing metadata", () => {
  async function profileOfBlocks(name: string, blocks: string[]) {
    const lines = [
      { type: "user", message: { role: "user", content: "a synthetic recorded prompt" } },
      {
        type: "api-request",
        params: JSON.stringify({ model: "claude-test-1" }),
        shapeHash: "sh",
        tail: JSON.stringify(["b1"]),
      },
      {
        type: "api-request-shape",
        shapeHash: "sh",
        shape: JSON.stringify({ system: [{ type: "text", text: "System." }], tools: [] }),
      },
      {
        type: "api-request-blob",
        hash: "b1",
        message: JSON.stringify({
          role: "user",
          content: blocks.map((text) => ({ type: "text", text })),
        }),
      },
    ];
    const file = join(dir, "projects", "p", `${name}.jsonl`);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
    return buildProfile(file, home);
  }

  const agents =
    "<system-reminder>\nAvailable agent types for the Agent tool:\n- Explore: Search agent.\n- Plan: Planning agent.\n</system-reminder>";
  const deferred =
    "<system-reminder>\nThe following deferred tools are now available via ToolSearch:\nMonitor\nWebFetch\nTaskStop\n</system-reminder>";

  test("is built when only an agent listing and a deferred tool list exist", async () => {
    const { profile } = await profileOfBlocks("lm-both", [agents, deferred]);
    expect(profile?.listing).toMatchObject({
      groups: [],
      skillCount: 0,
      commandCount: 0,
      agents: 2,
      deferred: 3,
      listingHash: "",
    });
    expect(profile?.listing?.agentHash).toHaveLength(64);
    expect(profile?.listing?.deferredHash).toHaveLength(64);
  });

  test("is built for a lone agent listing and stays null with no listing at all", async () => {
    expect((await profileOfBlocks("lm-agent", [agents])).profile?.listing?.agents).toBe(2);
    expect((await profileOfBlocks("lm-none", [])).profile?.listing).toBeNull();
  });
});

describe("loadProfile recorded size", () => {
  test("follows the ledger when a larger output replaces the startup usage row", async () => {
    await ingestFixture("session.jsonl", "p/sess-o.jsonl");
    await profilePass(ledger, { home, log });
    expect(loadProfile(ledger, "sess-o", null)?.recorded).toBe(1005);
    ledger.db
      .query(
        "UPDATE usage SET input = 7, cache_read = 100, output = output + 5 WHERE session_id = 'sess-o' AND kind = 'startup'",
      )
      .run();
    expect(loadProfile(ledger, "sess-o", null)?.recorded).toBe(
      (
        ledger.db
          .query(
            "SELECT coalesce(input,0)+coalesce(cache_write_5m,0)+coalesce(cache_write_1h,0)+coalesce(cache_read,0) AS n FROM usage WHERE session_id = 'sess-o' AND kind = 'startup'",
          )
          .get() as { n: number }
      ).n,
    );
  });
});

describe("buildProfile", () => {
  test("passes the session's cwd so project skills are classified", async () => {
    const project = join(dir, "proj");
    mkdirSync(join(project, ".claude/skills/builtin-thing"), { recursive: true });
    const file = join(dir, "projects", "p", "sess-i.jsonl");
    mkdirSync(join(file, ".."), { recursive: true });
    const head = JSON.stringify({ type: "user", cwd: project, message: { content: "hi" } });
    writeFileSync(file, `${head}\n${await Bun.file(`${fixtures}/session.jsonl`).text()}`);
    const built = await buildProfile(file, home);
    const sources = built.profile?.listing?.groups.map((g) => g.source) ?? [];
    expect(sources).toContain("project skills");
    expect(JSON.stringify(built.profile)).not.toContain(project);
    const plain = await buildProfile(`${fixtures}/session.jsonl`, home);
    expect(plain.profile?.listing?.groups.map((g) => g.source)).not.toContain("project skills");
  });

  test("reports a missing transcript", async () => {
    expect((await buildProfile(join(dir, "nope.jsonl"), home)).status).toBe("transcript-missing");
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { assemble, BreakdownJobs, neededHashes } from "../src/startup/breakdown";
import { cachedCount } from "../src/startup/costs";
import { CountFailed, type CountFn, type CountRequest, NoToken } from "../src/startup/count-tokens";
import {
  type LoadedProfile,
  loadProfile,
  PROFILE_VERSION,
  profilePass,
} from "../src/startup/profile";
import type { Breakdown } from "../src/startup/types";

const fixtures = `${import.meta.dir}/fixtures/startup`;

let dir: string;
let home: string;
let ledger: Ledger;
let bodies: CountRequest[];
const logs: string[] = [];
const log = (m: string) => void logs.push(m);

const fake: CountFn = async (req) => {
  bodies.push(req);
  return JSON.stringify(req).length;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-breakdown-"));
  home = join(dir, "home");
  cpSync(`${fixtures}/home`, home, { recursive: true });
  ledger = new Ledger(join(dir, "ledger.db"));
  bodies = [];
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

async function ingestFixture(fixture: string, rel: string): Promise<void> {
  const file = join(dir, "projects", rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${ingestable(await Bun.file(`${fixtures}/${fixture}`).text(), rel)}\n`);
  await ingestFile(ledger, file, {});
}

function jobs(count: () => CountFn = () => fake) {
  return new BreakdownJobs({ ledger, count, home, log });
}

async function settle(j: BreakdownJobs, id: string, agent: string | null = null) {
  for (let i = 0; i < 500; i++) {
    const r = j.get(id, agent);
    if (r.state !== "running") return r;
    await Bun.sleep(1);
  }
  throw new Error("job never settled");
}

async function done(id: string, fixture = "session.jsonl"): Promise<Breakdown> {
  await ingestFixture(fixture, `p/${id}.jsonl`);
  await profilePass(ledger, { home, log });
  const r = await settle(jobs(), id);
  if (r.state !== "done") throw new Error(`expected done, got ${r.state}`);
  return r.breakdown;
}

describe("get", () => {
  test("answers synchronously while the profile is built in the background", async () => {
    await ingestFixture("session.jsonl", "p/sync1.jsonl");
    const j = jobs(() => () => new Promise<number>(() => {}));
    const r = j.get("sync1", null);
    expect(r).not.toBeInstanceOf(Promise);
    expect(r.state).toBe("running");
    expect(j.get("sync1", null).state).toBe("running");
  });
});

describe("peek", () => {
  test("returns null without starting a job, then the breakdown once counted", async () => {
    await ingestFixture("session.jsonl", "p/peek1.jsonl");
    await profilePass(ledger, { home, log });
    let made = 0;
    const j = jobs(() => {
      made++;
      return fake;
    });
    expect(j.peek("peek1", null)).toBeNull();
    expect(j.peek("nope", null)).toBeNull();
    await Bun.sleep(100);
    expect(made).toBe(0);
    expect(bodies).toHaveLength(0);
    await settle(j, "peek1");
    expect(j.peek("peek1", null)?.groups.length).toBeGreaterThan(0);
  });
});

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

function profileOf(over: Partial<LoadedProfile> = {}): LoadedProfile {
  return {
    pieces: [
      { hash: "a", kind: "system", group: "System prompt", label: "System prompt" },
      { hash: "b", kind: "message", group: "Listings", label: "Skill listing" },
      { hash: "c", kind: "tool", group: "Tool definitions", label: "Read" },
      { hash: "d", kind: "tool", group: "Tool definitions", label: "Read" },
    ],
    heldBack: ["Environment"],
    listing: {
      groups: [
        { listing: "skill", source: "user", entries: 2, hash: "g1" },
        { listing: "command", source: "plug", entries: 3, hash: "g2" },
      ],
      skillCount: 2,
      commandCount: 3,
      agents: 0,
      deferred: 0,
      listingHash: "b",
      agentHash: null,
      deferredHash: null,
    },
    configHash: "cfg",
    status: "ok",
    current: true,
    model: "m",
    recorded: 1000,
    file: null,
    ts: "2026-12-01T10:00:00.000Z",
    ...over,
  };
}

const counts = new Map([
  ["a", 100],
  ["b", 50],
  ["c", 20],
  ["d", 30],
  ["g1", 10],
  ["g2", 25],
]);

describe("assemble", () => {
  test("group rows, listings and framing add up to the counted total", () => {
    const b = assemble(profileOf(), counts, 230);
    expect(b.groups.map((g) => g.group)).toEqual(["Listings", "Tool definitions", "System prompt"]);
    expect(b.groups.find((g) => g.group === "Tool definitions")?.rows).toEqual([
      { label: "Read", tokens: 50 },
    ]);
    expect(sum(b.groups.map((g) => g.tokens)) + (b.framing ?? 0)).toBe(b.counted ?? -1);
    expect(b.framing).toBe(30);
  });

  test("listing rows split into skill and command with a header remainder", () => {
    const b = assemble(profileOf(), counts, 230);
    expect(b.listings?.rows[0]).toEqual({ name: "Skill listing", count: 2, tokens: 10 });
    expect(b.listings?.rows[1]).toEqual({ name: "Command listing", count: 3, tokens: 25 });
    expect(b.listings?.header).toBe(15);
    expect(b.listings?.bySource).toEqual([
      { listing: "skill", rows: [{ source: "user", entries: 2, tokens: 10 }] },
      { listing: "command", rows: [{ source: "plug", entries: 3, tokens: 25 }] },
    ]);
  });

  test("not counted is recorded minus counted and names the held-back pieces", () => {
    const b = assemble(profileOf({ recorded: 83455 }), counts, 61200);
    expect(b.notCounted).toEqual({ tokens: 22255, labels: ["Environment"] });
    expect(b.check.text).toBe("Recorded 83,455 = 61,200 counted configuration + 22,255 not sent");
  });

  test("reports a negative difference instead of clamping", () => {
    const b = assemble(profileOf({ recorded: 100 }), counts, 230);
    expect(b.check.difference).toBe(-130);
    expect(b.notCounted.tokens).toBe(-130);
    expect(b.check.text).toBe("Counted configuration exceeds the recorded size by 130");
  });

  test("a missing recorded size is stated, not estimated", () => {
    const b = assemble(profileOf({ recorded: null }), counts, 230);
    expect(b.check.text).toBe("No recorded size in the ledger");
    expect(b.notCounted.tokens).toBeNull();
    expect(b.counted).toBe(230);
  });

  test("no request and deleted transcript give a reason and no numbers", () => {
    const none = assemble(profileOf({ status: "no-request", pieces: [] }), new Map(), null);
    expect(none.reason).toBe("no request record, can't itemize");
    const gone = assemble(profileOf({ status: "transcript-missing", pieces: [] }), new Map(), null);
    expect(gone.reason).toBe("transcript deleted by Claude Code");
    const big = assemble(profileOf({ status: "too-large", pieces: [] }), new Map(), null);
    expect(big.reason).toBe("first request is larger than 4 MB, so it isn't itemized");
    for (const b of [none, gone]) {
      expect(b.counted).toBeNull();
      expect(b.framing).toBeNull();
      expect(b.listings).toBeNull();
      expect(b.groups).toEqual([]);
      expect(b.recorded).toBe(1000);
    }
  });
});

describe("BreakdownJobs", () => {
  test("returns running then done, sharing one job", async () => {
    await ingestFixture("session.jsonl", "p/s1.jsonl");
    await profilePass(ledger, { home, log });
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let made = 0;
    const j = jobs(() => {
      made++;
      return async (req) => {
        await gate;
        return fake(req);
      };
    });
    expect(j.get("s1", null).state).toBe("running");
    expect(j.get("s1", null).state).toBe("running");
    release();
    const r = await settle(j, "s1");
    expect(made).toBe(1);
    expect(r.state).toBe("done");
    expect(j.get("s1", null).state).toBe("done");
  });

  test("an outdated profile is rebuilt before it is served", async () => {
    const fresh = await done("s9");
    const row = ledger.db
      .query("SELECT profile, model FROM startup_profiles WHERE session_id = 's9'")
      .get() as { profile: string; model: string };
    const stale = JSON.parse(row.profile) as LoadedProfile;
    stale.pieces.push({
      hash: "stale-piece",
      kind: "tool",
      group: "Tool definitions",
      label: "StaleTool",
    });
    stale.configHash = "stale-config";
    for (const hash of ["stale-piece", "stale-config"])
      ledger.db
        .query("INSERT INTO block_counts (hash, model, tokens, counted_at) VALUES (?, ?, ?, ?)")
        .run(hash, row.model, 999_999, new Date().toISOString());
    ledger.db
      .query("UPDATE startup_profiles SET profile = ?, version = ? WHERE session_id = 's9'")
      .run(JSON.stringify(stale), PROFILE_VERSION - 1);

    const j = jobs();
    expect(j.get("s9", null).state).toBe("running");
    const served = await settle(j, "s9");
    if (served.state !== "done") throw new Error(`expected done, got ${served.state}`);
    expect(JSON.stringify(served.breakdown)).not.toContain("StaleTool");
    expect(served.breakdown).toEqual(fresh);
    expect(
      ledger.db.query("SELECT version FROM startup_profiles WHERE session_id = 's9'").get(),
    ).toEqual({ version: PROFILE_VERSION });
  });

  test("an outdated profile that cannot be rebuilt is served after one try", async () => {
    await done("s8");
    ledger.db
      .query("UPDATE startup_profiles SET version = ? WHERE session_id = 's8'")
      .run(PROFILE_VERSION - 1);
    rmSync(join(dir, "projects", "p", "s8.jsonl"));
    const j = jobs();
    expect((await settle(j, "s8")).state).toBe("done");
    expect(j.get("s8", null).state).toBe("done");
  });

  test("done at once from the cache without a client", async () => {
    await done("s2");
    const before = bodies.length;
    let made = 0;
    const j = jobs(() => {
      made++;
      return fake;
    });
    expect(j.get("s2", null).state).toBe("done");
    expect(made).toBe(0);
    expect(bodies).toHaveLength(before);
  });

  test("a failed job reports once then starts over", async () => {
    await ingestFixture("session.jsonl", "p/s3.jsonl");
    await profilePass(ledger, { home, log });
    const j = jobs(() => async () => {
      throw new CountFailed("count failed (http 500)");
    });
    expect(j.get("s3", null).state).toBe("running");
    const first = await settle(j, "s3");
    expect(first).toEqual({ state: "failed", error: "count failed (http 500)" });
    expect(logs).toContain(
      "claude-ledger: breakdown job failed (CountFailed: count failed (http 500))",
    );
    expect(j.get("s3", null).state).toBe("running");
  });

  test("an unexpected error reports internal error and logs only its name and code", async () => {
    await ingestFixture("session.jsonl", "p/s3b.jsonl");
    await profilePass(ledger, { home, log });
    const j = jobs(() => async () => {
      throw Object.assign(new Error("open /Users/someone/secret.jsonl failed"), { code: "ENOENT" });
    });
    expect(j.get("s3b", null).state).toBe("running");
    expect(await settle(j, "s3b")).toEqual({ state: "failed", error: "internal error" });
    expect(logs).toContain("claude-ledger: breakdown job failed (Error ENOENT: internal error)");
    expect(logs.join("\n")).not.toContain("secret");
  });

  test("an unexpected error without a code logs just its name", async () => {
    await ingestFixture("session.jsonl", "p/s3c.jsonl");
    await profilePass(ledger, { home, log });
    const j = jobs(() => async () => {
      throw new TypeError("block text here");
    });
    j.get("s3c", null);
    expect(await settle(j, "s3c")).toEqual({ state: "failed", error: "internal error" });
    expect(logs).toContain("claude-ledger: breakdown job failed (TypeError: internal error)");
  });

  test("fails with profile unavailable when the profile and its startup rows vanish mid-job", async () => {
    await ingestFixture("session.jsonl", "p/s9.jsonl");
    await profilePass(ledger, { home, log });
    let wiped = false;
    const j = jobs(() => async (req) => {
      if (!wiped) {
        wiped = true;
        ledger.db.query("DELETE FROM startup_profiles").run();
        ledger.db.query("DELETE FROM usage WHERE kind = 'startup'").run();
      }
      return fake(req);
    });
    j.get("s9", null);
    expect(await settle(j, "s9")).toEqual({ state: "failed", error: "profile unavailable" });
  });

  test("runs at most two counting jobs at once and queues the rest as running with no progress", async () => {
    for (const id of ["q1", "q2", "q3"]) await ingestFixture("session.jsonl", `p/${id}.jsonl`);
    await profilePass(ledger, { home, log });
    let inFlight = 0;
    let peak = 0;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const j = jobs(() => async (req) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await gate;
      inFlight--;
      return JSON.stringify(req).length;
    });
    for (const id of ["q1", "q2", "q3"]) j.get(id, null);
    await Bun.sleep(30);
    expect(peak).toBe(2);
    expect(j.get("q3", null)).toEqual({ state: "running", progress: { done: 0, total: 0 } });
    open();
    for (const id of ["q1", "q2", "q3"]) expect((await settle(j, id)).state).toBe("done");
    expect(peak).toBe(2);
  });

  test("a failing job releases its slot so the queued third job still finishes", async () => {
    for (const id of ["f1", "f2", "f3"]) await ingestFixture("session.jsonl", `p/${id}.jsonl`);
    await profilePass(ledger, { home, log });
    let made = 0;
    const j = jobs(() => {
      const mine = made++;
      return mine < 2
        ? async () => {
            throw new CountFailed("count failed (http 500)");
          }
        : fake;
    });
    for (const id of ["f1", "f2", "f3"]) j.get(id, null);
    expect(await settle(j, "f1")).toEqual({ state: "failed", error: "count failed (http 500)" });
    expect(await settle(j, "f2")).toEqual({ state: "failed", error: "count failed (http 500)" });
    expect((await settle(j, "f3")).state).toBe("done");
  });

  test("no token is reported as no-token", async () => {
    await ingestFixture("session.jsonl", "p/s4.jsonl");
    await profilePass(ledger, { home, log });
    const j = jobs(() => async () => {
      throw new NoToken();
    });
    j.get("s4", null);
    expect(await settle(j, "s4")).toEqual({ state: "failed", error: "no-token" });
    expect(logs).toContain("claude-ledger: breakdown job failed (NoToken: no-token)");
  });

  test("aborts the whole job on the first failure and keeps earlier counts", async () => {
    await ingestFixture("session.jsonl", "p/s5.jsonl");
    await profilePass(ledger, { home, log });
    let calls = 0;
    const failing: CountFn = async (req) => {
      calls++;
      if (calls === 2) throw new CountFailed("count failed (http 429)");
      return fake(req);
    };
    const j = jobs(() => failing);
    j.get("s5", null);
    const r = await settle(j, "s5");
    expect(r.state).toBe("failed");
    await Bun.sleep(20);
    expect(calls).toBe(2);
    const cached = ledger.db.query("SELECT count(*) AS n FROM block_counts").get() as { n: number };
    expect(cached.n).toBeGreaterThan(0);
  });

  test("builds the profile on demand and returns unknown for an unseen session", async () => {
    await ingestFixture("session.jsonl", "p/s6.jsonl");
    const j = jobs();
    expect(loadProfile(ledger, "s6", null)).toBeNull();
    expect(j.get("s6", null).state).toBe("running");
    expect((await settle(j, "s6")).state).toBe("done");
    expect(j.get("nope", null)).toEqual({ state: "unknown" });
  });

  test("sessions that differ only in betas share cached counts", async () => {
    await done("s9");
    const first = bodies.length;
    const variant = (await Bun.file(`${fixtures}/session.jsonl`).text())
      .replace("advisor-tool-2026-03-01", "afk-mode-2026-01-31")
      .replace("Block zero.", "Block zero, changed.");
    const file = join(dir, "projects", "p/s11.jsonl");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, `${ingestable(variant, "p/s11.jsonl")}\n`);
    await ingestFile(ledger, file, {});
    await profilePass(ledger, { home, log });
    expect((await settle(jobs(), "s11")).state).toBe("done");
    const second = bodies.slice(first);
    expect(second).toHaveLength(2);
    for (const body of second)
      expect(body.betas).toEqual(["oauth-2025-04-20", "afk-mode-2026-01-31"]);
  });

  test("a system-only request ends done with framing of at least zero and no empty message", async () => {
    const b = await done("s10", "system-only.jsonl");
    expect(b.status).toBe("ok");
    expect(b.groups.some((g) => g.group === "Listings")).toBe(false);
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body.messages.every((m) => m.content !== "")).toBe(true);
      expect(JSON.stringify(body)).not.toContain("SENTINEL-");
    }
    expect(b.framing ?? -1).toBeGreaterThanOrEqual(0);
  });

  test("no request record gives a reason and no estimate", async () => {
    const b = await done("s7", "no-request.jsonl");
    expect(b.status).toBe("no-request");
    expect(b.reason).toBe("no request record, can't itemize");
    expect(b.counted).toBeNull();
    expect(bodies).toHaveLength(0);
  });

  test("end to end, no held-back text is sent", async () => {
    const b = await done("s8");
    expect(b.status).toBe("ok");
    expect(bodies.length).toBeGreaterThan(5);
    for (const body of bodies) expect(JSON.stringify(body)).not.toContain("SENTINEL-");
    for (const body of bodies)
      expect(body.betas).toEqual(["oauth-2025-04-20", "advisor-tool-2026-03-01"]);
    expect(b.counted).not.toBeNull();
    expect(sum(b.groups.map((g) => g.tokens)) + (b.framing ?? 0)).toBe(b.counted ?? -1);
    expect(b.notCounted.labels.length).toBeGreaterThan(0);
  });
});

describe("needed hashes and drift", () => {
  test("listing, agent and deferred hashes are always needed", () => {
    const base = profileOf();
    const p = profileOf({
      listing: base.listing && { ...base.listing, agentHash: "ag", deferredHash: "df" },
    });
    expect(neededHashes(p)).toEqual(expect.arrayContaining(["b", "ag", "df", "g1", "g2", "cfg"]));
  });

  test("a real profile's listing hashes are all counted by the job", async () => {
    await done("s9", "wrapped.jsonl");
    const p = loadProfile(ledger, "s9", null);
    if (!p) throw new Error("no profile");
    for (const h of neededHashes(p)) {
      const hit = ledger.db.query("SELECT 1 FROM block_counts WHERE hash = ?").get(h);
      expect(hit).not.toBeNull();
    }
  });

  test("a profile that does not match the transcript is rebuilt and the job finishes done", async () => {
    await ingestFixture("session.jsonl", "p/s10.jsonl");
    await profilePass(ledger, { home, log });
    const real = loadProfile(ledger, "s10", null);
    if (!real?.file) throw new Error("no profile");
    const drifted = `${real.file}.drift`;
    writeFileSync(drifted, readFileSync(real.file, "utf8").replace("Block zero.", "Block ZERO."));
    ledger.db.query("UPDATE startup_profiles SET file = ? WHERE session_id = 's10'").run(drifted);
    const j = jobs();
    expect(j.get("s10", null).state).toBe("running");
    expect((await settle(j, "s10")).state).toBe("done");
    expect(loadProfile(ledger, "s10", null)?.file).toBe(real.file);
  });
});

describe("cache integrity when the transcript changed after profiling", () => {
  const model = () => loadProfile(ledger, "a2", null)?.model ?? "";
  const file = (id: string) => join(dir, "projects", "p", `${id}.jsonl`);
  const rewrite = (id: string) =>
    writeFileSync(
      file(id),
      readFileSync(file(id), "utf8").replace("Block zero.", "Block zero, now with a longer text."),
    );

  async function twoSharing() {
    await ingestFixture("session.jsonl", "p/a1.jsonl");
    await ingestFixture("session.jsonl", "p/a2.jsonl");
    await profilePass(ledger, { home, log });
    const original = loadProfile(ledger, "a2", null)?.configHash ?? "";
    return original;
  }

  async function referenceTotal(): Promise<number> {
    const ref = new Ledger(join(dir, "ref.db"));
    try {
      const refFile = join(dir, "projects", "p", "ref.jsonl");
      writeFileSync(
        refFile,
        `${ingestable(await Bun.file(`${fixtures}/session.jsonl`).text(), "p/ref.jsonl")}\n`,
      );
      await ingestFile(ref, refFile, {});
      await profilePass(ref, { home, log });
      const r = await settle(
        new BreakdownJobs({ ledger: ref, count: () => fake, home, log }),
        "ref",
      );
      if (r.state !== "done" || r.breakdown.counted === null) throw new Error("no reference");
      return r.breakdown.counted;
    } finally {
      ref.db.close();
    }
  }

  test("a changed transcript never writes its count under the original configuration hash", async () => {
    const original = await twoSharing();
    rewrite("a1");
    const j = jobs();
    j.get("a1", null);
    const changed = await settle(j, "a1");
    expect(changed.state).toBe("done");
    const expected = await referenceTotal();
    expect(cachedCount(ledger, model(), original)).toBeNull();
    const other = await settle(j, "a2");
    if (other.state !== "done") throw new Error(`expected done, got ${other.state}`);
    expect(other.breakdown.counted).toBe(expected);
    expect(cachedCount(ledger, model(), original)).toBe(expected);
    if (changed.state === "done") expect(changed.breakdown.counted).not.toBe(expected);
  });

  test("a vanished transcript fails the job without writing any count", async () => {
    const original = await twoSharing();
    rmSync(file("a1"));
    const j = jobs();
    j.get("a1", null);
    expect(await settle(j, "a1")).toEqual({ state: "failed", error: "transcript unavailable" });
    expect(cachedCount(ledger, model(), original)).toBeNull();
    expect(bodies).toHaveLength(0);
  });

  test("all pieces cached and only the configuration missing, then the transcript changes", async () => {
    const original = await twoSharing();
    const j = jobs();
    j.get("a2", null);
    await settle(j, "a2");
    const expected = cachedCount(ledger, model(), original);
    ledger.db.query("DELETE FROM block_counts WHERE hash = ?").run(original);
    rewrite("a1");
    j.get("a1", null);
    expect((await settle(j, "a1")).state).toBe("done");
    expect(cachedCount(ledger, model(), original)).toBeNull();
    j.get("a2", null);
    const other = await settle(j, "a2");
    if (other.state !== "done") throw new Error(`expected done, got ${other.state}`);
    expect(other.breakdown.counted).toBe(expected);
    expect(cachedCount(ledger, model(), original)).toBe(expected);
  });
});

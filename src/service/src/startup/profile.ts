import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { ctxForPath, mainTranscriptOf, sessionCwdOf } from "../ingest";
import type { Ledger } from "../ledger";
import {
  type ClassifyMemo,
  classifyEntries,
  countEntries,
  listingGroups,
  newClassifyMemo,
  splitListing,
} from "./listing";
import { asLoadedFor, extractPieces, hashPiece } from "./pieces";
import { rebuildFirstRequest, scanHead } from "./request";
import type { Piece, ProfileStatus } from "./types";

export const PROFILE_VERSION = 5;

export type { ProfileStatus };

export type StoredListing = {
  groups: { listing: "skill" | "command"; source: string; entries: number; hash: string }[];
  skillCount: number;
  commandCount: number;
  agents: number;
  deferred: number;
  listingHash: string;
  agentHash: string | null;
  deferredHash: string | null;
};

export type StoredProfile = {
  pieces: Piece[];
  heldBack: string[];
  listing: StoredListing | null;
  configHash: string;
};

export type Built = { status: ProfileStatus; model: string | null; profile: StoredProfile | null };

export type LoadedProfile = StoredProfile & {
  status: ProfileStatus;
  model: string | null;
  recorded: number | null;
  file: string | null;
  ts: string | null;
  current: boolean;
};

const DEFAULT_LIMIT = 200;
const YIELD_EVERY = 20;
const DEFAULT_BUDGET_MS = 250;
const MEMO_TTL_MS = 60_000;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 60_000;

let shared: { home: string; at: number; memo: ClassifyMemo } | null = null;

function sharedMemo(home: string, at: number): ClassifyMemo {
  if (!shared || shared.home !== home || at - shared.at >= MEMO_TTL_MS)
    shared = { home, at, memo: newClassifyMemo() };
  return shared.memo;
}

function buildListing(
  ex: ReturnType<typeof extractPieces>,
  pieces: Piece[],
  home: string,
  projectDir: string | undefined,
  memo: ClassifyMemo | undefined,
): StoredListing | null {
  if (ex.listingText === null && ex.agentText === null && ex.deferredText === null) return null;
  const hashOf = (label: string) => pieces.find((p) => p.label === label)?.hash ?? null;
  const entries =
    ex.listingText === null
      ? []
      : classifyEntries(splitListing(ex.listingText).entries, home, projectDir, memo);
  return {
    groups: listingGroups(entries).map((g) => ({
      listing: g.listing,
      source: g.source,
      entries: g.entries,
      hash: hashPiece("message", g.text),
    })),
    skillCount: entries.filter((e) => e.kind === "skill").length,
    commandCount: entries.filter((e) => e.kind === "command").length,
    agents: ex.agentText === null ? 0 : countEntries(ex.agentText),
    deferred: ex.deferredText === null ? 0 : countEntries(ex.deferredText),
    listingHash: hashOf("Skill listing") ?? "",
    agentHash: hashOf("Agent listing"),
    deferredHash: hashOf("Deferred tool list"),
  };
}

/** Rebuilds a transcript's first request and reduces it to hashes, labels and counts (never text), or reports why it cannot. A shared `memo` lets a pass classify each listing entry once. */
export async function buildProfile(
  file: string,
  home: string,
  memo?: ClassifyMemo,
): Promise<Built> {
  if (!existsSync(file)) return { status: "transcript-missing", model: null, profile: null };
  const head = await scanHead(file);
  const req = rebuildFirstRequest(head.lines);
  if (!req)
    return { status: head.truncated ? "too-large" : "no-request", model: null, profile: null };
  const ctx = ctxForPath(file);
  const ex = extractPieces(req, asLoadedFor(home), ctx.agentId !== null);
  const pieces: Piece[] = ex.pieces.map(({ hash, kind, group, label }) => ({
    hash,
    kind,
    group,
    label,
  }));
  const cwd = await sessionCwdOf(mainTranscriptOf(file, ctx));
  const sentParts = ex.pieces.filter((p) => p.kind === "message").map((p) => p.payload);
  return {
    status: "ok",
    model: req.model,
    profile: {
      pieces,
      heldBack: ex.heldBack,
      listing: buildListing(ex, pieces, home, cwd ?? undefined, memo),
      configHash: hashPiece("message", { system: ex.system, tools: req.tools, sentParts }),
    },
  };
}

type Candidate = {
  session_id: string;
  agent_id: string | null;
  model: string | null;
  ts: string;
  recorded: number | null;
  stored: number | null;
};

const RECORDED = `CASE WHEN u.input IS NULL AND u.cache_write_5m IS NULL AND u.cache_write_1h IS NULL AND u.cache_read IS NULL
    THEN NULL
    ELSE coalesce(u.input, 0) + coalesce(u.cache_write_5m, 0) + coalesce(u.cache_write_1h, 0) + coalesce(u.cache_read, 0)
  END`;

const CANDIDATES = `
SELECT u.session_id, u.agent_id, u.model, u.ts,
  ${RECORDED} AS recorded,
  p.version AS stored
FROM usage u
LEFT JOIN startup_profiles p ON p.session_id = u.session_id AND p.agent_id = coalesce(u.agent_id, '')
WHERE u.source = 'transcript' AND u.kind = 'startup' AND u.session_id IS NOT NULL
  AND (p.version IS NULL OR (
    coalesce(p.checked_version, -1) <> ?1
    AND (p.version <> ?1 OR p.status = 'error' OR (p.status = 'no-request' AND p.retry_at IS NOT NULL))
    AND (p.retry_at IS NULL OR p.retry_at <= ?2)))
ORDER BY u.ts DESC
LIMIT ?3`;

const UPSERT = `
INSERT OR REPLACE INTO startup_profiles
  (session_id, agent_id, file, status, model, recorded, ts, profile, version, built_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const key = (sessionId: string, agentId: string) => `${sessionId}\0${agentId}`;

type FileIndex = { lastRowid: number; files: Map<string, string> };

const indexes = new WeakMap<Ledger, FileIndex>();

function transcriptIndex(ledger: Ledger): Map<string, string> {
  const index = indexes.get(ledger) ?? { lastRowid: 0, files: new Map() };
  indexes.set(ledger, index);
  const rows = ledger.db
    .query("SELECT rowid AS id, file FROM ingest_state WHERE rowid > ? ORDER BY rowid")
    .all(index.lastRowid) as { id: number; file: string }[];
  for (const { id, file } of rows) {
    const name = basename(file, ".jsonl");
    const dir = dirname(file);
    if (basename(dir) === "subagents")
      index.files.set(key(basename(dirname(dir)), name.replace(/^agent-/, "")), file);
    else index.files.set(key(name, ""), file);
    index.lastRowid = id;
  }
  return index.files;
}

async function buildFor(
  file: string | null,
  home: string,
  log: (m: string) => void,
  memo?: ClassifyMemo,
): Promise<Built> {
  if (!file) return { status: "transcript-missing", model: null, profile: null };
  try {
    return await buildProfile(file, home, memo);
  } catch (e) {
    log(`claude-ledger: profile failed (${e instanceof Error ? e.name : "unknown"})`);
    return { status: "error", model: null, profile: null };
  }
}

function recordFailure(ledger: Ledger, r: Candidate, file: string | null, nowMs: number): void {
  const agentId = r.agent_id ?? "";
  const prior = ledger.db
    .query("SELECT attempts FROM startup_profiles WHERE session_id = ? AND agent_id = ?")
    .get(r.session_id, agentId) as { attempts: number } | null;
  const attempts = (prior?.attempts ?? 0) + 1;
  const exhausted = attempts >= MAX_ATTEMPTS;
  const retryAt = exhausted ? null : nowMs + RETRY_BASE_MS * 4 ** (attempts - 1);
  if (!prior) {
    ledger.db
      .query(
        `INSERT INTO startup_profiles
  (session_id, agent_id, file, status, model, recorded, ts, profile, version, built_at, checked_version, attempts, retry_at)
VALUES (?, ?, ?, 'error', ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.session_id,
        agentId,
        file,
        r.model,
        r.recorded,
        r.ts,
        PROFILE_VERSION,
        new Date(nowMs).toISOString(),
        exhausted ? PROFILE_VERSION : null,
        exhausted ? 0 : attempts,
        retryAt,
      );
    return;
  }
  ledger.db
    .query(
      "UPDATE startup_profiles SET attempts = ?, retry_at = ?, checked_version = coalesce(?, checked_version) WHERE session_id = ? AND agent_id = ?",
    )
    .run(
      exhausted ? 0 : attempts,
      retryAt,
      exhausted ? PROFILE_VERSION : null,
      r.session_id,
      agentId,
    );
}

function storeProfile(
  ledger: Ledger,
  upsert: ReturnType<Ledger["db"]["query"]>,
  r: Candidate,
  file: string | null,
  built: Built,
  nowMs: number,
): void {
  if (built.status === "error") {
    recordFailure(ledger, r, file, nowMs);
    return;
  }
  const prior = ledger.db
    .query(
      "SELECT status, attempts, retry_at FROM startup_profiles WHERE session_id = ? AND agent_id = ?",
    )
    .get(r.session_id, r.agent_id ?? "") as {
    status: ProfileStatus;
    attempts: number;
    retry_at: number | null;
  } | null;
  upsert.run(
    r.session_id,
    r.agent_id ?? "",
    file,
    built.status,
    built.model ?? r.model,
    r.recorded,
    r.ts,
    built.profile ? JSON.stringify(built.profile) : null,
    PROFILE_VERSION,
    new Date().toISOString(),
  );
  if (built.status === "no-request" && prior?.status === "no-request" && prior.retry_at !== null)
    ledger.db
      .query("UPDATE startup_profiles SET attempts = ? WHERE session_id = ? AND agent_id = ?")
      .run(prior.attempts + 1, r.session_id, r.agent_id ?? "");
}

/** Marks a stored no-request profile as due for one more rebuild because its transcript grew, until it has used up MAX_ATTEMPTS rebuilds; other statuses are untouched. */
export function markNoRequestGrown(
  ledger: Ledger,
  sessionId: string | null,
  agentId: string | null,
): void {
  ledger.db
    .query(
      "UPDATE startup_profiles SET retry_at = ?, checked_version = NULL WHERE session_id = ? AND agent_id = ? AND status = 'no-request' AND attempts < ?",
    )
    .run(Date.now(), sessionId, agentId ?? "", MAX_ATTEMPTS);
}

/** Builds and stores the profile for one session or subagent that has a startup row in the ledger; returns false when it has none. */
export async function profileOne(
  ledger: Ledger,
  sessionId: string,
  agentId: string | null,
  o: { home: string; log: (m: string) => void },
): Promise<boolean> {
  const r = ledger.db
    .query(
      `SELECT u.session_id, u.agent_id, u.model, u.ts, ${RECORDED} AS recorded, NULL AS stored
FROM usage u
WHERE u.source = 'transcript' AND u.kind = 'startup' AND u.session_id = ? AND coalesce(u.agent_id, '') = ?
ORDER BY u.ts LIMIT 1`,
    )
    .get(sessionId, agentId ?? "") as Candidate | null;
  if (!r) return false;
  const file = transcriptIndex(ledger).get(key(sessionId, agentId ?? "")) ?? null;
  const built = await buildFor(file, o.home, o.log, sharedMemo(o.home, Date.now()));
  const existing = ledger.db
    .query("SELECT 1 FROM startup_profiles WHERE session_id = ? AND agent_id = ?")
    .get(sessionId, agentId ?? "");
  if (built.status === "transcript-missing" && existing) return true;
  storeProfile(ledger, ledger.db.query(UPSERT), r, file, built, Date.now());
  return true;
}

const settledAt = new WeakMap<Ledger, number>();

const NEW_STARTUP_ROW =
  "SELECT 1 FROM usage WHERE rowid > ? AND source = 'transcript' AND kind = 'startup' AND session_id IS NOT NULL LIMIT 1";

const RETRY_DUE =
  "SELECT 1 FROM startup_profiles WHERE retry_at IS NOT NULL AND retry_at <= ? AND coalesce(checked_version, -1) <> ? LIMIT 1";

/** Builds and stores missing or outdated startup profiles, newest first, stopping at `limit` rows or after `budgetMs` (default 250), and returns how many rows it wrote. Rows that failed with `error` keep their prior profile and are retried with backoff up to a few attempts, and a `no-request` row is rebuilt after each growth of its transcript (ingest marks it due), up to the same attempt cap, after which it stays until `PROFILE_VERSION` changes. Once a pass finds nothing to do it skips the candidate query until a new startup row arrives or a retry falls due, so an in-place UPDATE of `usage.kind` or a version change is picked up on the next new startup row or restart. */
export async function profilePass(
  ledger: Ledger,
  o: {
    home: string;
    limit?: number;
    budgetMs?: number;
    now?: () => number;
    log: (m: string) => void;
  },
): Promise<number> {
  const clock = o.now ?? Date.now;
  const started = clock();
  const newest = (
    ledger.db.query("SELECT coalesce(max(rowid), 0) AS id FROM usage").get() as { id: number }
  ).id;
  const settled = settledAt.get(ledger);
  if (
    settled !== undefined &&
    ledger.db.query(NEW_STARTUP_ROW).get(settled) === null &&
    ledger.db.query(RETRY_DUE).get(started, PROFILE_VERSION) === null
  ) {
    settledAt.set(ledger, newest);
    return 0;
  }
  const rows = ledger.db
    .query(CANDIDATES)
    .all(PROFILE_VERSION, started, o.limit ?? DEFAULT_LIMIT) as Candidate[];
  if (rows.length === 0) {
    settledAt.set(ledger, newest);
    return 0;
  }
  const files = transcriptIndex(ledger);
  const memo = sharedMemo(o.home, started);
  const upsert = ledger.db.query(UPSERT);
  const markChecked = ledger.db.query(
    "UPDATE startup_profiles SET checked_version = ? WHERE session_id = ? AND agent_id = ?",
  );
  let written = 0;
  const seen = new Set<string>();
  for (const [i, r] of rows.entries()) {
    if (i > 0 && i % YIELD_EVERY === 0) await Bun.sleep(0);
    const agentId = r.agent_id ?? "";
    const k = key(r.session_id, agentId);
    if (seen.has(k)) continue;
    seen.add(k);
    const file = files.get(k) ?? null;
    const built = await buildFor(file, o.home, o.log, memo);
    if (built.status === "transcript-missing" && r.stored !== null) {
      markChecked.run(PROFILE_VERSION, r.session_id, agentId);
    } else {
      storeProfile(ledger, upsert, r, file, built, started);
      written++;
    }
    if (clock() - started >= (o.budgetMs ?? DEFAULT_BUDGET_MS)) break;
  }
  return written;
}

/** Reads a stored profile with the ledger's current recorded startup size (the stored copy only when the usage row is gone); rows without one (no request, deleted transcript, error) come back with empty pieces. */
export function loadProfile(
  ledger: Ledger,
  sessionId: string,
  agentId: string | null,
): LoadedProfile | null {
  const r = ledger.db
    .query(
      "SELECT file, status, model, recorded, ts, profile, version FROM startup_profiles WHERE session_id = ? AND agent_id = ?",
    )
    .get(sessionId, agentId ?? "") as {
    file: string | null;
    status: ProfileStatus;
    model: string | null;
    recorded: number | null;
    ts: string | null;
    profile: string | null;
    version: number | null;
  } | null;
  if (!r) return null;
  const live = ledger.db
    .query(
      `SELECT ${RECORDED} AS recorded FROM usage u
WHERE u.source = 'transcript' AND u.kind = 'startup' AND u.session_id = ? AND coalesce(u.agent_id, '') = ?
ORDER BY u.ts LIMIT 1`,
    )
    .get(sessionId, agentId ?? "") as { recorded: number | null } | null;
  const stored: StoredProfile = r.profile
    ? JSON.parse(r.profile)
    : { pieces: [], heldBack: [], listing: null, configHash: "" };
  return {
    ...stored,
    status: r.status,
    model: r.model,
    recorded: live ? live.recorded : r.recorded,
    file: r.file,
    ts: r.ts,
    current: r.version === PROFILE_VERSION,
  };
}

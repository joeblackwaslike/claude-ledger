import { existsSync } from "node:fs";
import { ctxForPath, mainTranscriptOf, sessionCwdOf } from "../ingest";
import type { Ledger } from "../ledger";
import { cachedCount, configCost, pieceCost, textCost } from "./costs";
import { CountFailed, type CountFn, NoToken } from "./count-tokens";
import { classifyEntries, listingGroups, splitListing } from "./listing";
import { asLoadedFor, extractPieces, hashPiece } from "./pieces";
import { type LoadedProfile, loadProfile, profileOne } from "./profile";
import { readHead, rebuildFirstRequest } from "./request";
import { type Breakdown, GROUP_ORDER, type Progress } from "./types";

type JobResult =
  | { state: "done"; breakdown: Breakdown }
  | { state: "running"; progress: Progress }
  | { state: "failed"; error: "no-token" | string }
  | { state: "unknown" };

const REASONS: Record<string, string> = {
  "no-request": "no request record, can't itemize",
  "too-large": "first request is larger than 4 MB, so it isn't itemized",
  "transcript-missing": "transcript deleted by Claude Code",
  error: "profile could not be built",
};

const fmt = (n: number) => n.toLocaleString("en-US");
const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

function checkText(recorded: number | null, counted: number, difference: number | null): string {
  if (recorded === null || difference === null) return "No recorded size in the ledger";
  if (difference < 0)
    return `Counted configuration exceeds the recorded size by ${fmt(-difference)}`;
  return `Recorded ${fmt(recorded)} = ${fmt(counted)} counted configuration + ${fmt(difference)} not sent`;
}

function itemize(profile: LoadedProfile, counts: Map<string, number>) {
  const tokens = (hash: string) => counts.get(hash) ?? 0;
  const byGroup = new Map<string, Map<string, number>>();
  for (const p of profile.pieces) {
    const rows = byGroup.get(p.group) ?? new Map<string, number>();
    rows.set(p.label, (rows.get(p.label) ?? 0) + tokens(p.hash));
    byGroup.set(p.group, rows);
  }
  const groups = GROUP_ORDER.flatMap((group) => {
    const rows = [...(byGroup.get(group) ?? [])].map(([label, t]) => ({ label, tokens: t }));
    return rows.length ? [{ group, tokens: total(rows.map((r) => r.tokens)), rows }] : [];
  });
  return { groups, tokens };
}

/** Builds a breakdown from a stored profile, the per-hash counts, and the config-only count, with no I/O. */
export function assemble(
  profile: LoadedProfile,
  counts: Map<string, number>,
  configCount: number | null,
): Breakdown {
  const head = {
    sessionId: "",
    agentId: null,
    status: profile.status,
    model: profile.model,
    ts: profile.ts,
    recorded: profile.recorded,
  };
  if (profile.status !== "ok" || configCount === null) {
    return {
      ...head,
      counted: null,
      groups: [],
      listings: null,
      framing: null,
      notCounted: { tokens: null, labels: [] },
      check: {
        recorded: profile.recorded,
        counted: null,
        difference: null,
        text: REASONS[profile.status] ?? "No recorded size in the ledger",
      },
      reason: REASONS[profile.status] ?? null,
    };
  }
  const { groups, tokens } = itemize(profile, counts);
  const difference = profile.recorded === null ? null : profile.recorded - configCount;
  const l = profile.listing;
  const sources = l
    ? (["skill", "command"] as const).map((listing) => ({
        listing,
        rows: l.groups
          .filter((g) => g.listing === listing)
          .map((g) => ({ source: g.source, entries: g.entries, tokens: tokens(g.hash) })),
      }))
    : [];
  const kindTokens = (listing: "skill" | "command") =>
    total(sources.find((s) => s.listing === listing)?.rows.map((r) => r.tokens) ?? []);
  return {
    ...head,
    counted: configCount,
    groups,
    listings: l && {
      rows: [
        { name: "Skill listing" as const, count: l.skillCount, tokens: kindTokens("skill") },
        { name: "Command listing" as const, count: l.commandCount, tokens: kindTokens("command") },
        ...(l.agentHash
          ? [{ name: "Agent listing" as const, count: l.agents, tokens: tokens(l.agentHash) }]
          : []),
        ...(l.deferredHash
          ? [
              {
                name: "Deferred tool list" as const,
                count: l.deferred,
                tokens: tokens(l.deferredHash),
              },
            ]
          : []),
      ],
      bySource: sources.filter((s) => s.rows.length > 0),
      header: tokens(l.listingHash) - kindTokens("skill") - kindTokens("command"),
    },
    framing: configCount - total(groups.map((g) => g.tokens)),
    notCounted: { tokens: difference, labels: profile.heldBack },
    check: {
      recorded: profile.recorded,
      counted: configCount,
      difference,
      text: checkText(profile.recorded, configCount, difference),
    },
    reason: null,
  };
}

/** Lists every hash a profile's breakdown needs counted: pieces, listing groups and headers, agent and deferred lists, and the config-only request. */
export function neededHashes(p: LoadedProfile): string[] {
  const l = p.listing;
  const listed = l ? [l.listingHash, l.agentHash, l.deferredHash] : [];
  return [
    ...p.pieces.map((x) => x.hash),
    ...(l?.groups.map((g) => g.hash) ?? []),
    ...listed.filter((h): h is string => !!h),
    p.configHash,
  ];
}

function fromCache(ledger: Ledger, sessionId: string, agentId: string | null, p: LoadedProfile) {
  const model = p.model ?? "";
  const counts = new Map<string, number>();
  if (p.status !== "ok") return withIds(assemble(p, counts, null), sessionId, agentId);
  for (const hash of neededHashes(p)) {
    const n = cachedCount(ledger, model, hash);
    if (n === null) return null;
    counts.set(hash, n);
  }
  return withIds(assemble(p, counts, counts.get(p.configHash) ?? null), sessionId, agentId);
}

const withIds = (b: Breakdown, sessionId: string, agentId: string | null): Breakdown => ({
  ...b,
  sessionId,
  agentId,
});

type Plan = {
  profile: LoadedProfile;
  req: NonNullable<ReturnType<typeof rebuildFirstRequest>>;
  ex: ReturnType<typeof extractPieces>;
  listing: ReturnType<typeof listingGroups>;
  sentParts: string[];
  matches: boolean;
};

const MAX_JOBS = 2;

const keyOf = (sessionId: string, agentId: string | null) => `${sessionId}\0${agentId ?? ""}`;

/** Runs on-demand token-count jobs per session or subagent and assembles breakdowns from their cached counts. */
export class BreakdownJobs {
  private readonly running = new Map<string, Progress>();
  private readonly failed = new Map<string, string>();
  private readonly refreshed = new Set<string>();
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly o: {
      ledger: Ledger;
      count: () => CountFn;
      home: string;
      log: (m: string) => void;
    },
  ) {}

  /** Returns the finished breakdown, the progress of the job counting it, a one-time failure, or `unknown` for a session the ledger has no startup row for. */
  get(sessionId: string, agentId: string | null): JobResult {
    const k = keyOf(sessionId, agentId);
    const failure = this.failed.get(k);
    if (failure !== undefined) {
      this.failed.delete(k);
      return { state: "failed", error: failure };
    }
    const progress = this.running.get(k);
    if (progress) return { state: "running", progress };
    const profile = loadProfile(this.o.ledger, sessionId, agentId);
    if (profile && (profile.current || this.refreshed.has(k))) {
      const breakdown = fromCache(this.o.ledger, sessionId, agentId, profile);
      if (breakdown) return { state: "done", breakdown };
    } else if (!profile && !this.hasStartupRow(sessionId, agentId)) return { state: "unknown" };
    const started: Progress = { done: 0, total: 0 };
    this.running.set(k, started);
    void this.run(k, sessionId, agentId, started);
    return { state: "running", progress: started };
  }

  /** Returns the finished breakdown when one is ready from the cache, else null; never starts or queues a count job. */
  peek(sessionId: string, agentId: string | null): Breakdown | null {
    const k = keyOf(sessionId, agentId);
    if (this.running.has(k)) return null;
    const profile = loadProfile(this.o.ledger, sessionId, agentId);
    if (!profile || !(profile.current || this.refreshed.has(k))) return null;
    return fromCache(this.o.ledger, sessionId, agentId, profile);
  }

  private hasStartupRow(sessionId: string, agentId: string | null): boolean {
    return (
      this.o.ledger.db
        .query(
          "SELECT 1 FROM usage WHERE source = 'transcript' AND kind = 'startup' AND session_id = ? AND coalesce(agent_id, '') = ? LIMIT 1",
        )
        .get(sessionId, agentId ?? "") !== null
    );
  }

  private async acquire() {
    if (this.active < MAX_JOBS) this.active++;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }

  private async run(k: string, sessionId: string, agentId: string | null, progress: Progress) {
    await this.acquire();
    try {
      if (!loadProfile(this.o.ledger, sessionId, agentId)?.current) {
        this.refreshed.add(k);
        await profileOne(this.o.ledger, sessionId, agentId, this.o);
      }
      const profile = loadProfile(this.o.ledger, sessionId, agentId);
      if (!profile) throw new CountFailed("profile unavailable");
      const kept = !profile.current && fromCache(this.o.ledger, sessionId, agentId, profile);
      if (profile.status === "ok" && !kept) {
        const plan = await this.matchingPlan(profile, sessionId, agentId);
        await this.measure(plan, this.o.count(), progress);
        await this.confirmCounted(sessionId, agentId);
      }
    } catch (e) {
      const reason = e instanceof NoToken ? "no-token" : failureReason(e);
      this.failed.set(k, reason);
      this.o.log(`claude-ledger: breakdown job failed (${causeOf(e)}: ${reason})`);
    } finally {
      this.running.delete(k);
      this.release();
    }
  }

  private async confirmCounted(sessionId: string, agentId: string | null) {
    if (this.isCounted(sessionId, agentId)) return;
    await profileOne(this.o.ledger, sessionId, agentId, this.o);
    if (!loadProfile(this.o.ledger, sessionId, agentId))
      throw new CountFailed("profile unavailable");
    if (!this.isCounted(sessionId, agentId)) throw new CountFailed("transcript changed");
  }

  private isCounted(sessionId: string, agentId: string | null): boolean {
    const profile = loadProfile(this.o.ledger, sessionId, agentId);
    return profile !== null && fromCache(this.o.ledger, sessionId, agentId, profile) !== null;
  }

  private async matchingPlan(
    profile: LoadedProfile,
    sessionId: string,
    agentId: string | null,
  ): Promise<Plan> {
    const plan = await this.plan(profile);
    if (plan.matches) return plan;
    await profileOne(this.o.ledger, sessionId, agentId, this.o);
    const fresh = loadProfile(this.o.ledger, sessionId, agentId);
    if (!fresh) throw new CountFailed("profile unavailable");
    if (fresh.status !== "ok") throw new CountFailed("transcript changed");
    const again = await this.plan(fresh);
    if (!again.matches) throw new CountFailed("transcript changed");
    return again;
  }

  private async plan(profile: LoadedProfile): Promise<Plan> {
    if (!profile.file || !existsSync(profile.file)) throw new CountFailed("transcript unavailable");
    const req = rebuildFirstRequest(await readHead(profile.file));
    if (!req) throw new CountFailed("transcript changed");
    const ctx = ctxForPath(profile.file);
    const ex = extractPieces(req, asLoadedFor(this.o.home), ctx.agentId !== null);
    const cwd = await sessionCwdOf(mainTranscriptOf(profile.file, ctx));
    const listing = ex.listingText
      ? listingGroups(
          classifyEntries(splitListing(ex.listingText).entries, this.o.home, cwd ?? undefined),
        )
      : [];
    const sentParts = ex.pieces.filter((p) => p.kind === "message").map((p) => p.payload as string);
    const configHash = hashPiece("message", { system: ex.system, tools: req.tools, sentParts });
    const matches =
      configHash === profile.configHash &&
      ex.pieces.length === profile.pieces.length &&
      ex.pieces.every((p, i) => p.hash === profile.pieces[i]?.hash);
    return { profile, req, ex, listing, sentParts, matches };
  }

  private async measure(plan: Plan, count: CountFn, progress: Progress) {
    const { ledger } = this.o;
    const { profile, req, ex, listing, sentParts } = plan;
    const model = profile.model ?? "";
    const steps: (() => Promise<unknown>)[] = [
      ...ex.pieces.map((p) => () => pieceCost(ledger, count, model, p, req.betas)),
      ...listing.map((g) => () => textCost(ledger, count, model, g.text, req.betas)),
      () =>
        configCost(
          ledger,
          count,
          model,
          { system: ex.system, tools: req.tools, sentParts },
          profile.configHash,
          req.betas,
        ),
    ];
    progress.total = steps.length;
    for (const step of steps) {
      await step();
      progress.done++;
    }
  }
}

function failureReason(e: unknown): string {
  return e instanceof CountFailed ? e.message : "internal error";
}

const ERRNO_CODE = /^[A-Z][A-Z0-9_]{1,31}$/;

function causeOf(e: unknown): string {
  if (!(e instanceof Error)) return "unknown";
  const code = (e as { code?: unknown }).code;
  return typeof code === "string" && ERRNO_CODE.test(code) ? `${e.name} ${code}` : e.name;
}

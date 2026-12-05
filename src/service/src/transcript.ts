import { z } from "zod";
import { bashClass } from "./bash-class";
import type { ToolUseRow, UsageRow } from "./types";

export type LineCtx = {
  sessionId: string;
  agentId: string | null;
  parentSessionId: string | null;
  agentType: string | null;
  spawnDepth: number | null;
};

export type ParseResult =
  | { kind: "usage"; usage: UsageRow; tools: ToolUseRow[]; unknownTools: number }
  | { kind: "skip" }
  | { kind: "unknown"; shape: string };

const SKIP_TYPES = new Set([
  "user",
  "system",
  "summary",
  "attachment",
  "last-prompt",
  "ai-title",
  "permission-mode",
  "mode",
  "atis-latch",
  "file-history-snapshot",
  "file-history-delta",
  "recall-record",
  "cost-state",
  "pr-link",
  "queue-operation",
  "tools-used",
  "api-request",
  "api-request-blob",
  "api-request-shape",
  "fork-context-ref",
  "custom-title",
  "agent-name",
  "relocated",
  "started",
  "result",
  "launched",
  "progress",
  "worktree-state",
  "frame-link",
  "agent-setting",
  "continued-in",
]);

const isThirdPartyModel = (model: unknown): boolean =>
  typeof model === "string" && model !== "<synthetic>" && !model.startsWith("claude-");

const counters = (u: Record<string, unknown> | null | undefined): number[] => {
  if (!u || typeof u !== "object") return [];
  const split = (u.cache_creation ?? {}) as Record<string, unknown>;
  return [
    u.input_tokens,
    u.output_tokens,
    u.cache_read_input_tokens,
    u.cache_creation_input_tokens,
    split.ephemeral_5m_input_tokens,
    split.ephemeral_1h_input_tokens,
  ].filter((n): n is number => typeof n === "number");
};

const isNonBilling = (raw: {
  isApiErrorMessage?: unknown;
  message?: { model?: unknown; usage?: Record<string, unknown> | null };
}): boolean => {
  const u = raw.message?.usage;
  const flagged = raw.isApiErrorMessage === true || raw.message?.model === "<synthetic>";
  if (flagged && !u) return true;
  const c = counters(u);
  return c.length > 0 && c.every((n) => n === 0);
};

const usageSchema = z
  .object({
    input_tokens: z.number().nullish(),
    output_tokens: z.number().nullish(),
    cache_read_input_tokens: z.number().nullish(),
    cache_creation_input_tokens: z.number().nullish(),
    cache_creation: z
      .object({
        ephemeral_5m_input_tokens: z.number().nullish(),
        ephemeral_1h_input_tokens: z.number().nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();

const assistantSchema = z
  .object({
    type: z.literal("assistant"),
    timestamp: z.string(),
    cwd: z.string().nullish(),
    gitBranch: z.string().nullish(),
    requestId: z.string().nullish(),
    message: z
      .object({
        id: z.string(),
        model: z.string().nullish(),
        usage: usageSchema,
        content: z.array(z.object({ type: z.string() }).passthrough()).nullish(),
      })
      .passthrough(),
  })
  .passthrough();

const toolUseSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    input: z.record(z.unknown()).nullish(),
  })
  .passthrough();

export function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, canonical(x)]),
    );
  }
  return v;
}

function hashInput(input: unknown): string | null {
  if (input == null) return null;
  return new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(canonical(input)))
    .digest("hex")
    .slice(0, 16);
}

const unknown = (shape: string): ParseResult => ({ kind: "unknown", shape });

export function parseLine(line: string, ctx: LineCtx): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return unknown("invalid-json");
  }
  if (typeof raw !== "object" || raw === null) return unknown("non-object");
  const type = (raw as { type?: unknown }).type;
  if (typeof type === "string" && SKIP_TYPES.has(type)) return { kind: "skip" };
  if (type !== "assistant") return unknown(`type:${String(type)}`);
  if (isNonBilling(raw as Parameters<typeof isNonBilling>[0])) return { kind: "skip" };
  if (isThirdPartyModel((raw as { message?: { model?: unknown } }).message?.model)) {
    return { kind: "skip" };
  }

  const parsed = assistantSchema.safeParse(raw);
  if (!parsed.success) {
    return unknown(`assistant:${parsed.error.issues.map((i) => i.path.join(".")).join(",")}`);
  }
  const { timestamp, cwd, gitBranch, requestId, message } = parsed.data;
  const u = message.usage;
  if (counters(u).length === 0) return unknown("assistant:usage-without-counters");
  const dedupeKey = `${message.id}|${requestId ?? ""}`;
  const split = u.cache_creation;
  const has5m = typeof split?.ephemeral_5m_input_tokens === "number";
  const has1h = typeof split?.ephemeral_1h_input_tokens === "number";
  const hasSplit = has5m || has1h;

  const usage: UsageRow = {
    source: "transcript",
    dedupeKey,
    ts: timestamp,
    input: u.input_tokens ?? null,
    output: u.output_tokens ?? null,
    cacheWrite5m: hasSplit
      ? (split?.ephemeral_5m_input_tokens ?? 0)
      : (u.cache_creation_input_tokens ?? null),
    cacheWrite1h: hasSplit ? (split?.ephemeral_1h_input_tokens ?? 0) : 0,
    cacheRead: u.cache_read_input_tokens ?? null,
    model: message.model ?? null,
    exact: 1,
    costUsd: null,
    kind: "turn",
    sessionId: ctx.sessionId,
    agentId: ctx.agentId,
    parentSessionId: ctx.parentSessionId,
    agentType: ctx.agentType,
    spawnDepth: ctx.spawnDepth,
    project: cwd ?? null,
    branch: gitBranch ?? null,
    pr: null,
    workKind: null,
    turnIndex: null,
  };

  const tools: ToolUseRow[] = [];
  let unknownTools = 0;
  for (const block of message.content ?? []) {
    if (block.type !== "tool_use") continue;
    const t = toolUseSchema.safeParse(block);
    if (!t.success) {
      unknownTools++;
      continue;
    }
    const command = t.data.input?.command;
    tools.push({
      sessionId: ctx.sessionId,
      toolUseId: t.data.id,
      tool: t.data.name,
      bashClass: t.data.name === "Bash" && typeof command === "string" ? bashClass(command) : null,
      ts: timestamp,
      usageDedupeKey: dedupeKey,
      inputHash: hashInput(t.data.input),
    });
  }
  return { kind: "usage", usage, tools, unknownTools };
}

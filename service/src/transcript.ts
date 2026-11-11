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
  | { kind: "usage"; usage: UsageRow; tools: ToolUseRow[] }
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
]);

const isSyntheticReply = (raw: {
  isApiErrorMessage?: unknown;
  message?: { model?: unknown; usage?: Record<string, unknown> | null };
}): boolean => {
  if (raw.isApiErrorMessage === true || raw.message?.model === "<synthetic>") return true;
  const u = raw.message?.usage;
  return (
    !!u &&
    [
      "input_tokens",
      "output_tokens",
      "cache_read_input_tokens",
      "cache_creation_input_tokens",
    ].every((k) => !u[k])
  );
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
    requestId: z.string(),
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
  if (isSyntheticReply(raw as Parameters<typeof isSyntheticReply>[0])) return { kind: "skip" };

  const parsed = assistantSchema.safeParse(raw);
  if (!parsed.success) {
    return unknown(`assistant:${parsed.error.issues.map((i) => i.path.join(".")).join(",")}`);
  }
  const { timestamp, cwd, gitBranch, requestId, message } = parsed.data;
  const u = message.usage;
  const dedupeKey = `${message.id}|${requestId}`;
  const split = u.cache_creation;

  const usage: UsageRow = {
    source: "transcript",
    dedupeKey,
    ts: timestamp,
    input: u.input_tokens ?? null,
    output: u.output_tokens ?? null,
    cacheWrite5m: split
      ? (split.ephemeral_5m_input_tokens ?? null)
      : (u.cache_creation_input_tokens ?? null),
    cacheWrite1h: split ? (split.ephemeral_1h_input_tokens ?? null) : 0,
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
  for (const block of message.content ?? []) {
    if (block.type !== "tool_use") continue;
    const t = toolUseSchema.safeParse(block);
    if (!t.success) continue;
    const command = t.data.input?.command;
    tools.push({
      sessionId: ctx.sessionId,
      toolUseId: t.data.id,
      tool: t.data.name,
      bashClass: t.data.name === "Bash" && typeof command === "string" ? bashClass(command) : null,
      ts: timestamp,
      usageDedupeKey: dedupeKey,
    });
  }
  return { kind: "usage", usage, tools };
}

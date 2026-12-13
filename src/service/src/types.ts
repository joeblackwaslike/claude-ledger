export type UsageRow = {
  source: string;
  dedupeKey: string;
  ts: string;
  input: number | null;
  output: number | null;
  cacheWrite5m: number | null;
  cacheWrite1h: number | null;
  cacheRead: number | null;
  model: string | null;
  exact: 0 | 1;
  costUsd: number | null;
  kind: "startup" | "turn" | null;
  sessionId: string | null;
  agentId: string | null;
  parentSessionId: string | null;
  agentType: string | null;
  spawnDepth: number | null;
  project: string | null;
  branch: string | null;
  pr: number | null;
  workKind: string | null;
  turnIndex: number | null;
  file?: string | null;
  lineOffset?: number | null;
};

export type MeterRow = {
  ts: string;
  source: "poll" | "statusline";
  window: string;
  utilization: number | null;
  resetsAt: number | null;
  status: string | null;
};

export type ToolUseRow = {
  sessionId: string;
  toolUseId: string;
  tool: string;
  bashClass: string | null;
  ts: string;
  usageDedupeKey: string;
  inputHash: string | null;
};

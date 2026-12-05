export type Group =
  | "Listings"
  | "Tool definitions"
  | "Other context"
  | "Instructions"
  | "Hook output"
  | "System prompt";

export const GROUP_ORDER: Group[] = [
  "Listings",
  "Tool definitions",
  "Other context",
  "Instructions",
  "Hook output",
  "System prompt",
];

export type PieceKind = "system" | "tool" | "message";

export type Piece = { hash: string; kind: PieceKind; group: Group; label: string };

export type PiecePayload = Piece & { payload: string | Record<string, unknown> };

export type ProfileStatus = "ok" | "no-request" | "too-large" | "transcript-missing" | "error";

export type Progress = { done: number; total: number };

export type ListingRowName =
  | "Skill listing"
  | "Command listing"
  | "Agent listing"
  | "Deferred tool list";

export type Breakdown = {
  sessionId: string;
  agentId: string | null;
  status: ProfileStatus;
  model: string | null;
  ts: string | null;
  recorded: number | null;
  counted: number | null;
  groups: { group: Group; tokens: number; rows: { label: string; tokens: number }[] }[];
  listings: {
    rows: { name: ListingRowName; count: number; tokens: number }[];
    bySource: {
      listing: "skill" | "command";
      rows: { source: string; entries: number; tokens: number }[];
    }[];
    header: number;
  } | null;
  framing: number | null;
  notCounted: { tokens: number | null; labels: string[] };
  check: {
    recorded: number | null;
    counted: number | null;
    difference: number | null;
    text: string;
  };
  reason: string | null;
};

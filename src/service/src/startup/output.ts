import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { ctxForPath, mainTranscriptOf, sessionCwdOf } from "../ingest";
import type { Ledger } from "../ledger";
import { matchHooks, pluginHookIndex, readHookRecords } from "./hooks";
import { classifyEntries, type ListingEntry, listingGroups, splitListing } from "./listing";
import {
  hookName,
  listingParts,
  type OutputPart,
  outputLabel,
  splitAgentListing,
  splitHookMessage,
  splitMcpInstructions,
} from "./parts";
import { asLoadedFor, extractPieces } from "./pieces";
import { loadProfile } from "./profile";
import { readHead, rebuildFirstRequest } from "./request";
import type { Group } from "./types";

export type OutputPiece = {
  group: Group;
  label: string;
  hash: string | null;
  text: string;
  stale: boolean;
  listing?: "skill" | "command";
  parts?: OutputPart[];
  hook?: string;
};

const SHARED_HOOK = /^(?:SessionStart|SubagentStart)(?::\w+)? hook additional context:/;

async function userAgentNames(configDir: string): Promise<Set<string>> {
  const names = new Set<string>();
  try {
    for (const f of await readdir(join(configDir, "agents"), { recursive: true }))
      if (f.endsWith(".md") && !f.split("/").some((seg) => seg.startsWith(".")))
        names.add(basename(f, ".md"));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") console.error(`could not read the user agents directory (${code})`);
  }
  return names;
}

const MCP_TOOL_NAME = /mcp__([A-Za-z0-9_-]+?)__[A-Za-z0-9_-]+/g;

function knownMcpServers(
  pieces: { group: string; label: string; payload: unknown }[],
): Set<string> {
  const known = new Set<string>();
  for (const p of pieces) {
    const names =
      p.group === "Tool definitions"
        ? [p.label]
        : p.label === "Deferred tool list"
          ? (String(p.payload).match(MCP_TOOL_NAME) ?? [])
          : [];
    for (const name of names) {
      const server = /^mcp__([A-Za-z0-9_-]+?)__/.exec(name)?.[1];
      if (!server) continue;
      known.add(server);
      known.add(server.replace(/^plugin_[^_]+_/, ""));
    }
  }
  return known;
}

export type OutputResult =
  | { pieces: OutputPiece[] }
  | { reason: "transcript-missing" | "no-request" | "unknown-session" };

function entriesOf(entries: ListingEntry[], kind: string, source: string): ListingEntry[] {
  return entries.filter((e) => e.kind === kind && e.source === source);
}

/** Rebuilds a session's counted startup pieces from its transcript, in send order, with their text; held-back sections are never included and nothing is stored. Each skill or command source also gets a hashless `Listings` row labelled with its source, right after the skill listing. The agent listing, MCP instructions and shared hook message carry named `parts`; other matched hook pieces carry a `hook` name. User agents are the `*.md` base names under `<configDir>/agents`. A piece is `stale` when its hash is not in the stored profile. */
export async function startupOutput(
  ledger: Ledger,
  sessionId: string,
  agentId: string | null,
  home: string,
  configDir: string,
): Promise<OutputResult> {
  const profile = loadProfile(ledger, sessionId, agentId);
  if (!profile) return { reason: "unknown-session" };
  if (!profile.file || !existsSync(profile.file)) return { reason: "transcript-missing" };
  const req = rebuildFirstRequest(await readHead(profile.file));
  if (!req) return { reason: "no-request" };
  const ctx = ctxForPath(profile.file);
  const ex = extractPieces(req, asLoadedFor(home), ctx.agentId !== null);
  const known = new Set(profile.pieces.map((p) => p.hash));
  const cwd = await sessionCwdOf(mainTranscriptOf(profile.file, ctx));
  const hasHooks = ex.pieces.some((p) => p.group === "Hook output");
  const [records, hookIndex] = hasHooks
    ? await Promise.all([
        readHookRecords(profile.file, ctx.agentId !== null),
        pluginHookIndex(configDir),
      ])
    : [[], new Map<string, string>()];
  const userAgents = ex.pieces.some((p) => p.label === "Agent listing")
    ? await userAgentNames(configDir)
    : new Set<string>();
  const servers = knownMcpServers(ex.pieces);
  const pieces: OutputPiece[] = [];
  for (const p of ex.pieces) {
    const text = p.kind === "tool" ? JSON.stringify(p.payload, null, 2) : String(p.payload);
    const piece: OutputPiece = {
      group: p.group,
      label: p.label,
      hash: p.hash,
      text,
      stale: !known.has(p.hash),
    };
    if (p.label === "Agent listing") piece.parts = splitAgentListing(text, userAgents);
    else if (p.label === "MCP server instructions" && /^## /m.test(text))
      piece.parts = splitMcpInstructions(text, servers);
    else if (p.group === "Hook output" && SHARED_HOOK.test(text))
      piece.parts = splitHookMessage(text, records, hookIndex);
    pieces.push(piece);
    if (p.label === "Skill listing" && ex.listingText !== null) {
      const entries = classifyEntries(splitListing(ex.listingText).entries, home, cwd ?? undefined);
      for (const g of listingGroups(entries))
        pieces.push({
          group: "Listings",
          label: g.source,
          hash: null,
          text: g.text,
          stale: false,
          listing: g.listing,
          parts: listingParts(entriesOf(entries, g.listing, g.source)),
        });
    }
  }
  const matched = matchHooks(pieces, records);
  for (const piece of pieces) {
    if (piece.group !== "Hook output" || piece.parts) continue;
    const record = matched.get(piece.label);
    const name = record ? hookName(record, hookIndex) : outputLabel(piece.text);
    if (name) piece.hook = name;
  }
  return { pieces };
}

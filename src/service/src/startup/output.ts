import { existsSync } from "node:fs";
import { ctxForPath, mainTranscriptOf, sessionCwdOf } from "../ingest";
import type { Ledger } from "../ledger";
import { classifyEntries, listingGroups, splitListing } from "./listing";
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
};

export type OutputResult =
  | { pieces: OutputPiece[] }
  | { reason: "transcript-missing" | "no-request" | "unknown-session" };

/** Rebuilds a session's counted startup pieces from its transcript, in send order, with their text; held-back sections are never included and nothing is stored. Each skill or command source also gets a hashless `Listings` row labelled with its source, right after the skill listing. A piece is `stale` when its hash is not in the stored profile. */
export async function startupOutput(
  ledger: Ledger,
  sessionId: string,
  agentId: string | null,
  home: string,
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
  const pieces: OutputPiece[] = [];
  for (const p of ex.pieces) {
    pieces.push({
      group: p.group,
      label: p.label,
      hash: p.hash,
      text: p.kind === "tool" ? JSON.stringify(p.payload, null, 2) : String(p.payload),
      stale: !known.has(p.hash),
    });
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
        });
    }
  }
  return { pieces };
}

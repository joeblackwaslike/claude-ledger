import { lstatSync, readdirSync, realpathSync, type Stats } from "node:fs";
import { canonical } from "../transcript";
import type { FirstRequest } from "./request";
import type { Group, PieceKind, PiecePayload } from "./types";

const PART_STARTS =
  "SessionStart|SubagentStart|UserPromptSubmit|<system-reminder>|The following (?:skills|deferred|MCP)|Available agent types|Contents of /|# MCP Server|When you launch multiple|You have been invoked";

export const SPLIT = new RegExp(`\\n(?=${PART_STARTS})`);
const PART_START_LINE = new RegExp(`^(?:${PART_STARTS})`);

const HOOKS: [RegExp, string][] = [
  [/ADHD MODE/, "i-have-adhd"],
  [/PONYTAIL/, "ponytail"],
  [/bd prime/, "bd prime"],
  [/EXTREMELY_IMPORTANT|superpowers/, "superpowers"],
  [/persisted-output|lessons-learned/, "lessons-learned"],
  [/TS5023|tsc/, "tsc check (erroring)"],
];

const OTHER: [RegExp, string][] = [
  [/^The following MCP servers have provided instructions/, "MCP server instructions"],
  [/^# MCP Server/, "MCP server instructions"],
  [
    /^The following MCP servers?\b[^\n]{0,80}failed to connect/,
    "MCP servers that failed to connect",
  ],
  [/^The following MCP servers?\b[^\n]{0,80}require authentication/, "MCP servers needing sign-in"],
  [/^When you launch multiple agents/, "Parallel-agents note"],
];

const HOOK_HEAD_CHARS = 240;
const MIN_PROMPT_CHARS = 12;
const ANNOTATED_HEADER = /^Contents of (.+) \([^()\n]*\):\s*$/;

export type Classified = { group: Group; label: string } | { held: string };

const REMINDER_TAG = "<system-reminder>";
const REMINDER_END = "</system-reminder>";
const REMINDER_OPEN = /^\s*<system-reminder>\s*/;
const REMINDER_CLOSE = /\s*<\/system-reminder>\s*$/;

function unwrap(part: string): string {
  return part.replace(REMINDER_OPEN, "").replace(REMINDER_CLOSE, "");
}

function splitParts(text: string): string[] {
  return text
    .split(SPLIT)
    .map(unwrap)
    .filter((part) => part !== "");
}

/** Sorts one split part of a user message into a labelled group, or names the held-back category it belongs to. */
export function classifyPart(
  text: string,
  asLoaded: (p: string) => string,
  subagent: boolean,
): Classified {
  const n = unwrap(text).trim();
  if (/^The following skills are available/.test(n))
    return { group: "Listings", label: "Skill listing" };
  if (/^Available agent types/.test(n)) return { group: "Listings", label: "Agent listing" };
  if (/^The following deferred/.test(n)) return { group: "Listings", label: "Deferred tool list" };
  const hook = /^(SessionStart|SubagentStart)/.exec(n);
  if (hook) {
    const head = n.slice(0, HOOK_HEAD_CHARS);
    const label = HOOKS.find(([re]) => re.test(head))?.[1] ?? "other hook";
    return { group: "Hook output", label: `${label} (${hook[1]})` };
  }
  const header = n.split("\n", 1)[0] ?? "";
  const contents = ANNOTATED_HEADER.exec(header) ?? /^Contents of (\S+)/.exec(header);
  if (contents?.[1]) return { group: "Instructions", label: asLoaded(contents[1]) };
  if (/^Codebase and user instructions are shown below/.test(n))
    return { group: "Instructions", label: "Instructions wrapper" };
  if (/^You have been invoked/.test(n)) return { held: "Environment" };
  if (/^As you answer the user's questions/.test(n)) return { held: "Git status and user context" };
  const other = OTHER.find(([re]) => re.test(n));
  if (other) return { group: "Other context", label: other[1] };
  return { held: subagent ? "Subagent task" : "Your prompt" };
}

/** Hashes a piece as sha256 hex of its kind and canonical JSON payload, so equal blocks hash equally across sessions. */
export function hashPiece(kind: PieceKind, payload: string | object): string {
  return new Bun.CryptoHasher("sha256")
    .update(`${kind}\0${JSON.stringify(canonical(payload))}`)
    .digest("hex");
}

export type Extracted = {
  pieces: PiecePayload[];
  system: { type: "text"; text: string }[];
  heldBack: string[];
  listingText: string | null;
  agentText: string | null;
  deferredText: string | null;
};

const ENVIRONMENT_HEADING = /^# Environment\s*$/;
const GIT_HEADING = /^(?:#+ *)?git ?status\b/i;
const TOP_HEADING = /^# /;

function stripSystemSections(text: string): { text: string; held: string[] } {
  const kept: string[] = [];
  const held: string[] = [];
  let skipping = false;
  for (const line of text.split("\n")) {
    const env = ENVIRONMENT_HEADING.test(line);
    const git = GIT_HEADING.test(line);
    if (env || git) {
      skipping = true;
      held.push(env ? "Environment" : "Git status and user context");
    } else if (skipping && (TOP_HEADING.test(line) || PART_START_LINE.test(line))) skipping = false;
    if (!skipping) kept.push(line);
  }
  return { text: kept.join("\n"), held };
}

function prefixIsPrompt(text: string, cut: number, prompts: string[]): boolean {
  const prefix = text.slice(0, cut).trim();
  return prompts.some((p) => {
    if (p.includes(prefix)) return true;
    if (p.length < MIN_PROMPT_CHARS && p !== text.trim()) return false;
    const at = text.indexOf(p);
    return at !== -1 && at < cut;
  });
}

function piece(
  kind: PieceKind,
  group: Group,
  label: string,
  payload: string | Record<string, unknown>,
): PiecePayload {
  return { hash: hashPiece(kind, payload), kind, group, label, payload };
}

/** Splits a rebuilt first request into classified, hashed pieces plus the names of everything held back from counting. A user-role block must start with a reminder tag; its prefix up to the first closing tag counts as configuration only when the transcript recorded the user's own prompt (`req.prompts`) and no recorded prompt starts inside that prefix or contains it, and any text after the prefix is held back as the prompt. Otherwise, and with no recorded prompt, the whole block is held back. System-role messages are trusted apart from their environment and git status sections. */
export function extractPieces(
  req: FirstRequest,
  asLoaded: (p: string) => string,
  subagent = false,
): Extracted {
  const pieces: PiecePayload[] = [];
  const heldBack: string[] = [];
  const found: Record<"listingText" | "agentText" | "deferredText", string | null> = {
    listingText: null,
    agentText: null,
    deferredText: null,
  };
  const promptName = subagent ? "Subagent task" : "Your prompt";
  const prompts = (req.prompts ?? []).map((p) => p.trim()).filter((p) => p !== "");
  const hold = (name: string) => {
    const once = name === "Environment" || name === "Git status and user context";
    if (!(once && heldBack.includes(name))) heldBack.push(name);
  };
  const system: Extracted["system"] = [];
  for (const [i, b] of req.system.entries()) {
    const stripped = stripSystemSections(b.text);
    for (const name of stripped.held) hold(name);
    if (stripped.text.trim() === "") continue;
    system.push({ type: "text", text: stripped.text });
    pieces.push(piece("system", "System prompt", `System prompt · block ${i}`, stripped.text));
  }
  for (const t of req.tools) pieces.push(piece("tool", "Tool definitions", String(t.name), t));
  const firstReply = req.messages.findIndex((m) => m.role === "assistant");
  const leading = firstReply === -1 ? req.messages : req.messages.slice(0, firstReply);
  const blocks = leading.flatMap((m) => m.content.map((block) => ({ role: m.role, block })));
  for (const { role, block } of blocks) {
    if (typeof block.text !== "string") continue;
    let candidate = block.text;
    if (role === "user") {
      const end = block.text.startsWith(REMINDER_TAG) ? block.text.indexOf(REMINDER_END) : -1;
      const cut = end === -1 ? 0 : end + REMINDER_END.length;
      if (prompts.length === 0 || cut === 0 || prefixIsPrompt(block.text, cut, prompts)) {
        if (!heldBack.includes(promptName)) hold(promptName);
        continue;
      }
      candidate = block.text.slice(0, cut);
      if (block.text.slice(cut).trim() !== "") hold(promptName);
    } else {
      const stripped = stripSystemSections(block.text);
      for (const name of stripped.held) hold(name);
      candidate = stripped.text;
    }
    for (const part of splitParts(candidate)) {
      const c = classifyPart(part, asLoaded, subagent);
      if ("held" in c) {
        hold(c.held);
        continue;
      }
      pieces.push(piece("message", c.group, c.label, part));
      if (c.label === "Skill listing") found.listingText = part;
      if (c.label === "Agent listing") found.agentText = part;
      if (c.label === "Deferred tool list") found.deferredText = part;
    }
  }
  const inherited = firstReply === -1 ? 0 : req.messages.length - firstReply;
  if (inherited > 0) heldBack.push(`Inherited messages (${inherited})`);
  return { pieces, system, heldBack, ...found };
}

/** Lists `[target, linkPath]` for symlinked instruction files under `home/.claude`, longest target first. */
export function userLinks(home: string): [target: string, linkPath: string][] {
  const links: [string, string][] = [];
  const add = (p: string) => {
    try {
      links.push([realpathSync(p), p]);
    } catch {}
  };
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const p = `${dir}/${name}`;
      let st: Stats;
      try {
        st = lstatSync(p);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) add(p);
      else if (st.isDirectory() && depth > 0) walk(p, depth - 1);
    }
  };
  for (const f of ["CLAUDE.md", "AGENTS.md"]) {
    const p = `${home}/.claude/${f}`;
    try {
      if (lstatSync(p).isSymbolicLink()) add(p);
    } catch {}
  }
  walk(`${home}/.claude/rules`, 3);
  return links.sort((a, b) => b[0].length - a[0].length);
}

/** Returns a function that maps a loaded file path to the path Claude Code was given, with `~` for the home prefix. */
export function asLoadedFor(home: string): (p: string) => string {
  const links = userLinks(home);
  return (s) => {
    const hit = links.find(([target]) => s === target || s.startsWith(`${target}/`));
    const loaded = hit ? hit[1] + s.slice(hit[0].length) : s;
    return loaded === home || loaded.startsWith(`${home}/`)
      ? `~${loaded.slice(home.length)}`
      : loaded;
  };
}

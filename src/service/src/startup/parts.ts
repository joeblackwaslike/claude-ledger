import { type HookRecord, type PluginHookIndex, pluginOfHook } from "./hooks";
import type { ListingEntry } from "./listing";

export type OutputPart = { name: string; source: string; text: string; lead?: boolean };

const BUILT_IN = "built into Claude Code";
const MCP_HEADER = "MCP instructions header";
const USER_AGENTS = "your agents · ~/.claude/agents";

const toolSafe = (raw: string) => raw.replace(/[^A-Za-z0-9_-]/g, "_");

function startsServer(line: string, known: ReadonlySet<string> | undefined): boolean {
  if (!line.startsWith("## ")) return false;
  if (!known || known.size === 0) return true;
  const heading = line.slice(3).trim();
  const m = /^plugin:([^:]+):(.+)$/.exec(heading);
  const server = m ? (m[2] ?? heading) : heading;
  return (
    known.has(toolSafe(server)) || (m !== null && known.has(toolSafe(`plugin_${m[1]}_${server}`)))
  );
}

/** Splits MCP server instructions into one part per server section. A `## ` line starts a section, or, when `knownServers` is non-empty, only when its server name (plugin prefix removed) normalized like MCP tool names is in that set, so a server's own `## ` subheadings stay inside its part. */
export function splitMcpInstructions(
  text: string,
  knownServers?: ReadonlySet<string>,
): OutputPart[] {
  const sections: string[] = [];
  for (const line of text.split("\n")) {
    if (startsServer(line, knownServers) || sections.length === 0) sections.push(line);
    else sections[sections.length - 1] += `\n${line}`;
  }
  const parts: OutputPart[] = [];
  for (const section of sections) {
    const body = section.trim();
    if (!body) continue;
    if (!body.startsWith("## ")) {
      parts.push({ name: MCP_HEADER, source: "MCP server instructions", text: body });
      continue;
    }
    const heading = (body.split("\n")[0] ?? "").slice(3).trim();
    parts.push({
      name: "Server instructions",
      source: heading.replace(/^plugin:[^:]+:/, "") || "unknown server",
      text: body,
      lead: true,
    });
  }
  return parts;
}

/** Splits the agent listing into one part per `- ` entry, joining continuation lines and dropping the header line. */
export function splitAgentListing(text: string, userAgents: ReadonlySet<string>): OutputPart[] {
  const entries: string[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("- ")) entries.push(line);
    else if (entries.length > 0) entries[entries.length - 1] += `\n${line}`;
  }
  return entries.map((entry) => {
    const text = entry.trimEnd();
    const name = (text.slice(2).split(": ")[0] ?? "").trim();
    const colon = name.indexOf(":");
    const source =
      colon > 0
        ? `plugin · ${name.slice(0, colon)}`
        : userAgents.has(name)
          ? USER_AGENTS
          : BUILT_IN;
    return { name, source, text };
  });
}

function listingName(text: string): string {
  const first = text.split("\n")[0] ?? "";
  if (!first.startsWith("- ")) return "";
  const rest = first.slice(2);
  const cut = rest.indexOf(": ");
  return (cut < 0 ? rest : rest.slice(0, cut)).trim();
}

/** Maps skill and command listing entries to output parts, each named from the text before the first `: ` of its first line. */
export function listingParts(entries: ListingEntry[]): OutputPart[] {
  return entries.map((e) => ({
    name: listingName(e.text) || e.name,
    source: e.source,
    text: e.text,
  }));
}

const SHARED_HOOK_SOURCE = "shared hook message";
const UNRECOGNIZED_HOOK = "unrecognized hook";

const PATH_START = /^(?:\/|\.\/|\.\.\/|~\/|\$[\w{])/;

function scriptPath(token: string): string | null {
  const bare = token.replace(/^["']/, "").replace(/["']$/, "");
  const ok = PATH_START.test(bare) && !/[=?:]/.test(bare.replace(/\$\{[^}]*\}/g, ""));
  const bareVar = bare.startsWith("$") && !bare.includes("/");
  return ok && !bareVar && !bare.startsWith("//") ? bare : null;
}

const INTERPRETERS = new Set([
  "bash",
  "sh",
  "zsh",
  "node",
  "bun",
  "python",
  "python3",
  "deno",
  "ruby",
  "perl",
]);

function scriptToken(command: string): string | null {
  const tokens = command.split(/\s+/).filter(Boolean);
  let i = 0;
  if (INTERPRETERS.has(tokens[0] ?? "")) {
    i = 1;
    while (tokens[i]?.startsWith("-")) i++;
  }
  const token = tokens[i];
  return token === undefined ? null : scriptPath(token);
}

const NAME_MAX = 40;

function capName(name: string): string {
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX)}…` : name;
}

function contentLabel(content: string): string {
  const first = content.split("\n").find((l) => l.trim()) ?? "";
  const tag = /^\s*<([A-Za-z][\w:.-]*)/.exec(first);
  if (tag) return tag[1] ?? "";
  const plain = first
    .trim()
    .replace(/^[#>\- ]+/, "")
    .replaceAll(/\*\*|`/g, "")
    .replace(/^\*+|\*+$/g, "")
    .trim();
  return capName(plain);
}

const HOOK_PREFIX = /^\S+ hook (?:success|additional context):\s*/;

/** Names a hook piece that no session-log record matched, from the first line of its own text after the `<event> hook success:` prefix; undefined when nothing is left. */
export function outputLabel(text: string): string | undefined {
  return contentLabel(text.replace(HOOK_PREFIX, "")) || undefined;
}

/** Names a hook after its plugin without the marketplace, else the base name of the command's script (its first token, or the first one after a leading interpreter and its flags) without directories or extension, capped at 40 characters, else a label from the first non-blank line of its output (an XML-ish tag name, or the line stripped of markdown markers and cut to 40 characters), else the record's own hook name. The command is read only to derive the name and never returned whole. */
export function hookName(record: HookRecord, index: PluginHookIndex): string {
  const plugin = pluginOfHook(index, record);
  if (plugin) return plugin.split("@")[0] ?? plugin;
  const base = scriptToken(record.command)
    ?.split("/")
    .pop()
    ?.replace(/\.[^.]*$/, "");
  return capName(base ?? "") || contentLabel(record.content) || record.hookName;
}

/** Splits the shared hook message into one part per `additional_context` hook record, found in record order by trimmed content. Text between and after matches becomes an `unrecognized hook` part, and a record whose content is not found is skipped. */
export function splitHookMessage(
  text: string,
  records: HookRecord[],
  index: PluginHookIndex,
): OutputPart[] {
  const parts: OutputPart[] = [];
  const push = (name: string, body: string) => {
    const trimmed = body.trim();
    if (trimmed) parts.push({ name, source: SHARED_HOOK_SOURCE, text: trimmed });
  };
  const rest = text.replace(/^\S+ hook additional context:\s*/, "");
  let cursor = 0;
  for (const record of records) {
    if (record.kind !== "additional_context") continue;
    const content = record.content.trim();
    if (!content) continue;
    const at = rest.indexOf(content, cursor);
    if (at < 0) continue;
    push(UNRECOGNIZED_HOOK, rest.slice(cursor, at));
    push(hookName(record, index), content);
    cursor = at + content.length;
  }
  push(UNRECOGNIZED_HOOK, rest.slice(cursor));
  return parts;
}

import { readFileSync, existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { readToken } from "/Users/joe/github/joeblackwaslike/agent-harness/ops/quota-ledger/src/token.ts";

const file = process.argv[2];
const j = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const req = lines.find((l) => l.type === "api-request");
const shape = j(lines.find((l) => l.type === "api-request-shape" && l.shapeHash === req.shapeHash).shape);
const blobs = new Map(lines.filter((l) => l.type === "api-request-blob").map((l) => [l.hash, j(l.message)]));
const model = j(req.params).model;
const messages = [...(shape.messages ?? []), ...(j(req.tail) as string[]).map((h) => blobs.get(h))];

const texts: string[] = messages.flatMap((m: { content: { text?: string }[] }) => m.content.map((c) => c.text ?? ""));
const host = texts.find((t) => t.includes("The following skills are available for use with the Skill tool"))!;
const start = host.indexOf("The following skills are available");
const rest = host.slice(start);
const endIdx = rest.search(/\n(?=SessionStart|SubagentStart|UserPromptSubmit|<system-reminder>|The following (?:deferred|MCP)|Available agent types|Contents of \/|# MCP Server|When you launch multiple|You have been invoked)/);
const listing = endIdx > 0 ? rest.slice(0, endIdx) : rest;

const entries: string[] = [];
for (const line of listing.split("\n").slice(1)) {
  if (/^- [\w:.@/-]+(: |$)/.test(line)) entries.push(line);
  else if (entries.length && line.trim()) entries[entries.length - 1] += "\n" + line;
}

const H = homedir();
const resolve = (p: string) => (existsSync(p) ? realpathSync(p) : "");
function source(entry: string): string {
  const m = /^- ([^\s]+?)(?::\s|$)/.exec(entry.split("\n")[0]);
  const name = m ? m[1] : entry.slice(2, 40);
  const hasDesc = /^- [^\s]+?: \S/.test(entry);
  if (name.includes(":")) return `plugin · ${name.split(":")[0]}`;
  const sk = resolve(`${H}/.claude/skills/${name}`);
  const cmd = resolve(`${H}/.claude/commands/${name}.md`);
  if (sk.includes("/skills/ecc/")) return hasDesc ? "ECC skills (with descriptions)" : "ECC skills (names only)";
  if (sk.includes("/skills/harness/")) return "agent-harness skills";
  if (sk) return "your skills (~/.claude/skills)";
  if (cmd.includes("/commands/ecc/")) return "ECC commands";
  if (cmd) return "your commands (~/.claude/commands)";
  return "built into Claude Code";
}

const groups = new Map<string, string[]>();
for (const e of entries) {
  const g = source(e);
  groups.set(g, [...(groups.get(g) ?? []), e]);
}

const token = readToken();
async function count(text: string): Promise<number> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "anthropic-version": "2023-06-01", "anthropic-beta": "oauth-2025-04-20", "content-type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: text }] }),
    });
    if (res.status === 429) { await Bun.sleep(2000 * ((attempt % 5) + 1)); continue; }
    const out = await res.json();
    if (!res.ok) throw new Error(`count_tokens ${res.status}: ${JSON.stringify(out).slice(0, 300)}`);
    return out.input_tokens;
  }
  throw new Error("rate limited");
}

const base = await count("x");
const out: { group: string; entries: number; tokens: number }[] = [];
for (const [g, es] of groups) out.push({ group: g, entries: es.length, tokens: (await count("x\n" + es.join("\n"))) - base });
out.sort((a, b) => b.tokens - a.tokens);
console.log(JSON.stringify({ file, entries: entries.length, listing_tokens: (await count("x\n" + listing)) - base, groups: out }, null, 1));

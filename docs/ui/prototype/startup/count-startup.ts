import { readFileSync } from "node:fs";
import { readToken } from "/Users/joe/github/joeblackwaslike/agent-harness/ops/quota-ledger/src/token.ts";

const file = process.argv[2];
const j = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const req = lines.find((l) => l.type === "api-request");
const shape = j(lines.find((l) => l.type === "api-request-shape" && l.shapeHash === req.shapeHash).shape);
const blobs = new Map(lines.filter((l) => l.type === "api-request-blob").map((l) => [l.hash, j(l.message)]));
const params = j(req.params);
const tail = (j(req.tail) as string[]).map((h) => blobs.get(h));
const firstUsage = lines.find((l) => l.type === "assistant" && l.message?.usage)?.message.usage;

const token = readToken();
if (!token) throw new Error("no oauth token in Keychain item quota-ledger-oauth");
let betaList: string[] = [...new Set(["oauth-2025-04-20", ...(params.betas ?? [])])];
const dropped: string[] = [];

const strippedFields = new Set<string>();
const stripFields = <T>(v: T): T =>
  JSON.parse(JSON.stringify(v, (k, val) => (strippedFields.has(k) ? undefined : val)));

async function count(input: object): Promise<number> {
  let body = stripFields(input);
  for (let attempt = 0; attempt < 30; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": betaList.join(","),
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (res.status === 429) { await Bun.sleep(2000 * ((attempt % 5) + 1)); continue; }
    const out = await res.json();
    const extra = /^([\w.]+): Extra inputs are not permitted/.exec(out?.error?.message ?? "");
    if (res.status === 400 && extra) {
      const field = extra[1].split(".").at(-1)!;
      strippedFields.add(field);
      body = stripFields(body);
      continue;
    }
    const bad = /Unexpected value\(s\) `([^`]+)`/.exec(out?.error?.message ?? "");
    if (res.status === 400 && bad) {
      const names = bad[1].split(/`?,\s*`?/);
      dropped.push(...names);
      betaList = betaList.filter((b) => !names.includes(b));
      continue;
    }
    if (!res.ok) throw new Error(`count_tokens ${res.status}: ${JSON.stringify(out).slice(0, 400)}`);
    return out.input_tokens;
  }
  throw new Error("count_tokens: rate limited 5 times");
}

const messages = [...(shape.messages ?? []), ...tail];
const base = { model: params.model, system: shape.system, tools: shape.tools, messages, ...(params.thinking ? { thinking: params.thinking } : {}) };
const full = await count(base);

const SPLIT = /\n(?=SessionStart|UserPromptSubmit|<system-reminder>|The following (?:skills|deferred|MCP)|Available agent types|Contents of \/|# MCP Server|When you launch multiple|You have been invoked)/;
const rows: { group: string; name: string; tokens: number }[] = [];

for (let i = 0; i < base.system.length; i++) {
  const system = base.system.filter((_: unknown, k: number) => k !== i);
  rows.push({ group: "System prompt", name: `block ${i}: ${base.system[i].text.slice(0, 60).replace(/\n/g, " ")}`, tokens: full - (await count({ ...base, system })) });
}
for (const t of base.tools) {
  const tools = base.tools.filter((x: { name: string }) => x.name !== t.name);
  rows.push({ group: "Tool definitions", name: t.name, tokens: full - (await count({ ...base, tools })) });
}
for (let m = 0; m < messages.length; m++) {
  for (let b = 0; b < messages[m].content.length; b++) {
    const text: string | undefined = messages[m].content[b].text;
    if (typeof text !== "string") continue;
    const parts = text.split(SPLIT);
    for (let p = 0; p < parts.length; p++) {
      const kept = parts.filter((_, k) => k !== p).join("\n");
      const msgs = structuredClone(messages);
      msgs[m].content[b].text = kept || " ";
      rows.push({ group: `${messages[m].role} message`, name: parts[p].slice(0, 240).replace(/\n/g, " "), tokens: full - (await count({ ...base, messages: msgs })) });
    }
  }
}

const itemized = rows.reduce((s, r) => s + r.tokens, 0);
console.log(JSON.stringify({ file, model: params.model, reported_usage: firstUsage && { cache_write: firstUsage.cache_creation_input_tokens, cache_read: firstUsage.cache_read_input_tokens, input: firstUsage.input_tokens }, dropped_betas: dropped, stripped_fields: [...strippedFields],count_tokens_full: full, itemized, framing: full - itemized, rows }, null, 1));

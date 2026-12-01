import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [ROOT, timelinePath, outPath, fullList = ""] = process.argv.slice(2);
const FULL_OUT = new Set(fullList.split(",").filter(Boolean));
const ANSI = /\u001b\[[0-9;?]*[ -\/]*[@-~]/g;
const resultText = (c: any): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => (b?.type === "text" ? b.text : b?.type === "image" ? "[image]" : "")).join("\n") : "");
const T = JSON.parse(readFileSync(timelinePath, "utf8"));
const ROOT_DIRS = readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(ROOT, e.name));
const PD = (sid: string) => ROOT_DIRS.find((d) => { try { return readdirSync(d).some((f) => f.startsWith(sid) && f.endsWith(".jsonl")); } catch { return false; } }) ?? "";
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const clipMsg = (s: string) => (s.length > 60000 ? `${s.slice(0, 60000)}\n\n*[Cut to the first 60,000 characters in this preview]*` : s);
const textOf = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b: any) => b?.type === "text").map((b: any) => b.text).join("\n") : "");
const lines = (f: string) => readFileSync(f, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

function toolSummary(name: string, input: any): string {
  if (!input || typeof input !== "object") return "";
  const pick = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.query ?? input.url ?? input.description ?? input.prompt ?? input.libraryName ?? input.skill ?? Object.values(input).find((v) => typeof v === "string") ?? "";
  return clip(String(pick).replace(/\s+/g, " "), name === "Bash" ? 220 : 160);
}

type Step = { k: "r" | "m" | "i" | "s"; t: number; tok: { in: number; out: number; cw: number; cr: number }; text: string; tools: { n: string; s: string; id: string; full?: string; err?: boolean }[] };
const fullInput = (name: string, input: any) => (name === "Bash" && input?.command ? clip(String(input.command), 2000) : undefined);
function digest(file: string) {
  const ents = lines(file);
  const firstUser = ents.find((e) => e.type === "user" && e.parentUuid == null);
  const steps: Step[] = [];
  const results = new Map<string, { err: boolean; size: number; text: string }>();
  for (const e of ents) {
    if (e.type === "user" && Array.isArray(e.message?.content)) for (const b of e.message.content) if (b?.type === "tool_result") { const text = resultText(b.content).replace(ANSI, ""); results.set(b.tool_use_id, { err: !!b.is_error, size: text.length, text }); }
  }
  const seen = new Set<string>();
  for (const e of ents) {
    if (e.type === "user" && e !== firstUser) {
      const t = textOf(e.message?.content).trim();
      const isSkill = /^Base directory for this skill: /.test(t), isCoord = e.origin?.kind === "coordinator";
      if (t && (isSkill || isCoord || !e.isMeta) && !Array.isArray(e.message?.content?.find?.((b) => b?.type === "tool_result"))) {
        const skill = t.match(/^Base directory for this skill: .*\/([^/\n]+)\n/);
        steps.push(skill ? { k: "s", t: Date.parse(e.timestamp), tok: { in: 0, out: 0, cw: 0, cr: 0 }, text: skill[1], tools: [] }
          : { k: "i", t: Date.parse(e.timestamp), tok: { in: 0, out: 0, cw: 0, cr: 0 }, text: clipMsg(t.replace(/^The coordinator sent a message while you were working:\n/, "")), tools: [] });
      }
      continue;
    }
    if (e.type !== "assistant" || !e.message) continue;
    const key = e.message.id ?? e.uuid;
    const u = e.message.usage ?? {};
    const tools = (e.message.content ?? []).filter((b: any) => b?.type === "tool_use").map((b: any) => ({ n: b.name, s: toolSummary(b.name, b.input), id: b.id, full: fullInput(b.name, b.input), err: results.get(b.id)?.err || undefined }));
    const text = clipMsg(textOf(e.message.content).trim());
    const prev = seen.has(key) ? [...steps].reverse().find((x) => x.k === "r" || x.k === "m") : undefined;
    if (prev) { prev.tools.push(...tools); if (text && !prev.text) prev.text = text; prev.k = prev.tools.length ? "r" : "m"; continue; }
    seen.add(key);
    steps.push({ k: tools.length ? "r" : "m", t: Date.parse(e.timestamp), tok: { in: u.input_tokens ?? 0, out: u.output_tokens ?? 0, cw: u.cache_creation_input_tokens ?? 0, cr: u.cache_read_input_tokens ?? 0 }, text, tools });
  }
  steps.forEach((x) => { if (x.k === "m" && !x.text) x.k = "r"; });
  const lastText = [...steps].reverse().find((s) => s.k === "m" && s.text)?.text ?? "";
  const toolIds = steps.flatMap((s) => s.tools.map((t) => t.id));
  return { results, prompt: clipMsg(textOf(firstUser?.message?.content).trim()), steps, result: lastText, toolIds, errors: [...results.values()].filter((r) => r.err).length };
}

function pack(d: ReturnType<typeof digest>, keep: boolean, agOf?: Map<string, string>) {
  for (const st of d.steps) for (const tl of st.tools) { if (agOf?.has(tl.id)) (tl as any).ag = agOf.get(tl.id); const r = d.results.get(tl.id); if (!r) continue; (tl as any).ol = r.text ? r.text.split("\n").length : 0; (tl as any).oc = r.size; if (keep) { (tl as any).o = r.text; const saved = r.text.startsWith("<persisted-output>") ? r.text.match(/Full output saved to: (\S+)/)?.[1] : undefined; if (saved && existsSync(saved)) (tl as any).saved = readFileSync(saved, "utf8").slice(0, 2_000_000); } }
  return d.steps.filter((x) => x.k !== "r" || x.tools.length || x.text).map(({ k, t, tok, text, tools }) => ({ k, t, tok, text: k === "r" ? clip(text, 1500) : text, tools: tools.map(({ n, s, full, err, ol, oc, o, saved, ag }: any) => ({ n, s, ...(full && full !== s ? { full } : {}), ...(err ? { err } : {}), ...(ol != null ? { ol, oc } : {}), ...(o != null ? { o } : {}), ...(saved ? { saved } : {}), ...(ag ? { ag } : {}) })) }));
}
const out: Record<string, any> = {};
for (const s of T.sessions) {
  const projDir = PD(s.id), dirs = projDir ? readdirSync(projDir) : [];
  s.dir = projDir.split("/").pop() ?? "";
  const dir = dirs.find((d) => d.startsWith(s.id) && !d.endsWith(".jsonl"));
  const mainFile = dirs.find((d) => d.startsWith(s.id) && d.endsWith(".jsonl"));
  const owner = new Map<string, string>();
  if (mainFile) for (const e of lines(join(projDir, mainFile))) if (e.type === "assistant") for (const b of e.message?.content ?? []) if (b?.type === "tool_use") owner.set(b.id, "main");
  const subDir = dir ? join(projDir, dir, "subagents") : "";
  const agents: Record<string, any> = {};
  if (subDir && existsSync(subDir)) {
    for (const f of readdirSync(subDir).filter((f) => f.endsWith(".jsonl"))) {
      const full = f.replace(/^agent-|\.jsonl$/g, "");
      const short = full.slice(0, 8);
      if (!s.agents.some((a: any) => a.id === short)) continue;
      const metaPath = join(subDir, f.replace(/\.jsonl$/, ".meta.json"));
      const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : {};
      const d = digest(join(subDir, f));
      for (const id of d.toolIds) owner.set(id, short);
      const keep = FULL_OUT.has(short) || FULL_OUT.has("ALL");
      agents[short] = { fullId: full, description: meta.description ?? "", toolUseId: meta.toolUseId ?? "", model: meta.pickedEffortModel ?? meta.model ?? "", shape: meta.requestShape ?? "", finished: meta.finished ?? null, prompt: d.prompt, result: d.result, errors: d.errors, steps: pack(d, keep) };
    }
  }
  for (const a of Object.values(agents)) a.parent = owner.get(a.toolUseId) ?? null;
  const kids: Record<string, string[]> = {};
  for (const [id, a] of Object.entries(agents)) if (a.parent) (kids[a.parent] ??= []).push(id);
  for (const [id, a] of Object.entries(agents)) a.children = kids[id] ?? [];
  let main = null;
  if (mainFile) { const md = digest(join(projDir, mainFile)); const agOf = new Map(Object.entries(agents).map(([id, ag]: any) => [ag.toolUseId, id])); main = { isMain: true, prompt: md.prompt, errors: md.errors, steps: pack(md, FULL_OUT.has("ALL"), agOf) }; }
  out[s.id] = { fullId: dir ?? s.id, mainChildren: kids.main ?? [], agents, main };
}
writeFileSync(outPath, JSON.stringify(out));
writeFileSync(timelinePath, JSON.stringify(T));
const all = Object.values(out).flatMap((s: any) => Object.entries(s.agents));
const nested = all.filter(([, a]: any) => a.parent && a.parent !== "main");
console.log(JSON.stringify({ agents: all.length, withPrompt: all.filter(([, a]: any) => a.prompt).length, nested: nested.length, unlinked: all.filter(([, a]: any) => !a.parent).length, sample: nested.slice(0, 3).map(([id, a]: any) => ({ id, parent: a.parent, desc: a.description, steps: a.steps.length })), bytes: JSON.stringify(out).length }));

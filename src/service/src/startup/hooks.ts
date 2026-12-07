import type { OutputPiece } from "./output";
import { readHead } from "./request";

export type HookRecord = { event: string; hookName: string; command: string; content: string };

const HOOK_TYPES = new Set(["hook_success", "hook_additional_context"]);
const WRAPPERS = ["hook success:", "hook additional context:"];

function asString(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Reads the startup hook attachments from the head of a transcript, in file order: `hook_success` and `hook_additional_context` records for `SessionStart`, or `SubagentStart` when `subagent`. A record with no command gets an empty one. The command is returned to the caller only and is never logged or stored. */
export async function readHookRecords(file: string, subagent: boolean): Promise<HookRecord[]> {
  const wanted = subagent ? "SubagentStart" : "SessionStart";
  const records: HookRecord[] = [];
  for (const line of await readHead(file)) {
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const top = rec as { type?: unknown; attachment?: Record<string, unknown> } | null;
    const a = top?.attachment;
    if (top?.type !== "attachment" || !a || !HOOK_TYPES.has(asString(a.type))) continue;
    if (a.hookEvent !== wanted) continue;
    records.push({
      event: wanted,
      hookName: asString(a.hookName),
      command: asString(a.command),
      content: asString(a.content),
    });
  }
  return records;
}

function matches(f: { r: HookRecord; content: string }, text: string): boolean {
  if (text === f.content) return true;
  return WRAPPERS.some((w) => {
    const prefix = `${f.r.hookName} ${w}`;
    return text.startsWith(prefix) && text.slice(prefix.length).trim() === f.content;
  });
}

/** Pairs each `Hook output` piece with the transcript record that produced it, keyed by piece label. A record matches when its trimmed content equals the piece text trimmed, or the piece text with a leading `<hookName> hook success: ` or `<hookName> hook additional context: ` prefix removed, using that record's own hookName and only at the start of the text. Pieces whose text is identical take equal-content records in file order, each record used once. Pieces with no matching record are absent from the map. */
export function matchHooks(pieces: OutputPiece[], records: HookRecord[]): Map<string, HookRecord> {
  const free = records.map((r) => ({ r, content: r.content.trim(), used: false }));
  const out = new Map<string, HookRecord>();
  for (const p of pieces) {
    if (p.group !== "Hook output") continue;
    const text = p.text.trim();
    const hit = free.find((f) => !f.used && matches(f, text));
    if (!hit) continue;
    hit.used = true;
    out.set(p.label, hit.r);
  }
  return out;
}

const KEY_SEP = "\0";

function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await Bun.file(file).text());
  } catch {
    return null;
  }
}

function installPaths(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : [value];
  return entries.flatMap((e) => {
    const path = asObject(e)?.installPath;
    return typeof path === "string" ? [path] : [];
  });
}

/** Maps `<event>\0<command>` to `<plugin>@<marketplace>` for every hook command declared in an installed plugin's `hooks/hooks.json`, read through `<configDir>/plugins/installed_plugins.json`. Commands are indexed verbatim, since transcripts keep `${CLAUDE_PLUGIN_ROOT}` unexpanded. A command declared by more than one plugin for the same event is left out, so it resolves to no plugin. Missing or invalid files are skipped. */
export async function pluginHookIndex(configDir: string): Promise<Map<string, string>> {
  const index = new Map<string, string>();
  const shared = new Set<string>();
  const installed = asObject(await readJson(`${configDir}/plugins/installed_plugins.json`));
  const plugins = asObject(installed?.plugins) ?? {};
  for (const [id, value] of Object.entries(plugins)) {
    for (const dir of installPaths(value)) {
      const file = asObject(await readJson(`${dir}/hooks/hooks.json`));
      const events = asObject(file?.hooks) ?? {};
      for (const [event, groups] of Object.entries(events)) {
        if (!Array.isArray(groups)) continue;
        for (const group of groups) {
          const hooks = asObject(group)?.hooks;
          if (!Array.isArray(hooks)) continue;
          for (const h of hooks) {
            const command = asObject(h)?.command;
            if (typeof command !== "string") continue;
            const key = `${event}${KEY_SEP}${command}`;
            const owner = index.get(key);
            if (owner !== undefined && owner !== id) shared.add(key);
            index.set(key, id);
          }
        }
      }
    }
  }
  for (const key of shared) index.delete(key);
  return index;
}

/** Returns the plugin that declared a hook record's command for its event, or null. */
export function pluginOfHook(index: Map<string, string>, record: HookRecord): string | null {
  return index.get(`${record.event}${KEY_SEP}${record.command}`) ?? null;
}

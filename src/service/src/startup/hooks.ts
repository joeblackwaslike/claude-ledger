import type { OutputPiece } from "./output";
import { readHead } from "./request";
import { readBounded } from "./settings";

export type HookRecord = {
  event: string;
  hookName: string;
  command: string;
  content: string;
  kind: "success" | "additional_context";
};

const HOOK_KINDS: Record<string, HookRecord["kind"]> = {
  hook_success: "success",
  hook_additional_context: "additional_context",
};
const WRAPPERS = ["hook success:", "hook additional context:"];

function asString(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** Reads the startup hook attachments from the head of a transcript, in file order: `hook_success` and `hook_additional_context` records for `SessionStart`, or `SubagentStart` when `subagent`. A record with no command gets an empty one. An attachment whose content is an array yields one record per string element. The command is returned to the caller only and is never logged or stored. */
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
    if (top?.type !== "attachment" || !a || !Object.hasOwn(HOOK_KINDS, asString(a.type))) continue;
    if (a.hookEvent !== wanted) continue;
    const texts = Array.isArray(a.content)
      ? a.content.filter((c): c is string => typeof c === "string")
      : [asString(a.content)];
    for (const content of texts) {
      records.push({
        event: wanted,
        hookName: asString(a.hookName),
        command: asString(a.command),
        content,
        kind: HOOK_KINDS[asString(a.type)] as HookRecord["kind"],
      });
    }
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

type JsonRead = { ok: true; value: unknown } | { ok: false; missing: boolean };

async function readJson(file: string): Promise<JsonRead> {
  const read = await readBounded(file);
  if (read.state !== "ok") return { ok: false, missing: read.state === "missing" };
  try {
    return { ok: true, value: JSON.parse(read.text) };
  } catch {
    return { ok: false, missing: false };
  }
}

function installPaths(value: unknown): string[] {
  const entries = Array.isArray(value) ? value : [value];
  return entries.flatMap((e) => {
    const path = asObject(e)?.installPath;
    return typeof path === "string" ? [path] : [];
  });
}

export type PluginHookIndex = Map<string, string> & { complete?: boolean };

/** Maps `<event>\0<command>` to `<plugin>@<marketplace>` for every hook command declared in an installed plugin's `hooks/hooks.json`, read through `<configDir>/plugins/installed_plugins.json`. Commands are indexed verbatim, since transcripts keep `${CLAUDE_PLUGIN_ROOT}` unexpanded. A command declared by more than one plugin for the same event is left out, so it resolves to no plugin. A file that doesn't exist is skipped. A file that exists but can't be read, is oversized or isn't a regular file, or isn't valid JSON marks the index `complete: false`, and `pluginOfHook` then resolves nothing. */
export async function pluginHookIndex(configDir: string): Promise<PluginHookIndex> {
  const index: PluginHookIndex = new Map();
  index.complete = true;
  const shared = new Set<string>();
  const load = async (file: string): Promise<Record<string, unknown> | null> => {
    const read = await readJson(file);
    if (!read.ok) {
      if (!read.missing) index.complete = false;
      return null;
    }
    return asObject(read.value);
  };
  const installed = await load(`${configDir}/plugins/installed_plugins.json`);
  const plugins = asObject(installed?.plugins) ?? {};
  for (const [id, value] of Object.entries(plugins)) {
    for (const dir of installPaths(value)) {
      const file = await load(`${dir}/hooks/hooks.json`);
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

/** Returns the plugin that declared a hook record's command for its event, or null, always null when the index is incomplete. */
export function pluginOfHook(index: PluginHookIndex, record: HookRecord): string | null {
  if (index.complete === false) return null;
  return index.get(`${record.event}${KEY_SEP}${record.command}`) ?? null;
}

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { SPLIT } from "./pieces";

export type ListingEntry = {
  name: string;
  kind: "skill" | "command";
  source: string;
  text: string;
};

export type ListingGroup = {
  listing: "skill" | "command";
  source: string;
  entries: number;
  text: string;
};

const ENTRY = /^- [\w:.@/-]+(: |$)/;
const BUILT_IN = "built into Claude Code";

/** Splits the skill and command listing into its header line and entries, joining continuation lines to the entry above. */
export function splitListing(listingText: string): { header: string; entries: string[] } {
  const [block = ""] = listingText.split(SPLIT);
  const [header = "", ...rest] = block.split("\n");
  const entries: string[] = [];
  for (const line of rest) {
    if (ENTRY.test(line)) entries.push(line);
    else if (entries.length > 0 && line.trim()) entries[entries.length - 1] += `\n${line}`;
  }
  return { header, entries };
}

/** Counts the entries in an agent listing (lines starting with "- ") or a deferred tool list (non-empty lines), after the header line. */
export function countEntries(blockText: string): number {
  const [header = "", ...rest] = blockText.split("\n");
  if (/^The following deferred/.test(header)) return rest.filter((l) => l.trim()).length;
  return rest.filter((l) => l.startsWith("- ")).length;
}

type PluginRoot = { dirName: string; manifestName: string; root: string };

function readNames(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function readManifest(root: string): { name?: unknown } | null {
  let text: string;
  try {
    text = readFileSync(`${root}/.claude-plugin/plugin.json`, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const manifest: unknown = JSON.parse(text);
  return manifest && typeof manifest === "object" ? manifest : null;
}

function pluginRoots(home: string): PluginRoot[] {
  const cache = `${home}/.claude/plugins/cache`;
  const roots: PluginRoot[] = [];
  for (const mkt of readNames(cache))
    for (const plugin of readNames(`${cache}/${mkt}`))
      for (const version of readNames(`${cache}/${mkt}/${plugin}`)) {
        const root = `${cache}/${mkt}/${plugin}/${version}`;
        const manifest = readManifest(root);
        if (typeof manifest?.name === "string")
          roots.push({ dirName: plugin, manifestName: manifest.name, root });
      }
  return roots;
}

function realOrEmpty(p: string): string {
  return existsSync(p) ? realpathSync(p) : "";
}

function classifyUnprefixed(
  name: string,
  home: string,
  projectDir: string | undefined,
): Pick<ListingEntry, "kind" | "source"> {
  const skill = realOrEmpty(`${home}/.claude/skills/${name}`);
  const command = realOrEmpty(`${home}/.claude/commands/${name}.md`);
  if (skill.includes("/skills/ecc/")) return { kind: "skill", source: "ECC skills" };
  if (skill.includes("/skills/harness/")) return { kind: "skill", source: "agent-harness skills" };
  if (skill) return { kind: "skill", source: "your skills" };
  if (command.includes("/commands/ecc/")) return { kind: "command", source: "ECC commands" };
  if (command) return { kind: "command", source: "your commands" };
  if (projectDir && existsSync(`${projectDir}/.claude/skills/${name}`))
    return { kind: "skill", source: "project skills" };
  if (projectDir && existsSync(`${projectDir}/.claude/commands/${name}.md`))
    return { kind: "command", source: "project commands" };
  return { kind: "skill", source: BUILT_IN };
}

function classifyPlugin(
  prefix: string,
  name: string,
  roots: PluginRoot[],
): Pick<ListingEntry, "kind" | "source"> {
  const source = `plugin · ${prefix}`;
  const owner =
    roots.filter((r) => r.manifestName === prefix).at(-1) ??
    roots.filter((r) => r.dirName.startsWith(`${prefix}-`)).at(-1);
  const kind = owner && existsSync(`${owner.root}/commands/${name}.md`) ? "command" : "skill";
  return { kind, source };
}

function escapesDir(name: string): boolean {
  return name.split(":").some((part) => part.includes("/") || part === "." || part === "..");
}

export type ClassifyMemo = {
  roots?: PluginRoot[];
  found: Map<string, Pick<ListingEntry, "kind" | "source">>;
};

/** Creates an empty memo that lets several `classifyEntries` calls share plugin roots and per-name results. */
export function newClassifyMemo(): ClassifyMemo {
  return { found: new Map() };
}

/** Assigns each listing entry a skill or command kind and a source by reading plugin manifests, `~/.claude` symlinks under `home`, and the session's `projectDir/.claude` when given. Pass a `memo` to reuse the plugin scan and earlier results across calls with the same `home`. */
export function classifyEntries(
  entries: string[],
  home: string,
  projectDir?: string,
  memo?: ClassifyMemo,
): ListingEntry[] {
  const roots = memo?.roots ?? pluginRoots(home);
  if (memo) memo.roots = roots;
  return entries.map((text) => {
    const name = /^- ([^\s:]+(?::[^\s:]+)?)/.exec(text)?.[1] ?? text.slice(2, 40);
    const sep = name.indexOf(":");
    const memoKey = `${projectDir ?? ""}\0${name}`;
    const found =
      memo?.found.get(memoKey) ??
      (escapesDir(name)
        ? { kind: "skill" as const, source: BUILT_IN }
        : sep > 0
          ? classifyPlugin(name.slice(0, sep), name.slice(sep + 1), roots)
          : classifyUnprefixed(name, home, projectDir));
    memo?.found.set(memoKey, found);
    return { name, text, ...found };
  });
}

/** Groups classified entries by listing kind and source, in first-seen order, joining their text with newlines. */
export function listingGroups(entries: ListingEntry[]): ListingGroup[] {
  const groups = new Map<string, ListingEntry[]>();
  for (const e of entries) {
    const key = `${e.kind}\u0000${e.source}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  return [...groups.values()].map((es) => ({
    listing: es[0]?.kind ?? "skill",
    source: es[0]?.source ?? "",
    entries: es.length,
    text: es.map((e) => e.text).join("\n"),
  }));
}

import { lstat, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

export type Scope = "managed" | "local" | "project" | "user";

export type SettingsFile = {
  scope: Scope;
  path: string;
  state: "ok" | "missing" | "invalid";
  symlink: boolean;
  parentSymlink: boolean;
  mtimeMs: number | null;
  blocked: string[];
  blockedLeaves: string[];
  values: Record<string, unknown>;
};

export type HookEntry = { event: string; matcher: string; command: string };

const ENV_NAMES = [
  "CLAUDE_CODE_DISABLE_WEB_FETCH",
  "CLAUDE_CODE_DISABLE_CRON",
  "CLAUDE_CODE_DISABLE_WORKFLOWS",
  "CLAUDE_CODE_DISABLE_ARTIFACT",
  "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS",
  "CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT",
  "CLAUDE_CODE_ATTRIBUTION_HEADER",
  "CLAUDE_CODE_DISABLE_CFC_PROMPT",
  "CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS",
  "CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH",
  "CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS",
];

export const TIP_KEYS: readonly string[] = [
  "permissions.deny",
  "includeGitInstructions",
  "skillListingBudgetFraction",
  "skillListingMaxDescChars",
  "skillOverrides.*",
  "enabledPlugins.*",
  "disabledMcpjsonServers",
  "disableClaudeAiConnectors",
  "claudeMdExcludes",
  "autoMemoryEnabled",
  "disableAllHooks",
  "hooks",
  ...ENV_NAMES.map((n) => `env.${n}`),
];

const EXACT = new Set(TIP_KEYS.filter((k) => !k.endsWith(".*")));
const PREFIXES = TIP_KEYS.filter((k) => k.endsWith(".*")).map((k) => k.slice(0, -1));

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function allowed(key: string): boolean {
  return EXACT.has(key) || PREFIXES.some((p) => key.startsWith(p) && key.length > p.length);
}

function underPrefix(key: string): boolean {
  return PREFIXES.some((p) => key.startsWith(p) && key.length > p.length);
}

function flatten(
  prefix: string,
  node: unknown,
  out: Record<string, unknown>,
  blockedLeaves: string[],
): void {
  if (underPrefix(prefix)) {
    if (!isRecord(node) && !Array.isArray(node)) out[prefix] = node;
    else blockedLeaves.push(prefix);
    return;
  }
  if (prefix !== "hooks" && isRecord(node) && !EXACT.has(prefix)) {
    for (const [k, v] of Object.entries(node))
      flatten(prefix ? `${prefix}.${k}` : k, v, out, blockedLeaves);
    return;
  }
  if (allowed(prefix)) out[prefix] = node;
}

function reduceHooks(node: unknown): HookEntry[] {
  const out: HookEntry[] = [];
  if (!isRecord(node)) return out;
  for (const [event, groups] of Object.entries(node)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!isRecord(group) || !Array.isArray(group.hooks)) continue;
      const matcher = typeof group.matcher === "string" ? group.matcher : "";
      for (const h of group.hooks) {
        if (isRecord(h) && typeof h.command === "string") {
          out.push({ event, matcher, command: h.command });
        }
      }
    }
  }
  return out;
}

const PARENTS = [
  "hooks",
  "env",
  ...new Set(
    TIP_KEYS.filter((k) => k.includes(".") && !k.startsWith("env.")).map(
      (k) => k.split(".")[0] ?? "",
    ),
  ),
];

function blockedParents(parsed: Record<string, unknown>): string[] {
  return PARENTS.filter((p) => Object.hasOwn(parsed, p) && !isRecord(parsed[p]));
}

function pick(parsed: Record<string, unknown>): {
  values: Record<string, unknown>;
  blockedLeaves: string[];
} {
  const out: Record<string, unknown> = {};
  const blockedLeaves: string[] = [];
  for (const [k, v] of Object.entries(parsed)) {
    if (k === "hooks") out.hooks = reduceHooks(v);
    else if (k === "env") {
      if (isRecord(v)) {
        for (const n of ENV_NAMES) if (n in v) out[`env.${n}`] = v[n];
      }
    } else if (!k.includes(".")) flatten(k, v, out, blockedLeaves);
  }
  return { values: out, blockedLeaves };
}

const MAX_SETTINGS_BYTES = 1_048_576;

export async function isLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Parses one settings file's text into its allowlisted values, or null when it isn't a JSON object. */
export function parseSettings(
  text: string,
): Pick<SettingsFile, "blocked" | "blockedLeaves" | "values"> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return null;
    return { blocked: blockedParents(parsed), ...pick(parsed) };
  } catch {
    return null;
  }
}

export type BoundedRead =
  | { state: "ok"; bytes: Buffer; text: string; mtimeMs: number }
  | { state: "missing" | "invalid"; mtimeMs: number | null };

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException).code === "ENOENT";

/** Reads a regular file of at most 1 MiB as UTF-8. A path that doesn't exist is `missing`; any other failure, a non-regular file or an oversized one is `invalid`. */
export async function readBounded(path: string): Promise<BoundedRead> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(path);
  } catch (err) {
    return { state: isMissing(err) ? "missing" : "invalid", mtimeMs: null };
  }
  if (!info.isFile() || info.size > MAX_SETTINGS_BYTES) {
    return { state: "invalid", mtimeMs: info.mtimeMs };
  }
  try {
    const bytes = await readFile(path);
    return { state: "ok", bytes, text: bytes.toString("utf8"), mtimeMs: info.mtimeMs };
  } catch (err) {
    return { state: isMissing(err) ? "missing" : "invalid", mtimeMs: info.mtimeMs };
  }
}

async function readOne(scope: Scope, path: string): Promise<SettingsFile> {
  const [symlink, parentSymlink, read] = await Promise.all([
    isLink(path),
    isLink(dirname(path)),
    readBounded(path),
  ]);
  const base = {
    scope,
    path,
    symlink,
    parentSymlink,
    mtimeMs: read.mtimeMs,
    blocked: [] as string[],
    blockedLeaves: [] as string[],
  };
  if (read.state !== "ok") return { ...base, state: read.state, values: {} };
  const parsed = parseSettings(read.text);
  return parsed ? { ...base, state: "ok", ...parsed } : { ...base, state: "invalid", values: {} };
}

const GIT_HARDENING = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
  "-c",
  "core.hooksPath=/dev/null",
];

/** Spawns git against a folder the user didn't pick (a session's cwd, which a repo can redirect), with config that would run programs switched off and no optional lock files. */
export function spawnGit(cwd: string, args: string[], stdout: "pipe" | "ignore") {
  return Bun.spawn(["git", ...GIT_HARDENING, "-C", cwd, ...args], {
    stdout,
    stderr: "ignore",
    stdin: "ignore",
    timeout: 2000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
}

/** Resolves the folder Claude Code reads project settings from: the main checkout from any subfolder or worktree, else the cwd. */
export async function projectRoot(cwd: string): Promise<string> {
  try {
    const proc = spawnGit(cwd, ["worktree", "list", "--porcelain", "-z"], "pipe");
    const out = await new Response(proc.stdout).text();
    if ((await proc.exited) !== 0) return cwd;
    const first = out.split("\0")[0] ?? "";
    return first.startsWith("worktree ") ? first.slice("worktree ".length) : cwd;
  } catch {
    return cwd;
  }
}

/** Reads the four settings files in precedence order (managed, local, project, user), keeping only allowlisted keys. */
export function readSettings(paths: {
  configDir: string;
  root: string;
  managedPath: string;
}): Promise<SettingsFile[]> {
  return Promise.all([
    readOne("managed", paths.managedPath),
    readOne("local", join(paths.root, ".claude", "settings.local.json")),
    readOne("project", join(paths.root, ".claude", "settings.json")),
    readOne("user", join(paths.configDir, "settings.json")),
  ]);
}

/** Returns the value from the highest-precedence file that sets `key`. */
export function effective(
  files: SettingsFile[],
  key: string,
): { value: unknown; scope: Scope } | null {
  for (const f of files) {
    if (f.state === "ok" && Object.hasOwn(f.values, key))
      return { value: f.values[key], scope: f.scope };
  }
  return null;
}

/** Returns every scope whose array at `key` contains `entry`, since Claude Code merges arrays. */
export function hasEntry(files: SettingsFile[], key: string, entry: string): Scope[] {
  return files
    .filter((f) => {
      const v = Object.hasOwn(f.values, key) ? f.values[key] : undefined;
      return f.state === "ok" && Array.isArray(v) && v.includes(entry);
    })
    .map((f) => f.scope);
}

export function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

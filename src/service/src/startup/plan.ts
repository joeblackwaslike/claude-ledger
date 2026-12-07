import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { parseSettings, sha256Hex, spawnGit } from "./settings";
import { buildTips, scopeWritable, type TipChange, type TipsInput } from "./tips";

export type Plan = {
  tipId: string;
  scope: "user" | "local";
  scopes: ("user" | "local")[];
  target: string;
  change: Exclude<TipChange, { op: "info" }>;
  fileHash: string | null;
  before: unknown;
  after: unknown;
  saving: number | null;
  warning?: string;
  gitignored?: boolean;
  sessionCwd: string;
};

export type PlanError = { error: string; status: 400 | 404 | 409 };

async function resolveTarget(
  scope: "user" | "local",
  paths: { configDir: string; root: string },
): Promise<string> {
  const path =
    scope === "user"
      ? join(paths.configDir, "settings.json")
      : join(paths.root, ".claude", "settings.local.json");
  if (scope === "local") return path;
  return realpath(path).catch(() => path);
}

async function readBytes(path: string): Promise<Uint8Array | null> {
  try {
    return await readFile(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

const watchedKey = (change: Exclude<TipChange, { op: "info" }>) =>
  change.op === "removeHook" ? "hooks" : change.keyPath.join(".");

const sameValue = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

async function ignored(root: string, target: string): Promise<boolean | undefined> {
  try {
    const proc = spawnGit(root, ["check-ignore", "-q", target], "ignore");
    const code = await proc.exited;
    return code === 0 ? true : code === 1 ? false : undefined;
  } catch {
    return undefined;
  }
}

function effectOf(
  change: Exclude<TipChange, { op: "info" }>,
  values: Record<string, unknown>,
): { before: unknown; after: unknown } {
  if (change.op === "removeHook")
    return { before: { event: change.event, command: change.command }, after: null };
  const key = change.keyPath.join(".");
  const current = Object.hasOwn(values, key) ? values[key] : null;
  if (change.op === "set") return { before: current, after: change.value };
  const list = Array.isArray(current) ? (current as unknown[]) : [];
  return { before: current, after: list.includes(change.value) ? list : [...list, change.value] };
}

/** Builds the change plan for one tip and scope: the file to edit, its content hash, and the affected key before and after. Refuses tips with no change and scopes the tip can't be written to. */
export async function planFor(
  input: TipsInput & {
    tipId: string;
    scope: "user" | "local";
    configDir: string;
    root: string;
    sessionCwd: string;
  },
): Promise<Plan | PlanError> {
  const built = buildTips(input).find((t) => t.view.id === input.tipId);
  if (!built) return { error: "unknown tip", status: 404 };
  const { view, change } = built;
  if (change.op === "info") return { error: "this tip has no change to apply", status: 400 };
  if (!view.scopes.includes(input.scope))
    return { error: "this tip can't be applied to that scope", status: 400 };
  const file = input.files.find((f) => f.scope === input.scope);
  const target = await resolveTarget(input.scope, input);
  let bytes: Uint8Array | null;
  try {
    bytes = await readBytes(target);
  } catch {
    return { error: "settings could not be read; check the file and retry", status: 409 };
  }
  const fileHash = bytes ? sha256Hex(bytes) : null;
  const parsed = bytes
    ? parseSettings(new TextDecoder().decode(bytes))
    : { values: {} as Record<string, unknown> };
  const key = watchedKey(change);
  if (!parsed || !sameValue(parsed.values[key], file?.values[key]))
    return { error: "settings changed; reload", status: 409 };
  if (file) {
    const fresh = { ...file, state: bytes ? ("ok" as const) : ("missing" as const), ...parsed };
    const files = input.files.map((f) => (f === file ? fresh : f));
    if (!scopeWritable(files, change, input.scope))
      return { error: "settings changed; reload", status: 409 };
  }
  const plan: Plan = {
    tipId: view.id,
    scope: input.scope,
    scopes: view.scopes,
    target,
    change,
    fileHash,
    ...effectOf(change, parsed.values),
    saving: view.saving,
    sessionCwd: input.sessionCwd,
    ...(view.warning ? { warning: view.warning } : {}),
  };
  if (input.scope === "local" && fileHash === null) {
    const gitignored = await ignored(input.root, target);
    if (gitignored !== undefined) plan.gitignored = gitignored;
  }
  return plan;
}

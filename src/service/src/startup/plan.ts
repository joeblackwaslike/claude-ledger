import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { sha256Hex, spawnGit } from "./settings";
import { buildTips, type TipChange, type TipsInput } from "./tips";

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

export type PlanError = { error: string; status: 400 | 404 };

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

async function hashOf(path: string): Promise<string | null> {
  try {
    return sha256Hex(await readFile(path));
  } catch {
    return null;
  }
}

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
  const fileHash = await hashOf(target);
  const plan: Plan = {
    tipId: view.id,
    scope: input.scope,
    scopes: view.scopes,
    target,
    change,
    fileHash,
    ...effectOf(change, file?.values ?? {}),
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

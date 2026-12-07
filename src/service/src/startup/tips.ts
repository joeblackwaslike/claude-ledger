import type { Scope, SettingsFile } from "./settings";
import {
  type Candidate,
  type CatalogInput,
  candidates,
  type Tip,
  type TipChange,
} from "./tip-catalog";
import type { Breakdown } from "./types";

export type { Tip, TipChange } from "./tip-catalog";

export type TipState = "not-set" | "set" | "overridden" | "set-after-session" | "admin";

export type TipView = Tip & {
  rows: string[];
  state: TipState;
  saving: number | null;
  apply: boolean;
  locations?: { scope: Scope | "plugin"; applicable: boolean }[];
  overriddenBy?: Scope;
};

export type TipsInput = CatalogInput & {
  tokens: Map<string, number>;
  sessionStart: string;
};

export type BuiltTip = { view: TipView; change: TipChange };

const flatKey = (change: TipChange): string | null =>
  change.op === "set" || change.op === "append" ? change.keyPath.join(".") : null;

const sameType = (a: unknown, b: unknown) => typeof a === typeof b;

function settersOf(files: SettingsFile[], c: Candidate): SettingsFile[] {
  const { change } = c;
  if (change.op === "removeHook") return [];
  const key = c.check?.key ?? flatKey(change);
  if (key === null) return [];
  const ok = files.filter((f) => f.state === "ok" && Object.hasOwn(f.values, key));
  if (c.atMost && change.op === "set") {
    const [eff] = ok;
    const v = eff?.values[key];
    return eff && typeof v === "number" && typeof change.value === "number" && v <= change.value
      ? [eff]
      : [];
  }
  if (change.op === "append")
    return ok.filter((f) => {
      const v = f.values[key];
      return Array.isArray(v) && v.includes(change.value);
    });
  const desired = change.op === "set" ? change.value : c.check?.value;
  if (desired === undefined)
    return c.check?.valid ? ok.filter((f) => c.check?.valid?.(f.values[key])) : ok;
  const accepted = c.alsoDone ? [desired, ...c.alsoDone] : [desired];
  return ok.filter((f) => accepted.includes(f.values[key]));
}

function overriddenBy(files: SettingsFile[], c: Candidate): Scope | null {
  const { change } = c;
  if (c.check?.value !== undefined) {
    const eff = files.find((f) => f.state === "ok" && Object.hasOwn(f.values, c.check?.key ?? ""));
    return eff !== undefined && eff.values[c.check.key] !== c.check.value ? eff.scope : null;
  }
  if (change.op !== "set" || c.atMost) return null;
  const key = change.keyPath.join(".");
  const eff = files.find(
    (f) =>
      f.state === "ok" && Object.hasOwn(f.values, key) && sameType(f.values[key], change.value),
  );
  const accepted = c.alsoDone ? [change.value, ...c.alsoDone] : [change.value];
  return eff !== undefined && !accepted.includes(eff.values[key]) ? eff.scope : null;
}

function stateOf(
  files: SettingsFile[],
  c: Candidate,
  sessionStartMs: number,
): { state: TipState; overriddenBy?: Scope } {
  const setters = settersOf(files, c);
  if (setters.length === 0) return { state: "not-set" };
  const over = overriddenBy(files, c);
  if (over !== null) return { state: "overridden", overriddenBy: over };
  const own = setters.filter((f) => f.scope !== "managed");
  if (own.length === 0) return { state: "admin" };
  const late = own.some((f) => f.mtimeMs !== null && f.mtimeMs > sessionStartMs);
  return { state: late ? "set-after-session" : "set" };
}

function typeFits(file: SettingsFile, change: TipChange): boolean {
  if (change.op !== "set" && change.op !== "append") return true;
  if (file.blocked.includes(change.keyPath[0] ?? "")) return false;
  const key = change.keyPath.join(".");
  if (file.blockedLeaves.includes(key)) return false;
  if (!Object.hasOwn(file.values, key)) return true;
  const current = file.values[key];
  return change.op === "append" ? Array.isArray(current) : sameType(current, change.value);
}

const RANK: Record<Scope, number> = { managed: 0, local: 1, project: 2, user: 3 };

function winsPrecedence(files: SettingsFile[], change: TipChange, scope: Scope): boolean {
  if (change.op !== "set") return true;
  const key = change.keyPath.join(".");
  const eff = files.find(
    (f) =>
      f.state === "ok" && Object.hasOwn(f.values, key) && sameType(f.values[key], change.value),
  );
  if (eff === undefined || eff.values[key] === change.value) return true;
  return eff.scope !== "managed" && RANK[scope] <= RANK[eff.scope];
}

/** Reports whether one scope's file can take the change now: not invalid, not a symlinked project-local target, no wrong-typed or malformed value in the key, and no higher-precedence file setting a different value that would win over the write. */
export function scopeWritable(
  files: SettingsFile[],
  change: TipChange,
  scope: "user" | "local",
): boolean {
  if (!winsPrecedence(files, change, scope)) return false;
  const f = files.find((x) => x.scope === scope);
  if (!f || f.state === "invalid") return false;
  if (scope === "local" && (f.symlink || f.parentSymlink)) return false;
  return typeFits(f, change);
}

/** Returns the scopes a tip can be written to now. */
export function writableScopes(files: SettingsFile[], c: Candidate): ("user" | "local")[] {
  if (c.change.op === "info") return [];
  return c.tip.scopes.filter((scope) => scopeWritable(files, c.change, scope));
}

function savingOf(c: Candidate, tokens: Map<string, number>): number | null {
  if (!c.whole || tokens.size === 0) return null;
  let sum = 0;
  for (const row of c.rows) {
    const n = tokens.get(row);
    if (n === undefined) return null;
    sum += n;
  }
  return sum;
}

const DONE: TipState[] = ["set", "set-after-session", "admin"];

/** Builds each tip with its state, saving and Apply flag, keeping the change it would make for the plan route. */
export function buildTips(input: TipsInput): BuiltTip[] {
  const start = Date.parse(input.sessionStart);
  const startMs = Number.isNaN(start) ? Number.POSITIVE_INFINITY : start;
  return candidates(input).map((c) => {
    const { state, overriddenBy } = stateOf(input.files, c, startMs);
    const scopes = writableScopes(input.files, c);
    const view: TipView = {
      ...c.tip,
      scopes,
      rows: c.rows,
      ...(c.locations ? { locations: c.locations } : {}),
      state,
      ...(overriddenBy ? { overriddenBy } : {}),
      saving: savingOf(c, input.tokens),
      apply: scopes.length > 0 && !DONE.includes(state),
    };
    return { view, change: c.change };
  });
}

/** Lists the tips for a session's startup rows with their state in the user's settings files. */
export function tipsFor(input: TipsInput): TipView[] {
  return buildTips(input).map((t) => t.view);
}

/** Maps each output row label to its counted tokens, from a finished breakdown's rows and listing sources, adding a source's skill and command rows together. */
export function tokenMap(breakdown: Breakdown | null): Map<string, number> {
  const out = new Map<string, number>();
  if (!breakdown) return out;
  for (const g of breakdown.groups) for (const r of g.rows) out.set(r.label, r.tokens);
  for (const l of breakdown.listings?.bySource ?? [])
    for (const r of l.rows) out.set(r.source, (out.get(r.source) ?? 0) + r.tokens);
  return out;
}

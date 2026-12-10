import { ctxForPath, mainTranscriptOf, sessionCwdOf } from "../ingest";
import type { Ledger } from "../ledger";
import type { BreakdownJobs } from "./breakdown";
import { matchHooks, pluginHookIndex, readHookRecords } from "./hooks";
import { startupOutput } from "./output";
import type { PlanError } from "./plan";
import { loadProfile } from "./profile";
import { projectRoot, readSettings } from "./settings";
import { type TipsInput, tokenMap } from "./tips";

export const MANAGED_SETTINGS_PATH =
  "/Library/Application Support/ClaudeCode/managed-settings.json";

export type TipsDeps = {
  ledger: Ledger;
  breakdowns?: BreakdownJobs;
  home: string;
  configDir: string;
  managedPath: string;
};

export type TipsContext = { input: TipsInput; root: string; cwd: string };

const REASONS: Record<string, PlanError["status"]> = { "unknown-session": 404 };

/** Gathers what the tips need for one session: its pieces, matched hooks, settings files and counted tokens (from a finished breakdown only; no count job is started). A session whose pieces can't be rebuilt comes back with a reason instead. */
export async function tipsContext(
  d: TipsDeps,
  sessionId: string,
  agentId: string | null,
): Promise<TipsContext | { reason: string; status: number }> {
  const out = await startupOutput(d.ledger, sessionId, agentId, d.home, d.configDir);
  if ("reason" in out) return { reason: out.reason, status: REASONS[out.reason] ?? 200 };
  const profile = loadProfile(d.ledger, sessionId, agentId);
  if (!profile?.file) return { reason: "unknown-session", status: 404 };
  const ctx = ctxForPath(profile.file);
  const cwd = await sessionCwdOf(mainTranscriptOf(profile.file, ctx));
  if (cwd === null) return { reason: "no-session-folder", status: 200 };
  const root = await projectRoot(cwd);
  const [records, pluginHooks, files] = await Promise.all([
    readHookRecords(profile.file, ctx.agentId !== null),
    pluginHookIndex(d.configDir),
    readSettings({ configDir: d.configDir, root, managedPath: d.managedPath }),
  ]);
  return {
    root,
    cwd,
    input: {
      pieces: out.pieces,
      hooks: matchHooks(out.pieces, records),
      pluginHooks,
      files,
      tokens: tokenMap(d.breakdowns?.peek(sessionId, agentId) ?? null),
      home: d.home,
      configDir: d.configDir,
      sessionStart: profile.ts ?? "",
    },
  };
}

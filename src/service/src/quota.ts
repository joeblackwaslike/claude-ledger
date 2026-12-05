export type Run = (
  cmd: string[],
  timeoutMs: number,
) => { exitCode: number | null; stdout: string; timedOut: boolean };

export type TokenRead =
  | { ok: true; token: string; plan?: string | null }
  | { ok: false; state: "no-credentials" }
  | { ok: false; state: "unavailable"; reason: string };

export type Window = { usedPct: number; resetsAt: number };

export type UsageResult =
  | { kind: "ok"; fiveHour: Window | null; weekly: Window }
  | { kind: "expired" }
  | { kind: "rate-limited"; retryAfterS: number | null }
  | { kind: "unavailable"; reason: string };

export const KEYCHAIN_TIMEOUT_MS = 5000;
export const FETCH_TIMEOUT_MS = 20000;

const SECURITY_CMD = [
  "/usr/bin/security",
  "find-generic-password",
  "-s",
  "Claude Code-credentials",
  "-w",
];
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const ITEM_NOT_FOUND = 44;

const defaultRun: Run = (cmd, timeoutMs) => {
  const p = Bun.spawnSync(cmd, {
    stdout: "pipe",
    stderr: "ignore",
    stdin: "ignore",
    timeout: timeoutMs,
  });
  return {
    exitCode: p.exitCode ?? null,
    stdout: p.stdout.toString(),
    timedOut: p.exitedDueToTimeout === true,
  };
};

const unavailable = (reason: string): TokenRead => ({ ok: false, state: "unavailable", reason });

export const readAccessToken = (run: Run = defaultRun): TokenRead => {
  const { exitCode, stdout, timedOut } = run(SECURITY_CMD, KEYCHAIN_TIMEOUT_MS);
  if (timedOut) return unavailable("keychain read timed out");
  if (exitCode === ITEM_NOT_FOUND) return { ok: false, state: "no-credentials" };
  if (exitCode !== 0) return unavailable(`security exit ${exitCode ?? "unknown"}`);
  try {
    const oauth = JSON.parse(stdout).claudeAiOauth;
    const token = oauth?.accessToken;
    if (typeof token === "string" && token)
      return {
        ok: true,
        token,
        plan: typeof oauth.subscriptionType === "string" ? oauth.subscriptionType : null,
      };
  } catch {}
  return unavailable("credentials unreadable");
};

class UnexpectedResponse extends Error {}

const toEpochS = (iso: string): number => {
  const truncated = iso.replace(/(\.\d{3})\d+/, "$1");
  return Math.floor(Date.parse(truncated) / 1000);
};

const toWindow = (w: unknown): Window | null => {
  if (w === null || w === undefined) return null;
  const { utilization, resets_at } = w as { utilization?: unknown; resets_at?: unknown };
  if (typeof utilization !== "number" || !Number.isFinite(utilization))
    throw new UnexpectedResponse();
  if (typeof resets_at !== "string") throw new UnexpectedResponse();
  const resetsAt = toEpochS(resets_at);
  if (!Number.isFinite(resetsAt)) throw new UnexpectedResponse();
  return { usedPct: utilization, resetsAt };
};

const retryAfter = (res: Response): number | null => {
  const raw = res.headers.get("retry-after");
  if (raw === null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const parseUsage = (body: unknown): UsageResult => {
  const b = (body ?? {}) as { five_hour?: unknown; seven_day?: unknown };
  const fiveHour = toWindow(b.five_hour);
  const weekly = toWindow(b.seven_day);
  if (!weekly) return { kind: "unavailable", reason: "no weekly window in response" };
  return { kind: "ok", fiveHour, weekly };
};

export const fetchUsage = async (
  token: string,
  fetchFn: typeof fetch = fetch,
): Promise<UsageResult> => {
  let res: Response;
  try {
    res = await fetchFn(USAGE_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return { kind: "unavailable", reason: "network error" };
  }
  if (res.status === 401) return { kind: "expired" };
  if (res.status === 429) return { kind: "rate-limited", retryAfterS: retryAfter(res) };
  if (!res.ok) return { kind: "unavailable", reason: `HTTP ${res.status}` };
  try {
    return parseUsage(await res.json());
  } catch {
    return { kind: "unavailable", reason: "unexpected response" };
  }
};

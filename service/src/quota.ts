export type Run = (
  cmd: string[],
  timeoutMs: number,
) => { exitCode: number | null; stdout: string; timedOut: boolean };

export type TokenRead =
  | { ok: true; token: string }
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
  if (exitCode !== 0) return unavailable(`security exit ${exitCode}`);
  try {
    const token = JSON.parse(stdout).claudeAiOauth?.accessToken;
    if (typeof token === "string" && token) return { ok: true, token };
  } catch {}
  return unavailable("credentials unreadable");
};

type RawWindow = { utilization: number; resets_at: string } | null | undefined;

const toEpochS = (iso: string): number => {
  const truncated = iso.replace(/(\.\d{3})\d+/, "$1");
  return Math.floor(Date.parse(truncated) / 1000);
};

const toWindow = (w: RawWindow): Window | null => {
  if (!w) return null;
  const resetsAt = toEpochS(w.resets_at);
  return Number.isFinite(resetsAt) ? { usedPct: w.utilization, resetsAt } : null;
};

const retryAfter = (res: Response): number | null => {
  const n = Number(res.headers.get("retry-after"));
  return res.headers.has("retry-after") && Number.isFinite(n) ? n : null;
};

export const fetchUsage = async (
  token: string,
  fetchFn: typeof fetch = fetch,
): Promise<UsageResult> => {
  try {
    const res = await fetchFn(USAGE_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.status === 401) return { kind: "expired" };
    if (res.status === 429) return { kind: "rate-limited", retryAfterS: retryAfter(res) };
    if (!res.ok) return { kind: "unavailable", reason: `HTTP ${res.status}` };
    const body = (await res.json()) as { five_hour?: RawWindow; seven_day?: RawWindow };
    const weekly = toWindow(body.seven_day);
    if (!weekly) return { kind: "unavailable", reason: "no weekly window in response" };
    return { kind: "ok", fiveHour: toWindow(body.five_hour), weekly };
  } catch {
    return { kind: "unavailable", reason: "network error" };
  }
};

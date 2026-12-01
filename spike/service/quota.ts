export type Window = { usedPct: number; resetsAt: string };
export type QuotaState =
  | { state: "ok"; fiveHour: Window | null; weekly: Window }
  | { state: "no-credentials" }
  | { state: "expired" }
  | { state: "unavailable"; reason: string };

type Run = (cmd: string[]) => { exitCode: number; stdout: string };

const SECURITY_CMD = ["/usr/bin/security", "find-generic-password", "-s", "Claude Code-credentials", "-w"];
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

const defaultRun: Run = (cmd) => {
  const p = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
  return { exitCode: p.exitCode ?? 1, stdout: p.stdout.toString() };
};

export const readAccessToken = (run: Run = defaultRun): string | null => {
  const { exitCode, stdout } = run(SECURITY_CMD);
  if (exitCode !== 0) return null;
  try {
    const token = JSON.parse(stdout).claudeAiOauth?.accessToken;
    return typeof token === "string" && token ? token : null;
  } catch {
    return null;
  }
};

type RawWindow = { utilization: number; resets_at: string } | null | undefined;

const toWindow = (w: RawWindow): Window | null =>
  w ? { usedPct: w.utilization, resetsAt: w.resets_at } : null;

export const fetchQuota = async (token: string, fetchFn: typeof fetch = fetch): Promise<QuotaState> => {
  try {
    const res = await fetchFn(USAGE_URL, {
      headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" },
    });
    if (res.status === 401) return { state: "expired" };
    if (!res.ok) return { state: "unavailable", reason: `HTTP ${res.status}` };
    const body = (await res.json()) as { five_hour?: RawWindow; seven_day?: RawWindow };
    const weekly = toWindow(body.seven_day);
    if (!weekly) return { state: "unavailable", reason: "no weekly window in response" };
    return { state: "ok", fiveHour: toWindow(body.five_hour), weekly };
  } catch (err) {
    return { state: "unavailable", reason: err instanceof Error ? err.message : String(err) };
  }
};

export const quotaHandler =
  (getToken: () => string | null = readAccessToken, fetchFn: typeof fetch = fetch) =>
  async (req: Request): Promise<Response> => {
    if (new URL(req.url).pathname !== "/quota") return new Response("not found", { status: 404 });
    const token = getToken();
    return Response.json(token ? await fetchQuota(token, fetchFn) : { state: "no-credentials" });
  };

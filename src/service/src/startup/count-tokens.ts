import { FETCH_TIMEOUT_MS, readAccessToken, type TokenRead } from "../quota";

const COUNT_URL = "https://api.anthropic.com/v1/messages/count_tokens";
const DEFAULT_DEADLINE_MS = 300_000;
const OAUTH_BETA = "oauth-2025-04-20";
const BAD_BETA = /Unexpected value\(s\) (.+?) for the `anthropic-beta` header/;
const EXTRA_INPUT = /^tools\.\d+\.(\w+): Extra inputs are not permitted/;
const STRIPPABLE = new Set(["cache_control", "defer_loading"]);
const MIN_WAIT_MS = 1000;
const MAX_400_RETRIES = 5;
const MAX_5XX_RETRIES = 2;

export type CountRequest = {
  model: string;
  system?: { type: "text"; text: string }[];
  tools?: Record<string, unknown>[];
  messages: { role: "user"; content: string }[];
  betas?: string[];
};

export type CountFn = (req: CountRequest) => Promise<number>;

/** Thrown when no usable OAuth token could be read. */
export class NoToken extends Error {
  override readonly name = "NoToken";

  constructor() {
    super("no token");
  }
}

/** Thrown when a count fails; the message is a fixed reason that never contains request or credential text. */
export class CountFailed extends Error {
  override readonly name = "CountFailed";
}

export type CountOptions = {
  readToken?: () => TokenRead;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  deadlineMs?: number;
};

const retryAfterMs = (res: Response): number | null => {
  const n = Number(res.headers.get("retry-after"));
  return Number.isFinite(n) && n > 0 ? n * 1000 : null;
};

const discardBody = async (res: Response): Promise<void> => {
  await res.body?.cancel().then(
    () => undefined,
    () => undefined,
  );
};

const errorMessage = async (res: Response): Promise<string> => {
  try {
    const body = (await res.json()) as { error?: { message?: unknown } };
    return typeof body?.error?.message === "string" ? body.error.message : "";
  } catch {
    return "";
  }
};

/** Builds a `count_tokens` client that reads the token lazily once, retries 429s up to a deadline and transient 5xx twice per call within the same wait budget, and strips tool fields the endpoint rejects. */
export function countTokensClient(
  o: CountOptions = {},
): CountFn & { stripped: Set<string>; droppedBetas: Set<string> } {
  const readToken = o.readToken ?? readAccessToken;
  const fetchFn = o.fetchFn ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => Bun.sleep(ms));
  const deadlineMs = o.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const stripped = new Set<string>();
  const droppedBetas = new Set<string>();
  let token: TokenRead | null = null;
  let waited = 0;
  let retries400 = 0;

  const body = ({ betas: _betas, ...req }: CountRequest): string =>
    JSON.stringify(
      req.tools
        ? {
            ...req,
            tools: req.tools.map((t) =>
              Object.fromEntries(Object.entries(t).filter(([k]) => !stripped.has(k))),
            ),
          }
        : req,
    );

  const count = async (req: CountRequest): Promise<number> => {
    token ??= readToken();
    if (!token.ok) throw new NoToken();
    const bearer = `Bearer ${token.token}`;
    const headers = () => ({
      Authorization: bearer,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": [...new Set([OAUTH_BETA, ...(req.betas ?? [])])]
        .filter((b) => !droppedBetas.has(b))
        .join(","),
      "content-type": "application/json",
    });
    let retries5xx = 0;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetchFn(COUNT_URL, {
          method: "POST",
          headers: headers(),
          body: body(req),
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
      } catch {
        throw new CountFailed("network error");
      }
      if (res.status === 429) {
        const wait = Math.max(MIN_WAIT_MS, retryAfterMs(res) ?? 2000 * ((attempt % 5) + 1));
        await discardBody(res);
        if (waited + wait > deadlineMs) throw new CountFailed("rate limited");
        waited += wait;
        await sleep(wait);
        continue;
      }
      if (res.status >= 500 && res.status <= 599 && retries5xx < MAX_5XX_RETRIES) {
        retries5xx++;
        const wait = Math.max(MIN_WAIT_MS, retryAfterMs(res) ?? 2000 * retries5xx);
        await discardBody(res);
        if (waited + wait > deadlineMs) throw new CountFailed(`HTTP ${res.status}`);
        waited += wait;
        await sleep(wait);
        continue;
      }
      if (res.status === 401) throw new CountFailed("token expired");
      if (res.status === 400) {
        const message = await errorMessage(res);
        const field = EXTRA_INPUT.exec(message)?.[1];
        if (
          field &&
          STRIPPABLE.has(field) &&
          !stripped.has(field) &&
          retries400 < MAX_400_RETRIES
        ) {
          retries400++;
          stripped.add(field);
          continue;
        }
        const named = [...(BAD_BETA.exec(message)?.[1]?.matchAll(/`([^`]+)`/g) ?? [])].map(
          (m) => m[1] ?? "",
        );
        if (
          named.length > 0 &&
          !named.includes(OAUTH_BETA) &&
          named.some((b) => !droppedBetas.has(b)) &&
          retries400 < MAX_400_RETRIES
        ) {
          retries400++;
          for (const b of named) droppedBetas.add(b);
          continue;
        }
      }
      if (!res.ok) throw new CountFailed(`HTTP ${res.status}`);
      try {
        const { input_tokens } = (await res.json()) as { input_tokens?: unknown };
        if (typeof input_tokens === "number") return input_tokens;
      } catch {}
      throw new CountFailed("unexpected response");
    }
  };
  return Object.assign(count, { stripped, droppedBetas });
}

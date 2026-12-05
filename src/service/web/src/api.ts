import type { StartupRow } from "../../src/startup/list";

export type StartupResponse = {
  from: string;
  to: string;
  selected: { sessionId: string; agentId: string | null } | null;
  rows: StartupRow[];
};

export type ProjectsResponse = { projects: (string | null)[] };

/** The request never got an answer: the service is down or the network failed. */
export class TransportError extends Error {}

/** The service answered, but the body was not JSON; `status` is what it answered with. */
export class ResponseError extends Error {
  constructor(
    readonly status: number,
    options?: ErrorOptions,
  ) {
    super(`HTTP ${status} with a body that is not JSON`, options);
  }
}

/** Fetches `api/<path>` relative to the page and returns the status with the parsed JSON body, whatever the status. Throws TransportError when no answer arrives and ResponseError when the answer is not JSON. */
export async function getJson<T>(path: string): Promise<{ status: number; body: T }> {
  let res: Response;
  try {
    res = await fetch(`api/${path}`);
  } catch (cause) {
    throw new TransportError("request failed", { cause });
  }
  try {
    return { status: res.status, body: (await res.json()) as T };
  } catch (cause) {
    throw new ResponseError(res.status, { cause });
  }
}

/** Describes a failed request in a sentence that says whether the service was unreachable, answered with an error, or sent something unreadable. */
export function failureText(e: unknown): string {
  if (e instanceof TransportError) return "Can't reach the Claude Ledger service.";
  if (e instanceof ResponseError)
    return e.status >= 400
      ? `The service answered ${e.status}.`
      : "The service sent an answer the page couldn't read.";
  return "The page couldn't read the service's answer.";
}

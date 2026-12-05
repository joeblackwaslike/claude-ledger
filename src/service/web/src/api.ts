import type { StartupRow } from "../../src/startup/list";

export type StartupResponse = {
  from: string;
  to: string;
  selected: { sessionId: string; agentId: string | null } | null;
  rows: StartupRow[];
};

export type ProjectsResponse = { projects: (string | null)[] };

/** Fetches `api/<path>` relative to the page and returns the status with the parsed JSON body, whatever the status. */
export async function getJson<T>(path: string): Promise<{ status: number; body: T }> {
  const res = await fetch(`api/${path}`);
  return { status: res.status, body: (await res.json()) as T };
}

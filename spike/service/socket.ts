import { chmodSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export class SocketInUseError extends Error {
  constructor(path: string) {
    super(`a live server already owns ${path}`);
    this.name = "SocketInUseError";
  }
}

const answersHealth = async (path: string): Promise<boolean> => {
  try {
    const res = await fetch("http://x/health", { unix: path, signal: AbortSignal.timeout(500) });
    return res.ok;
  } catch {
    return false;
  }
};

export const startSocketServer = async (
  dir: string,
  handler: (req: Request) => Response | Promise<Response>,
): Promise<{ path: string; stop(): void }> => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const path = join(dir, "ledger.sock");
  if (existsSync(path)) {
    if (await answersHealth(path)) throw new SocketInUseError(path);
    unlinkSync(path);
  }
  const server = Bun.serve({ unix: path, fetch: handler });
  chmodSync(path, 0o600);
  return { path, stop: () => void server.stop(true) };
};

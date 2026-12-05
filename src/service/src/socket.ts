import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export const startSocketServer = async (
  dir: string,
  handler: (req: Request) => Response | Promise<Response>,
): Promise<{ path: string; stop(): void }> => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const path = join(dir, "ledger.sock");
  rmSync(path, { force: true });
  const server = Bun.serve({ unix: path, fetch: handler });
  chmodSync(path, 0o600);
  return { path, stop: () => void server.stop(true) };
};

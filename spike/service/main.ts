import { homedir } from "node:os";
import { join } from "node:path";
import { quotaHandler } from "./quota";
import { startSocketServer } from "./socket";

const quota = quotaHandler();

const routes: Record<string, (req: Request) => Response | Promise<Response>> = {
  "/health": () => Response.json({ ok: true }),
  "/quota": quota,
  "/echo": async (req) => Response.json(await req.json()),
};

const dir =
  process.env.CLAUDE_LEDGER_DIR ?? join(homedir(), "Library", "Application Support", "Claude Ledger");

const { path } = await startSocketServer(dir, (req) => {
  const route = routes[new URL(req.url).pathname];
  return route ? route(req) : new Response("not found", { status: 404 });
});
console.log(`listening on ${path}`);

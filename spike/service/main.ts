import { homedir } from "node:os";
import { join } from "node:path";
import { startSocketServer } from "./socket";

const routes: Record<string, (req: Request) => Response | Promise<Response>> = {
  "/health": () => Response.json({ ok: true }),
  "/echo": async (req) => Response.json(await req.json()),
};

const dir = join(homedir(), "Library", "Application Support", "Claude Ledger");

const { path } = await startSocketServer(dir, (req) => {
  const route = routes[new URL(req.url).pathname];
  return route ? route(req) : new Response("not found", { status: 404 });
});
console.log(`listening on ${path}`);

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSocketServer } from "../src/socket";

const handler = async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  if (url.pathname === "/health") return Response.json({ ok: true });
  if (url.pathname === "/echo") return Response.json(await req.json());
  return new Response("not found", { status: 404 });
};

const stops: Array<() => void> = [];
const dirs: string[] = [];

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "ledger test "));
  dirs.push(dir);
  return dir;
};

const start = async (dir: string) => {
  const server = await startSocketServer(dir, handler);
  stops.push(server.stop);
  return server;
};

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("startSocketServer", () => {
  test("socket folder is 0700 and socket is 0600", async () => {
    const dir = tempDir();
    chmodSync(dir, 0o755);
    const { path } = await start(dir);
    expect(path.endsWith("ledger.sock")).toBe(true);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test("answers GET /health over the socket", async () => {
    const { path } = await start(tempDir());
    const res = await fetch("http://x/health", { unix: path });
    expect(await res.json()).toEqual({ ok: true });
  });

  test("echoes a JSON POST", async () => {
    const { path } = await start(tempDir());
    const res = await fetch("http://x/echo", {
      unix: path,
      method: "POST",
      body: JSON.stringify({ a: 1 }),
    });
    expect(await res.json()).toEqual({ a: 1 });
  });

  test("a stale socket file is replaced", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "ledger.sock"), "stale");
    const { path } = await start(dir);
    const res = await fetch("http://x/health", { unix: path });
    expect(await res.json()).toEqual({ ok: true });
  });
});

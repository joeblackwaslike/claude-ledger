import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SocketInUseError, startSocketServer } from "./socket";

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
  test("creates ledger.sock with mode 0600", async () => {
    const { path } = await start(tempDir());
    expect(path.endsWith("ledger.sock")).toBe(true);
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

  test("replaces a stale socket file", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "ledger.sock"), "stale");
    const { path } = await start(dir);
    const res = await fetch("http://x/health", { unix: path });
    expect(await res.json()).toEqual({ ok: true });
  });

  test("refuses to start when a live server owns the socket", async () => {
    const dir = tempDir();
    await start(dir);
    await expect(startSocketServer(dir, handler)).rejects.toBeInstanceOf(SocketInUseError);
  });

  test("tightens a pre-existing looser directory", async () => {
    const dir = tempDir();
    chmodSync(dir, 0o755);
    const { path } = await start(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test("quoted curl reaches it", async () => {
    const { path } = await start(tempDir());
    const proc = Bun.spawn(["sh", "-c", `curl -s --unix-socket '${path}' http://x/health`], { stdout: "pipe" });
    expect(JSON.parse(await new Response(proc.stdout).text())).toEqual({ ok: true });
  });
});

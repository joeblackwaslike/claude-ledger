import { afterEach, describe, expect, test } from "bun:test";
import { failureText, getJson, ResponseError, TransportError } from "../web/src/api";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const stubFetch = (impl: () => Promise<unknown>) => {
  globalThis.fetch = impl as unknown as typeof fetch;
};

const caught = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  );

describe("getJson", () => {
  test("returns the status and parsed body for an error answer that is JSON", async () => {
    stubFetch(async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 }));
    expect(await getJson("x")).toEqual({ status: 500, body: { error: "boom" } });
  });

  test("keeps the status when the body is not JSON", async () => {
    stubFetch(async () => new Response("<html>bad gateway</html>", { status: 503 }));
    const e = await caught(getJson("x"));
    expect(e).toBeInstanceOf(ResponseError);
    expect((e as ResponseError).status).toBe(503);
  });

  test("reports a rejected fetch as a transport failure", async () => {
    stubFetch(async () => {
      throw new TypeError("network down");
    });
    expect(await caught(getJson("x"))).toBeInstanceOf(TransportError);
  });
});

describe("failureText", () => {
  test("says unreachable only for transport failures", () => {
    expect(failureText(new TransportError("x"))).toContain("Can't reach");
  });
  test("names the status for an HTTP failure with an unreadable body", () => {
    expect(failureText(new ResponseError(503))).toBe("The service answered 503.");
    expect(failureText(new ResponseError(503))).not.toContain("Can't reach");
  });
  test("calls an unreadable successful answer a format problem", () => {
    expect(failureText(new ResponseError(200))).toContain("couldn't read");
  });
});

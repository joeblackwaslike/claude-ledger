import { describe, expect, test } from "bun:test";
import { alertMessage } from "../src/alerts";
import { macNotifier, notifyCommand } from "../src/notify";

describe("macNotifier", () => {
  test("command escapes double quotes and backslashes", () => {
    const cmd = notifyCommand('t"i\\tle', 'b"o\\dy');
    expect(cmd[0]).toBe("osascript");
    expect(cmd[2]).toBe('display notification "b\\"o\\\\dy" with title "t\\"i\\\\tle"');
  });

  test("a failing runner is logged and not thrown", () => {
    const logs: string[] = [];
    const n = macNotifier(
      () => {
        throw new Error("no osascript");
      },
      (m) => logs.push(m),
    );
    expect(() => n("t", "b")).not.toThrow();
    expect(logs.join(" ")).toContain("no osascript");
  });

  test("a runner that reports a timeout is logged and not thrown", () => {
    const logs: string[] = [];
    const n = macNotifier(
      () => {
        throw new Error("osascript timed out after 5s");
      },
      (m) => logs.push(m),
    );
    expect(() => n("t", "b")).not.toThrow();
    expect(logs.join(" ")).toContain("timed out");
  });

  test("runs the command through the injected runner", () => {
    const ran: string[][] = [];
    macNotifier((c) => ran.push(c))("t", "b");
    expect(ran).toHaveLength(1);
  });

  test("body never contains more than kind, figures and session id", () => {
    const { title, body } = alertMessage({
      kind: "runaway_rate",
      key: "sess-1",
      detail: {
        sessionId: "sess-1",
        tokens10m: 600000,
        ratePerMin: 60000,
        p95PerMin: 1000,
        prompt: "SECRET prompt",
        cwd: "/Users/joe/secret",
      },
    });
    expect(title).toBe("quota-ledger: runaway_rate");
    expect(body).toBe("tokens10m=600000 ratePerMin=60000 p95PerMin=1000 session sess-1");
    expect(body).not.toContain("SECRET");
    expect(body).not.toContain("/Users");
  });
});

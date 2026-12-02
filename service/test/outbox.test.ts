import { describe, expect, test } from "bun:test";
import { Ledger } from "../src/ledger";
import { ackNotifications, pendingNotifications, queueNotification } from "../src/outbox";

const NOW = new Date("2026-12-01T12:00:00Z");
const HOUR = 36e5;
const at = (ms: number) => new Date(NOW.getTime() + ms);

describe("notification outbox", () => {
  test("queue, pending, ack, then empty", () => {
    const l = new Ledger(":memory:");
    queueNotification(l, "pace", "Claude Ledger: spending fast", "Body one", NOW);
    queueNotification(l, "five_hour", "Claude Ledger: 5 hour limit close", "Body two", at(1000));
    const pending = pendingNotifications(l, at(2000));
    expect(pending.map((p) => p.kind)).toEqual(["pace", "five_hour"]);
    expect(pending[0]).toMatchObject({ title: "Claude Ledger: spending fast", body: "Body one" });
    ackNotifications(
      l,
      pending.map((p) => p.id),
      at(3000),
    );
    expect(pendingNotifications(l, at(4000))).toEqual([]);
  });

  test("an ack only clears the ids it names", () => {
    const l = new Ledger(":memory:");
    queueNotification(l, "pace", "a", "a", NOW);
    queueNotification(l, "pace", "b", "b", NOW);
    const [first] = pendingNotifications(l, NOW);
    ackNotifications(l, [first?.id ?? -1], NOW);
    expect(pendingNotifications(l, NOW).map((p) => p.title)).toEqual(["b"]);
  });

  test("queueing a notification prunes rows older than 7 days", () => {
    const l = new Ledger(":memory:");
    queueNotification(l, "pace", "ancient", "x", at(-8 * 24 * HOUR));
    queueNotification(l, "pace", "fresh", "y", NOW);
    const titles = l.db.query("SELECT title FROM notifications").all() as { title: string }[];
    expect(titles.map((t) => t.title)).toEqual(["fresh"]);
  });

  test("rows older than 24 hours are not returned", () => {
    const l = new Ledger(":memory:");
    queueNotification(l, "pace", "old", "old", NOW);
    queueNotification(l, "pace", "new", "new", at(20 * HOUR));
    expect(pendingNotifications(l, at(25 * HOUR)).map((p) => p.title)).toEqual(["new"]);
  });

  test("returns at most 10, oldest first", () => {
    const l = new Ledger(":memory:");
    for (let i = 0; i < 12; i++) queueNotification(l, "pace", `t${i}`, "b", at(i * 1000));
    const pending = pendingNotifications(l, at(60_000));
    expect(pending).toHaveLength(10);
    expect(pending[0]?.title).toBe("t0");
    expect(pending[9]?.title).toBe("t9");
  });

  test("an ack prunes rows older than 7 days", () => {
    const l = new Ledger(":memory:");
    queueNotification(l, "pace", "ancient", "b", NOW);
    queueNotification(l, "pace", "fresh", "b", at(8 * 24 * HOUR));
    ackNotifications(l, [], at(8 * 24 * HOUR));
    const titles = (l.db.query("SELECT title FROM notifications").all() as { title: string }[]).map(
      (r) => r.title,
    );
    expect(titles).toEqual(["fresh"]);
  });
});

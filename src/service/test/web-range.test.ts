import { afterAll, describe, expect, test } from "bun:test";
import { PRESETS, parseRange } from "../web/src/range";

const savedTz = process.env.TZ;
process.env.TZ = "America/New_York";

afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

const yesterdayPreset = PRESETS.find((p) => p.key === "yesterday");

describe("yesterday across daylight saving changes in New York", () => {
  const cases: [string, Date, Date, Date][] = [
    ["spring forward", new Date(2026, 2, 9, 15), new Date(2026, 2, 8), new Date(2026, 2, 9)],
    ["fall back", new Date(2026, 10, 2, 15), new Date(2026, 10, 1), new Date(2026, 10, 2)],
  ];

  test("the zone override is in effect", () => {
    expect(new Date(2026, 2, 8, 12).getTimezoneOffset()).toBe(240);
    expect(new Date(2026, 1, 8, 12).getTimezoneOffset()).toBe(300);
  });

  for (const [name, now, from, to] of cases) {
    test(`the preset covers the previous local calendar day after ${name}`, () => {
      expect(yesterdayPreset?.range(now.getTime())).toEqual([from.getTime(), to.getTime()]);
    });
    test(`typed yesterday covers the previous local calendar day after ${name}`, () => {
      expect(parseRange("yesterday", now.getTime())).toEqual([from.getTime(), to.getTime()]);
    });
  }
});

describe("relative ranges outside the date bounds", () => {
  const now = new Date(2026, 11, 5, 15).getTime();
  test("an absurdly long duration is rejected instead of yielding an invalid date", () => {
    expect(parseRange("1000000000d", now)).toBeNull();
    expect(parseRange("99999999999999w", now)).toBeNull();
  });
  test("a long but representable duration still parses", () => {
    expect(parseRange("3650d", now)).not.toBeNull();
  });
});

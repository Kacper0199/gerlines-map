import { outlookCopyFor } from "@gerlines/i18n/outlook";
import { describe, expect, it } from "vitest";
import { curveUntil, type DurationClass, durationLists, timeText } from "./duration-model.ts";

const { time } = outlookCopyFor("en").outlook;

describe("the durations of completed disruptions", () => {
  it("writes minutes up to two hours and hours beyond", () => {
    expect(timeText(79, time)).toBe("79 min");
    expect(timeText(120, time)).toBe("2 h");
    expect(timeText(227, time)).toBe("3 h 47 min");
  });

  it("lists the causes by the disruptions counted and keeps the groups apart", () => {
    const entry = (id: string, level: string, episodes: number) =>
      ({ id, level, episodes }) as DurationClass;
    const { causes, families } = durationLists([
      entry("infrastructure.switch", "cause", 5),
      entry("infrastructure", "family", 12),
      entry("infrastructure.signal", "cause", 7),
    ]);
    expect(causes.map(({ id }) => id)).toEqual(["infrastructure.signal", "infrastructure.switch"]);
    expect(families.map(({ id }) => id)).toEqual(["infrastructure"]);
  });

  it("cuts the curve at the edge of the axis with a point between its neighbours", () => {
    const survival = [
      { minutes: 0, share: 1 },
      { minutes: 240, share: 0.4 },
      { minutes: 480, share: 0 },
    ];
    expect(curveUntil(survival, 360).at(-1)).toEqual({ minutes: 360, share: 0.2 });
    expect(curveUntil(survival, 240)).toHaveLength(2);
    expect(curveUntil(survival, 1000)).toHaveLength(3);
  });
});

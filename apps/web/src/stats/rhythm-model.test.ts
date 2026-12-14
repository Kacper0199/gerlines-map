import { describe, expect, it } from "vitest";
import { heatBounds, heatColour, heatLevel } from "./heat.ts";
import {
  riverHours,
  weekCells,
  weekdayOf,
  worstHour,
  yearDays,
  yearValues,
} from "./rhythm-model.ts";

const cell = (
  day: string,
  hour: number,
  observedArrivals: number,
  under6: number,
  under16 = under6,
) => ({ day, hour, stops: observedArrivals + 2, cancelled: 2, observedArrivals, under6, under16 });

describe("the hours of a week", () => {
  it("sums the same weekday hour over the days and counts those days", () => {
    const cells = weekCells([cell("2025-11-03", 7, 20, 10), cell("2025-11-10", 7, 20, 20)]);
    expect(cells).toHaveLength(168);
    expect(cells[7]).toEqual({ weekday: 0, hour: 7, observed: 40, days: 2, share: 0.75 });
    expect(cells[8]?.share).toBeNull();
  });

  it("gives no share to an hour with fewer than ten arrivals", () => {
    const sunday = weekCells([cell("2025-11-09", 3, 9, 0)])[6 * 24 + 3];
    expect(sunday).toMatchObject({ observed: 9, share: null });
    expect(weekdayOf("2025-11-09")).toBe(6);
  });
});

describe("the river of a day", () => {
  it("splits each hour so that the parts add up to the observed arrivals", () => {
    const hours = riverHours([cell("2025-11-03", 17, 100, 60, 85), cell("2025-11-03", 9, 5, 0)]);
    expect(hours[17]).toMatchObject({ late6: 25, late16: 15, under6: 60, cancelled: 2 });
    expect(worstHour(hours)?.hour).toBe(17);
    expect(worstHour(riverHours([]))).toBeNull();
  });
});

describe("the year", () => {
  it("ends in the week of the last day and starts on a Monday", () => {
    const days = yearDays("2026-11-05");
    expect(days).toHaveLength(371);
    expect(weekdayOf(days[0] ?? "")).toBe(0);
    expect(days).toContain("2026-11-05");
    expect(days.at(-1)).toBe("2026-11-08");
  });

  it("takes our own recording before the collected finals and leaves unobserved days out", () => {
    const values = yearValues(
      [
        { day: "2026-10-30", punctual6: 0.8, observedArrivals: 10 },
        { day: "2026-10-31", punctual6: null, observedArrivals: 0 },
      ],
      [
        { day: "2026-10-30", share: 0.9, arrivals: 5 },
        { day: "2026-10-31", share: 0.7, arrivals: 6 },
      ],
    );
    expect(values.get("2026-10-30")).toMatchObject({ share: 0.8, source: "own" });
    expect(values.get("2026-10-31")).toMatchObject({ share: 0.7, source: "finals" });
    expect(values.has("2026-10-29")).toBe(false);
  });

  it("leaves out a day our recording holds only a fragment of", () => {
    const own = (day: string, observedArrivals: number) => ({
      day,
      punctual6: 0.5,
      observedArrivals,
    });
    const values = yearValues(
      [own("2026-11-12", 40), own("2026-11-13", 450)],
      [{ day: "2026-10-31", share: 0.9, arrivals: 370 }],
    );
    expect([...values.keys()].sort()).toEqual(["2026-10-31", "2026-11-13"]);
  });
});

describe("the heat scale", () => {
  it("splits the shown values into fifths, the lowest share the strongest", () => {
    const values = [0.5, 0.6, 0.7, 0.8, 0.9, 0.91, 0.92, 0.93, 0.94, 0.95];
    const bounds = heatBounds(values);
    expect(bounds).toEqual([0.7, 0.9, 0.92, 0.94]);
    expect(heatLevel(0.5, bounds)).toBe(4);
    expect(heatLevel(0.94, bounds)).toBe(0);
    expect(heatColour(4, 5)).toContain("100%");
    expect(heatColour(0, 5)).toContain("22%");
  });

  it("holds one class when every value is the same, and none to split without two values", () => {
    expect(heatBounds([0.9, 0.9, 0.9])).toEqual([]);
    expect(heatBounds([0.9])).toEqual([]);
    expect(heatLevel(0.9, [])).toBe(0);
  });
});

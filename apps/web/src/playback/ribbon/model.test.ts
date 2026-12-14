import type { DayRibbon, RibbonMark } from "@gerlines/schema/day-ribbon";
import { describe, expect, it } from "vitest";
import { type RenderedDay, renderedDays } from "../days.ts";
import {
  calendarMonths,
  completeness,
  groupMarks,
  newestQuarter,
  peaksOf,
  playbackKey,
  quarterAt,
  rulerKeyTarget,
  stepOver,
} from "./model.ts";

const START = Date.parse("2026-11-12T23:00:00Z") / 1000;
const HOUR = 3600;

function dayOf(hours: readonly number[]): RenderedDay {
  const windows = hours.map((hour) => ({
    start: START + hour * HOUR,
    end: START + (hour + 1) * HOUR,
    revision: "0",
    shapeEpoch: 1,
  }));
  const limits = { windowSeconds: 3600, maxAgeSeconds: 0, settleSeconds: 0 };
  return renderedDays({ windows, limits })[0] as RenderedDay;
}

const ribbon: DayRibbon = {
  date: "2026-11-13",
  at: "2026-11-13T00:40:00.000Z",
  start: "2026-11-12T23:00:00.000Z",
  stepSeconds: 900,
  quarters: [
    null,
    { running: 10, measured: 0, late: 0 },
    { running: 20, measured: 10, late: 4 },
    ...new Array(93).fill(null),
  ],
  elapsed: 3,
  recorded: 2,
  marks: [],
  warningsRecorded: true,
  warningsCredit: "Quelle: Deutscher Wetterdienst",
};

describe("the figures of a quarter hour", () => {
  it("finds the quarter hour of an instant and the newest one", () => {
    expect(quarterAt(ribbon, START + 2000)).toEqual({
      at: START + 1800,
      quarter: ribbon.quarters[2],
    });
    expect(quarterAt(ribbon, START - 10)).toBeNull();
    expect(newestQuarter(ribbon)?.at).toBe(START + 1800);
    expect(peaksOf(ribbon)).toEqual({ running: 20, share: 0.4 });
  });
});

describe("groupMarks", () => {
  it("joins marks whose targets would overlap and keeps the others apart", () => {
    const mark = (hour: number): RibbonMark => ({
      kind: "warning",
      at: new Date((START + hour * HOUR) * 1000).toISOString(),
      edge: "begins",
      level: 1,
      eventCode: "22",
      names: [],
    });
    const marks = [0, 0.5, 6, 6.4, 6.9, 20].map(mark);
    const groups = groupMarks(marks, dayOf([0]), 800);
    expect(groups.map((group) => group.marks.length)).toEqual([2, 3, 1]);
    for (const [index, group] of groups.entries()) {
      const next = groups[index + 1];
      if (next) expect((next.fraction - group.fraction) * 800).toBeGreaterThanOrEqual(24);
    }
  });
});

describe("stepOver", () => {
  const day = dayOf([10, 11, 14]);
  const at = (hour: number) => START + hour * HOUR;

  it("steps inside a stretch and over a gap, and stops at the ends", () => {
    expect(stepOver(day, at(10.5), 300)).toBe(at(10.5) + 300);
    expect(stepOver(day, at(12) - 1, 300)).toBe(at(14));
    expect(stepOver(day, at(14), -300)).toBe(at(12) - 1);
    expect(stepOver(day, at(15) - 1, 300)).toBeNull();
    expect(stepOver(day, at(10), -300)).toBeNull();
  });
});

describe("playbackKey", () => {
  it("knows the keys of the dock and no others", () => {
    expect(playbackKey(" ")).toEqual({ do: "toggle" });
    expect(playbackKey("K")).toEqual({ do: "toggle" });
    expect(playbackKey("j")).toEqual({ do: "step", by: -300 });
    expect(playbackKey("ArrowRight")).toEqual({ do: "step", by: 60 });
    expect(playbackKey("Home")).toEqual({ do: "start" });
    expect(playbackKey("End")).toEqual({ do: "end" });
    expect(playbackKey("x")).toBeNull();
  });

  it("takes five minutes for an arrow with Shift", () => {
    expect(playbackKey("ArrowLeft", true)).toEqual({ do: "step", by: -300 });
    expect(playbackKey("ArrowRight", true)).toEqual({ do: "step", by: 300 });
    expect(playbackKey("l", true)).toEqual({ do: "step", by: 300 });
  });
});

describe("rulerKeyTarget", () => {
  const day = dayOf([10, 11, 14]);
  const at = (hour: number) => START + hour * HOUR;

  it("moves a minute, five with Shift, an hour by page, over gaps", () => {
    expect(rulerKeyTarget(day, at(10.5), "ArrowRight", false)).toBe(at(10.5) + 60);
    expect(rulerKeyTarget(day, at(10.5), "ArrowUp", false)).toBe(at(10.5) + 60);
    expect(rulerKeyTarget(day, at(10.5), "ArrowLeft", true)).toBe(at(10.5) - 300);
    expect(rulerKeyTarget(day, at(10.5), "ArrowDown", true)).toBe(at(10.5) - 300);
    expect(rulerKeyTarget(day, at(10.5), "PageUp", false)).toBe(at(11.5));
    expect(rulerKeyTarget(day, at(11.5), "PageUp", false)).toBe(at(12) - 1);
    expect(rulerKeyTarget(day, at(12) - 1, "PageUp", false)).toBe(at(14));
    expect(rulerKeyTarget(day, at(14.5), "PageDown", false)).toBe(at(14));
  });

  it("goes to the first and the last playable second", () => {
    expect(rulerKeyTarget(day, at(11), "Home", false)).toBe(at(10));
    expect(rulerKeyTarget(day, at(11), "End", false)).toBe(at(15) - 1);
  });

  it("stays where it is at an end and ignores other keys", () => {
    expect(rulerKeyTarget(day, at(10), "ArrowLeft", false)).toBe(at(10));
    expect(rulerKeyTarget(day, at(15) - 1, "PageUp", false)).toBe(at(15) - 1);
    expect(rulerKeyTarget(day, at(11), "Enter", false)).toBeNull();
  });
});

describe("the calendar", () => {
  it("lays the month out from Monday and names how much of a day is ready", () => {
    const day = dayOf([10, 11, 14]);
    const [month] = calendarMonths([day]);
    expect(month?.key).toBe("2026-11");
    expect(month?.weeks[0]?.map((cell) => cell?.dayOfMonth ?? null)).toEqual([
      ...new Array(6).fill(null),
      1,
    ]);
    expect(month?.weeks.flat().find((cell) => cell?.day)?.key).toBe("2026-11-13");
    expect(completeness(day)).toEqual({ ready: 3, of: 24 });
  });
});

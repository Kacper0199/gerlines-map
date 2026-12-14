import { describe, expect, it } from "vitest";
import type { WindowList, WindowSummary } from "../live/playback/window-index.ts";
import {
  dayFraction,
  dayOfInstant,
  dayTicks,
  instantAtFraction,
  playedDay,
  renderedDays,
  snapToRendered,
  spansOf,
} from "./days.ts";

const HOUR = 3600;
const at = (iso: string) => Date.parse(iso) / 1000;

function list(...starts: number[]): WindowList {
  const windows: WindowSummary[] = starts.map((start) => ({
    start,
    end: start + HOUR,
    revision: "0123456789ab",
    shapeEpoch: 1,
  }));
  return {
    windows,
    limits: { windowSeconds: HOUR, maxAgeSeconds: 7 * 86_400, settleSeconds: 1800 },
  };
}

const NOV_13 = at("2026-11-12T23:00:00Z");

describe("renderedDays", () => {
  it("groups the rendered hours by Berlin day, newest day first, whatever the device clock says", () => {
    const days = renderedDays(
      list(NOV_13 + 16 * HOUR, NOV_13 + 17 * HOUR, NOV_13 + 30 * HOUR, NOV_13 - 2 * HOUR),
    );
    expect(days.map((day) => day.key)).toEqual(["2026-11-14", "2026-11-13", "2026-11-12"]);
    expect(days[1]?.hours).toEqual([NOV_13 + 16 * HOUR, NOV_13 + 17 * HOUR]);
  });

  it("bounds a winter day by its two Berlin midnights, 24 hours apart", () => {
    const [day] = renderedDays(list(NOV_13 + 16 * HOUR));
    expect(day?.start).toBe(NOV_13);
    expect(day?.end).toBe(NOV_13 + 24 * HOUR);
  });

  it("gives the day the clocks go back 25 hours and the day they go forward 23", () => {
    const [autumn] = renderedDays(list(at("2026-10-25T10:00:00Z")));
    expect(autumn?.key).toBe("2026-10-25");
    expect(((autumn?.end ?? 0) - (autumn?.start ?? 0)) / HOUR).toBe(25);
    const [spring] = renderedDays(list(at("2026-03-29T10:00:00Z")));
    expect(((spring?.end ?? 0) - (spring?.start ?? 0)) / HOUR).toBe(23);
  });

  it("is empty for an empty list", () => {
    expect(renderedDays(list())).toEqual([]);
  });
});

describe("the ruler of a day", () => {
  const [day] = renderedDays(
    list(NOV_13 + 6 * HOUR, NOV_13 + 7 * HOUR, NOV_13 + 8 * HOUR, NOV_13 + 16 * HOUR),
  );
  if (!day) throw new Error("no day");

  it("joins neighbouring hours into one playable stretch", () => {
    expect(spansOf(day)).toEqual([
      { from: NOV_13 + 6 * HOUR, to: NOV_13 + 9 * HOUR },
      { from: NOV_13 + 16 * HOUR, to: NOV_13 + 17 * HOUR },
    ]);
  });

  it("keeps an instant inside a rendered hour and moves any other to the nearest playable second", () => {
    expect(snapToRendered(day, NOV_13 + 7 * HOUR + 120)).toBe(NOV_13 + 7 * HOUR + 120);
    expect(snapToRendered(day, NOV_13 + 2 * HOUR)).toBe(NOV_13 + 6 * HOUR);
    expect(snapToRendered(day, NOV_13 + 10 * HOUR)).toBe(NOV_13 + 9 * HOUR - 1);
    expect(snapToRendered(day, NOV_13 + 15 * HOUR)).toBe(NOV_13 + 16 * HOUR);
    expect(snapToRendered(day, NOV_13 + 23 * HOUR)).toBe(NOV_13 + 17 * HOUR - 1);
  });

  it("has nothing to snap to on a day without rendered hours", () => {
    expect(snapToRendered({ ...day, hours: [] }, NOV_13)).toBeNull();
  });

  it("ticks every whole hour with the hour of the Berlin clock", () => {
    const ticks = dayTicks(day);
    expect(ticks).toHaveLength(24);
    expect(ticks[0]).toEqual({ at: NOV_13, hour: 0 });
    expect(ticks[15]?.hour).toBe(15);
  });

  it("repeats hour 2 on the day the clocks go back", () => {
    const [autumn] = renderedDays(list(at("2026-10-25T10:00:00Z")));
    if (!autumn) throw new Error("no day");
    expect(
      dayTicks(autumn)
        .slice(0, 5)
        .map((tick) => tick.hour),
    ).toEqual([0, 1, 2, 2, 3]);
  });

  it("maps instants to fractions of the ruler and back", () => {
    expect(dayFraction(day, NOV_13)).toBe(0);
    expect(dayFraction(day, NOV_13 + 12 * HOUR)).toBe(0.5);
    expect(dayFraction(day, NOV_13 + 99 * HOUR)).toBe(1);
    expect(instantAtFraction(day, 0.5)).toBe(NOV_13 + 12 * HOUR);
    expect(instantAtFraction(day, 2)).toBe(NOV_13 + 24 * HOUR - 1);
  });

  it("shows a playback that ended at midnight on the day it played, not on the next", () => {
    const [next, played] = renderedDays(
      list(NOV_13 + 22 * HOUR, NOV_13 + 23 * HOUR, NOV_13 + 24 * HOUR),
    );
    if (!next || !played) throw new Error("two days");
    const midnight = NOV_13 + 24 * HOUR;
    expect(dayOfInstant([next, played], midnight)?.key).toBe("2026-11-14");
    expect(playedDay([next, played], { position: midnight, phase: "ended" })?.key).toBe(
      "2026-11-13",
    );
    expect(playedDay([played], { position: midnight, phase: "ended" })?.key).toBe("2026-11-13");
    expect(playedDay([next, played], { position: midnight, phase: "playing" })?.key).toBe(
      "2026-11-14",
    );
  });

  it("finds the day of an instant", () => {
    expect(dayOfInstant([day], NOV_13 + 5)?.key).toBe("2026-11-13");
    expect(dayOfInstant([day], NOV_13 - 5)).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { Timetable } from "../realtime/timetable.ts";
import { dayMatchers } from "./link-days.ts";

function timetable(feedVersionId: number): Timetable {
  return new Timetable({
    feedVersionId,
    feedVersion: `v${feedVersionId}`,
    publishedOn: "2026-11-02",
    trips: [],
    calendars: new Map(),
    routes: new Map(),
    stopPoints: new Map(),
    stopPlaces: new Map(),
    delfiStopPoints: new Map(),
    delfiStopPlaces: new Map(),
  });
}

describe("dayMatchers", () => {
  it("loads the timetables each day reads, once while they do not change, and none for a day without one", async () => {
    const versions: Record<string, number[]> = {
      "2026-11-08": [2],
      "2026-11-09": [2],
      "2026-11-10": [2, 3],
      "2026-11-11": [],
    };
    const loads: number[][] = [];
    const matcherFor = dayMatchers(
      async (day) => versions[day] ?? [],
      async (ids) => {
        loads.push([...ids]);
        return ids.map(timetable);
      },
    );
    const first = await matcherFor("2026-11-08");
    expect(await matcherFor("2026-11-09")).toBe(first);
    const third = await matcherFor("2026-11-10");
    expect(third).not.toBe(first);
    expect(third?.versions()).toEqual(["v2", "v3"]);
    expect(await matcherFor("2026-11-11")).toBeNull();
    expect(loads).toEqual([[2], [2, 3]]);
  });

  it("lets go of the earlier matcher before it loads the next versions, so a failed load holds none", async () => {
    const versions: Record<string, number[]> = { "2026-11-08": [2], "2026-11-09": [2, 3] };
    const loads: number[][] = [];
    const matcherFor = dayMatchers(
      async (day) => versions[day] ?? [],
      async (ids) => {
        loads.push([...ids]);
        if (ids.length > 1) throw new Error("out of memory");
        return ids.map(timetable);
      },
    );
    const first = await matcherFor("2026-11-08");
    await expect(matcherFor("2026-11-09")).rejects.toThrow("out of memory");
    const again = await matcherFor("2026-11-08");
    expect(again).not.toBe(first);
    expect(loads).toEqual([[2], [2, 3], [2]]);
  });
});

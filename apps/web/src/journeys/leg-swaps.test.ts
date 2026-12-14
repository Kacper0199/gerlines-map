import type { Journey, TransitLeg } from "@gerlines/schema/journeys";
import { describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures.ts";
import { transitLegs } from "./journey-view.ts";
import type { JourneySearch } from "./journeys-client.ts";
import {
  alternativesSearch,
  fittingLegs,
  hasSwappableLegs,
  legWindow,
  replaceLeg,
  stationStopId,
} from "./leg-swaps.ts";

const journeys = FIXTURES.viaErfurt.journeys;
const journey = journeys[0] as Journey;
const [first, second] = transitLegs(journey) as [TransitLeg, TransitLeg];
const direct = (leg: TransitLeg): Journey => ({ ...journey, legs: [leg], transfers: 0 });
const lastLegs = journeys.map((item) => direct(transitLegs(item).at(-1) as TransitLeg));
const clock = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString().slice(11, 16);

const SEARCH: JourneySearch = {
  from: "de:11000:900003201",
  to: "de:09162:100",
  time: "2026-11-17T06:00:00.000Z",
  arriveBy: false,
  categories: null,
  operator: null,
  via: "de:16051:8010101",
  viaStay: 60,
  preset: "fast",
  transferBuffer: 10,
};

describe("legWindow", () => {
  it("keeps the stay asked for at a stop on the way", () => {
    expect(clock(legWindow(journey, 2, 0).earliestDeparture)).toBe("09:33");
    expect(legWindow(journey, 2, 0).latestArrival).toBeNull();
    expect(clock(legWindow(journey, 0, 0).latestArrival)).toBe("09:14");
  });

  it("keeps the walk and the transfer buffer at every other change", () => {
    const plain = { ...journey, via: undefined } as Journey;
    expect(clock(legWindow(plain, 2, 0).earliestDeparture)).toBe("08:38");
    expect(clock(legWindow(plain, 2, 10).earliestDeparture)).toBe("08:48");
    const noWalk = { ...plain, legs: [first, second] };
    expect(clock(legWindow(noWalk, 1, 0).earliestDeparture)).toBe("08:35");
  });
});

describe("alternativesSearch", () => {
  it("asks for direct trains between the stations of the leg, without the options of the journey", () => {
    const last = alternativesSearch(SEARCH, second, legWindow(journey, 2, 0));
    expect(last).toMatchObject({
      from: "de:16051:8010101",
      to: "de:09162:100",
      time: "2026-11-17T09:33:00.000Z",
      arriveBy: false,
      via: null,
      transferBuffer: 0,
      maxChanges: 0,
      preset: "all",
    });
    const before = alternativesSearch(SEARCH, first, legWindow(journey, 0, 0));
    expect(before).toMatchObject({ time: "2026-11-17T09:14:00.000Z", arriveBy: true });
    expect(
      alternativesSearch({ ...SEARCH, preset: "regional" }, second, legWindow(journey, 2, 0)),
    ).toMatchObject({ preset: "regional" });
  });

  it("names the station of a platform and keeps other ids", () => {
    expect(stationStopId("de:11000:900003200:2:53")).toBe("de:11000:900003200");
    expect(stationStopId("ch:1:sloid:10")).toBe("ch:1:sloid:10");
    const unnamed = { ...second, from: { ...second.from, stopId: null } };
    expect(alternativesSearch(SEARCH, unnamed, legWindow(journey, 2, 0))).toBeNull();
  });
});

describe("fittingLegs", () => {
  it("leaves out the train itself, cancelled trains, journeys with a change and what misses the window", () => {
    const window = legWindow(journey, 2, 0);
    const departures = (legs: readonly TransitLeg[]) =>
      legs.map((leg) => leg.departure.slice(11, 16));
    const all = fittingLegs(lastLegs, second, window);
    expect(departures(all)).not.toContain("10:14");
    expect(all.every((leg) => Date.parse(leg.departure) >= (window.earliestDeparture ?? 0))).toBe(
      true,
    );
    expect(fittingLegs(journeys, second, window)).toEqual([]);
    const cancelled = lastLegs.map((item) =>
      direct({ ...(item.legs[0] as TransitLeg), cancelled: true }),
    );
    expect(fittingLegs(cancelled, second, window)).toEqual([]);
    expect(
      fittingLegs(lastLegs, second, {
        earliestDeparture: null,
        latestArrival: Date.parse("2026-11-17T13:00:00Z"),
      }),
    ).toEqual([]);
  });
});

describe("replaceLeg", () => {
  const next = transitLegs(journeys[1] as Journey).at(-1) as TransitLeg;
  const swapped = replaceLeg(journey, 2, next);

  it("moves the arrival, the length, the stay at the stop on the way and drops the tags", () => {
    expect(swapped.id).toBe(journey.id);
    expect(swapped.departure).toBe(journey.departure);
    expect(swapped.arrival).toBe(next.arrival);
    expect(swapped.durationS).toBe(
      (Date.parse(next.arrival) - Date.parse(journey.departure)) / 1000,
    );
    expect(swapped.tags).toEqual([]);
    expect(swapped.via?.[0]).toMatchObject({
      departure: next.departure,
      stayS: (Date.parse(next.departure) - Date.parse(first.arrival)) / 1000,
    });
  });

  it("keeps the walk right after the train before it", () => {
    const walk = swapped.legs[1];
    expect(walk).toMatchObject({ kind: "walk", departure: first.arrival, durationS: 300 });
    expect(walk?.to).toEqual(next.from);
  });

  it("leaves a walk and a journey of one train alone", () => {
    expect(replaceLeg(journey, 1, next)).toBe(journey);
    expect(hasSwappableLegs(journey)).toBe(true);
    expect(hasSwappableLegs(direct(first))).toBe(false);
  });
});

import { type LineTripCall, LineTrips } from "@gerlines/schema/line-runs";
import { describe, expect, it } from "vitest";
import example from "../../../../packages/schema/examples/line-trips.json" with { type: "json" };
import { namedStops } from "./diagram.ts";
import { axisStopsOf, directionAxisOf, runningAt, secondsOfDay } from "./marey.ts";

const STOPS = [
  { stopPlaceId: "84892393-d4a0-58f6-8ebf-ffc0ea51c474", name: "A", distanceM: 0 },
  { stopPlaceId: "59d8d662-afe2-574a-bd61-fd06c6d1875c", name: "B", distanceM: 10_000 },
  { stopPlaceId: "30a23232-6791-5f12-b051-9eeb831b14e8", name: "C", distanceM: 40_000 },
];

function call(stop: number, over: Partial<LineTripCall>): LineTripCall {
  return {
    stop,
    scheduledArrivalS: null,
    scheduledDepartureS: null,
    arrivalS: null,
    departureS: null,
    kind: "none",
    cancelled: false,
    ...over,
  };
}

function trips(list: LineTrips["trips"]): LineTrips {
  return {
    lineId: "re1.test",
    name: "RE 1",
    at: "2026-11-07T10:00:00.000Z",
    serviceDate: "2026-11-07",
    dayStart: "2026-11-06T23:00:00.000Z",
    axis: STOPS,
    axisKind: "measured",
    total: list.length,
    trips: list,
  };
}

const LATE = {
  tripInstanceId: "9a50b337-963c-5c8c-8792-3b6e9669ead6",
  title: "RE1",
  trainNumber: "73794",
  direction: 0 as const,
  cancelled: false,
  offAxis: 0,
  calls: [
    call(0, { scheduledDepartureS: 36_000, departureS: 36_000, kind: "happened" }),
    call(1, {
      scheduledArrivalS: 36_600,
      scheduledDepartureS: 36_720,
      arrivalS: 36_960,
      departureS: 37_080,
      kind: "happened",
    }),
    call(2, { scheduledArrivalS: 38_400, arrivalS: 38_760, kind: "predicted" }),
  ],
};

const PLANNED_ONLY = {
  ...LATE,
  tripInstanceId: "2234d3a2-3b21-585c-89aa-cc410cd1ac95",
  direction: 1 as const,
  calls: [
    call(2, { scheduledDepartureS: 36_000 }),
    call(1, { scheduledArrivalS: 37_800, scheduledDepartureS: 37_800 }),
    call(0, { scheduledArrivalS: 38_400 }),
  ],
};

describe("axisStopsOf", () => {
  it("places the stops by their distance from the first", () => {
    const stops = axisStopsOf(trips([LATE]));
    expect(stops.map((stop) => stop.x)).toEqual([0, 0.25, 1]);
    expect(stops.map((stop) => stop.name)).toEqual(["A", "B", "C"]);
  });

  it("spaces the stops evenly on a line without measured distances", () => {
    const flat = { ...trips([LATE]), axis: STOPS.map((stop) => ({ ...stop, distanceM: 0 })) };
    expect(axisStopsOf(flat).map((stop) => stop.x)).toEqual([0, 0.5, 1]);
  });

  it("reads the recorded answer of the API from 0 to 1", () => {
    const stops = axisStopsOf(LineTrips.parse(example));
    expect(stops[0]?.x).toBe(0);
    expect(stops[stops.length - 1]?.x).toBe(1);
  });
});

describe("runningAt", () => {
  const day = trips([LATE, PLANNED_ONLY]);

  it("holds a run at its stop while it waits and moves it by the share of the running time", () => {
    const at = (seconds: number) => runningAt(trips([LATE]), seconds)[0];
    expect(at(36_000)?.distanceM).toBe(0);
    expect(at(36_480)?.distanceM).toBeCloseTo(5000, 6);
    expect(at(37_000)?.distanceM).toBe(10_000);
    expect(at(37_920)?.distanceM).toBeCloseTo(25_000, 6);
    expect(at(38_760)?.distanceM).toBe(40_000);
  });

  it("never moves a run backwards as time goes on", () => {
    let before = -1;
    for (let seconds = 36_000; seconds <= 38_760; seconds += 20) {
      const distance = runningAt(trips([LATE]), seconds)[0]?.distanceM ?? -1;
      expect(distance).toBeGreaterThanOrEqual(before);
      before = distance;
    }
  });

  it("lists only the runs under way", () => {
    expect(runningAt(day, 35_000)).toEqual([]);
    expect(runningAt(day, 36_300).map((train) => train.direction)).toEqual([0, 1]);
    expect(runningAt(day, 38_500).map((train) => train.direction)).toEqual([0]);
    expect(runningAt(trips([{ ...LATE, cancelled: true }]), 36_300)).toEqual([]);
  });

  it("carries the delay known and none for a run placed by the timetable", () => {
    const [late, planned] = runningAt(day, 37_200);
    expect(late).toMatchObject({ delayS: 360, tone: "major" });
    expect(planned).toMatchObject({ delayS: null, tone: null });
    expect(planned?.distanceM).toBeCloseTo(20_000, 6);
  });
});

describe("secondsOfDay", () => {
  it("counts from the start of the service day", () => {
    expect(
      secondsOfDay({ dayStart: "2026-11-06T23:00:00.000Z" }, Date.parse("2026-11-07T09:00:00Z")),
    ).toBe(36_000);
  });
});

describe("the axis of the direction shown", () => {
  const stop = (stopPlaceId: string, name: string, lon: number, distanceM: number | null) => ({
    stopPlaceId,
    name,
    lon,
    lat: 51,
    distanceM,
    arrivalOffsetS: null,
    departureOffsetS: null,
    share: null,
  });
  const KOELN = stop("84892393-d4a0-58f6-8ebf-ffc0ea51c474", "Köln Hbf", 7, 0);
  const HAMM = stop("59d8d662-afe2-574a-bd61-fd06c6d1875c", "Hamm (Westf) Hbf", 8, 100_000);
  const BERLIN = stop("30a23232-6791-5f12-b051-9eeb831b14e8", "Berlin Hbf", 13, 500_000);
  const toBerlin = { stops: [KOELN, HAMM, BERLIN] };

  it("runs from the direction's own first stop to its last, as the line head names them", () => {
    const axis = directionAxisOf(toBerlin, false);
    expect(namedStops(axis).map((entry) => entry.name)).toEqual(["Köln Hbf", "Berlin Hbf"]);
    expect(axis.map((entry) => entry.x)).toEqual([0, 0.2, 1]);
  });

  it("lies the way the first direction runs, so the map and the strip still agree", () => {
    const axis = directionAxisOf(toBerlin, true);
    expect(axis.map((entry) => [entry.name, entry.x])).toEqual([
      ["Köln Hbf", 1],
      ["Hamm (Westf) Hbf", 0.8],
      ["Berlin Hbf", 0],
    ]);
  });

  it("measures straight between the stops where the track has no distances", () => {
    const axis = directionAxisOf(
      { stops: [{ ...KOELN, distanceM: null }, { ...HAMM, distanceM: null }, BERLIN] },
      false,
    );
    expect(axis[0]?.x).toBe(0);
    expect(axis[1]?.x).toBeCloseTo(1 / 6, 5);
    expect(axis[2]?.x).toBe(1);
  });
});

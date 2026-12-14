import type { StopTimeObservation, TripObservation } from "@gerlines/schema";
import { serviceInstant } from "@gerlines/schema/service-day";
import { describe, expect, it } from "vitest";
import { type MatchedTrip, Matcher } from "./matcher.ts";
import { type StaticTrip, Timetable } from "./timetable.ts";

const DATE = "2026-10-25";
const H = 3600;
const place = (eva: number) => `00000000-0000-5000-8000-${String(eva).padStart(12, "0")}`;
const FRANKFURT = 8000105;
const MANNHEIM = 8000244;
const STUTTGART = 8000096;
const KARLSRUHE = 8000191;

function trip(
  tripKey: string,
  evas: number[],
  times: number[],
  extra: Partial<StaticTrip> = {},
): StaticTrip {
  return {
    tripKey,
    routeKey: "R",
    serviceKey: "S",
    operatorId: "op",
    trainNumber: null,
    categoryCode: "hsr",
    isForeign: false,
    stopPoints: evas.map((eva) => `p${eva}`),
    stopPlaces: evas.map(place),
    stopSequences: Int32Array.from(evas, (_, index) => index),
    arrivals: Int32Array.from(times),
    departures: Int32Array.from(times, (time) => time + 120),
    ...extra,
  };
}

function timetable(trips: StaticTrip[]): Timetable {
  const evas = [FRANKFURT, MANNHEIM, STUTTGART, KARLSRUHE];
  return new Timetable({
    feedVersionId: 1,
    feedVersion: "v1",
    publishedOn: "2026-10-19",
    trips,
    calendars: new Map([
      [
        "S",
        {
          weekdays: 127,
          startDate: "2026-01-01",
          endDate: "2026-12-31",
          added: new Set(),
          removed: new Set(),
        },
      ],
    ]),
    routes: new Map(),
    stopPoints: new Map(
      evas.map((eva) => [`p${eva}`, { stopPlaceId: place(eva), platform: null }]),
    ),
    stopPlaces: new Map(
      evas.map((eva) => [
        place(eva),
        { name: String(eva), eva, uic: null, lon: null, lat: null, countryCode: "DE", dhid: null },
      ]),
    ),
    delfiStopPoints: new Map(),
    delfiStopPlaces: new Map(),
  });
}

const at = (seconds: number) => serviceInstant(DATE, seconds) / 1000;

/** A planned IRIS stop without any change, as a stop that carries only messages is. */
function planned(
  eva: number,
  arrival: number | null,
  departure: number | null,
): StopTimeObservation {
  return {
    stopSequence: null,
    stop: { kind: "uic", code: eva },
    arrival: null,
    departure: null,
    relationship: "no_data",
    assignedStop: null,
    scheduled: {
      arrival: arrival === null ? null : at(arrival),
      departure: departure === null ? null : at(departure),
    },
  };
}

function iris(
  trainNumber: string | null,
  stops: StopTimeObservation[],
  longDistance: boolean | null,
  categoryLabel: string | null,
): TripObservation {
  return {
    kind: "trip",
    source: "db-iris",
    entityId: "7-2610251800",
    observedAt: serviceInstant(DATE, 20 * H),
    feedTimestamp: null,
    updateTimestamp: null,
    sourceTripId: "7-2610251800",
    routeId: null,
    directionId: null,
    startDate: DATE,
    startTime: "18:00:00",
    trainNumber,
    categoryLabel,
    longDistance,
    relationship: "scheduled",
    vehicleId: null,
    vehicleLabel: null,
    delaySeconds: null,
    stops,
  };
}

const REGIONAL = trip("RE4543", [MANNHEIM, KARLSRUHE, FRANKFURT], [21 * H, 22 * H, 23 * H], {
  trainNumber: "4543",
  categoryCode: "rfast",
});
const ICE = trip("ICE990", [STUTTGART, MANNHEIM, FRANKFURT], [21 * H, 22 * H, 23 * H], {
  trainNumber: "990",
});

describe("Matcher.matchIrisEveryCategory", () => {
  it("links a regional run that stop events leave out of scope, and places every stop it is given", () => {
    const matcher = new Matcher(timetable([REGIONAL]));
    const observation = iris(
      "4543",
      [planned(MANNHEIM, null, 21 * H + 120), planned(FRANKFURT, 23 * H, null)],
      false,
      "RE",
    );
    expect(matcher.match(observation)).toMatchObject({
      kind: "out_of_scope",
      reason: "iris_not_long_distance",
    });
    const link = matcher.matchIrisEveryCategory(observation);
    expect(link.outcome).toMatchObject({ kind: "matched", method: "train_number" });
    const matched = link.outcome as MatchedTrip;
    expect(matched.run.trip.tripKey).toBe("RE4543");
    expect(matched.placements.map((placement) => placement.index)).toEqual([0, 2]);
    expect(matched.placements.map((placement) => placement.observed)).toEqual(observation.stops);
    expect(link).toMatchObject({ competitors: 0, decidedBy: "only_candidate" });
  });

  it("gives the same run as the stop event match for a long-distance train", () => {
    const matcher = new Matcher(timetable([ICE, REGIONAL]));
    const observation = iris("990", [planned(FRANKFURT, 23 * H, null)], true, "ICE");
    const stopEvents = matcher.match(observation) as MatchedTrip;
    const link = matcher.matchIrisEveryCategory(observation).outcome as MatchedTrip;
    expect(link.run.instanceId).toBe(stopEvents.run.instanceId);
    expect(link.method).toBe(stopEvents.method);
    expect(link.placements.map((placement) => placement.index)).toEqual([2]);
  });

  it("says a run was chosen by more stops when another run of the number calls at fewer", () => {
    const short = trip("ICE990b", [KARLSRUHE, FRANKFURT], [22 * H + 1800, 23 * H], {
      trainNumber: "990",
      operatorId: "other",
    });
    const link = new Matcher(timetable([ICE, short])).matchIrisEveryCategory(
      iris("990", [planned(MANNHEIM, 22 * H, null), planned(FRANKFURT, 23 * H, null)], true, "ICE"),
    );
    expect((link.outcome as MatchedTrip).run.trip.tripKey).toBe("ICE990");
    expect(link).toMatchObject({ competitors: 1, decidedBy: "more_stops" });
  });

  it("says a run was chosen by the kind IRIS names when another fits as many stops", () => {
    const regional = trip("RB990", [MANNHEIM, FRANKFURT], [22 * H, 23 * H], {
      trainNumber: "990",
      categoryCode: "reg",
      operatorId: "other",
    });
    const link = new Matcher(timetable([ICE, regional])).matchIrisEveryCategory(
      iris("990", [planned(FRANKFURT, 23 * H, null)], true, "ICE"),
    );
    expect((link.outcome as MatchedTrip).run.trip.tripKey).toBe("ICE990");
    expect(link).toMatchObject({ competitors: 1, decidedBy: "kind" });
  });

  it("links nothing between two trains of the same number, kind and time and counts both", () => {
    const twin = trip("ICE990b", [MANNHEIM, FRANKFURT], [22 * H + 600, 23 * H], {
      trainNumber: "990",
      operatorId: "other",
    });
    const link = new Matcher(timetable([ICE, twin])).matchIrisEveryCategory(
      iris("990", [planned(FRANKFURT, 23 * H, null)], true, "ICE"),
    );
    expect(link.outcome).toMatchObject({ kind: "unmatched", reason: "ambiguous_train_number" });
    expect(link).toMatchObject({ competitors: 2, decidedBy: null });
  });

  it("weighs the runs without a number near the stops when IRIS names none", () => {
    const flix = trip("FLX", [STUTTGART, MANNHEIM, FRANKFURT], [20 * H, 21 * H, 22 * H], {
      categoryCode: "ld",
    });
    const bus = trip("FLX2", [MANNHEIM, KARLSRUHE], [21 * H, 22 * H], { categoryCode: "ld" });
    const link = new Matcher(timetable([flix, bus])).matchIrisEveryCategory(
      iris(null, [planned(MANNHEIM, 21 * H, null), planned(FRANKFURT, 22 * H, null)], true, null),
    );
    expect(link.outcome).toMatchObject({ kind: "matched", method: "stops_and_times" });
    expect((link.outcome as MatchedTrip).run.trip.tripKey).toBe("FLX");
    expect(link).toMatchObject({ competitors: 1, decidedBy: "more_stops" });
  });

  it("reports why nothing matched", () => {
    const link = new Matcher(timetable([ICE])).matchIrisEveryCategory(
      iris("990", [planned(FRANKFURT, 23 * H + 600, null)], true, "ICE"),
    );
    expect(link.outcome).toMatchObject({ kind: "unmatched", reason: "train_number_times_differ" });
    expect(link).toMatchObject({ competitors: 0, decidedBy: null });
  });
});

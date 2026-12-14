import { JourneyVia } from "@gerlines/schema/journeys";
import { describe, expect, it } from "vitest";
import { loadPlanFixture } from "../router/fixtures.ts";
import type { MotisItinerary, MotisLeg, MotisPlace } from "../router/motis.ts";
import { underStation, type ViaAsk, viaVisits } from "./via.ts";

const PREFIX = "de-DELFI_";
const BERLIN = "de:11000:900003201";
const MUENCHEN = "de:09162:100";
const ERFURT = "de:16051:8010101";
const NUERNBERG = "de:09564:510";
const OBERBETTINGEN = "de:07233:30669";
const OBERBETTINGEN_ROW = "de:07233:30669:2:2_G";

const ask = (stopId: string, stayMinutes: number, routerStopId = stopId): ViaAsk => ({
  stopId,
  routerStopId,
  stayMinutes,
});

function visitsOf(
  fixture: string,
  asks: readonly ViaAsk[],
  stopName?: (id: string) => string | null,
) {
  return loadPlanFixture(fixture).itineraries.map((itinerary) =>
    viaVisits(itinerary, asks, { prefix: PREFIX, stopName }),
  );
}

describe("viaVisits on recorded MOTIS answers (Tuesday 2026-11-17)", () => {
  it("finds the change at Erfurt Hbf with a stay of at least 60 minutes in every journey", () => {
    const visits = visitsOf("motis-plan-berlin-muenchen-via-erfurt-60.json", [ask(ERFURT, 60)]);
    expect(visits).toHaveLength(5);
    for (const [visit] of visits) {
      expect(JourneyVia.parse(visit)).toEqual(visit);
      expect(visit).toMatchObject({
        stopId: ERFURT,
        minimumStayS: 3600,
        found: true,
        name: "Erfurt Hbf",
        inTrain: false,
      });
      expect(visit?.stayS).toBeGreaterThanOrEqual(3600);
      expect(Date.parse(visit?.departure ?? "") - Date.parse(visit?.arrival ?? "")).toBe(
        (visit?.stayS ?? 0) * 1000,
      );
    }
    expect(visits[0]?.[0]).toMatchObject({
      arrival: "2026-11-17T08:33:00Z",
      departure: "2026-11-17T10:14:00Z",
      stayS: 6060,
    });
  });

  it("finds Erfurt Hbf as a stop the ICE calls at when a stay of 0 lets the journey stay in the train", () => {
    const visits = visitsOf("motis-plan-berlin-muenchen-via-erfurt-0.json", [ask(ERFURT, 0)]);
    for (const [visit] of visits) {
      expect(visit).toMatchObject({
        found: true,
        inTrain: true,
        name: "Erfurt Hbf",
        minimumStayS: 0,
      });
      expect(visit?.stayS).toBeGreaterThanOrEqual(0);
    }
    expect(visits[0]?.[0]).toMatchObject({
      arrival: "2026-11-17T08:12:00Z",
      departure: "2026-11-17T08:14:00Z",
      stayS: 120,
    });
  });

  it("finds both via stops in their order with their own stays", () => {
    const visits = visitsOf("motis-plan-berlin-muenchen-via-erfurt-nuernberg.json", [
      ask(ERFURT, 30),
      ask(NUERNBERG, 45),
    ]);
    for (const [erfurt, nuernberg] of visits) {
      expect(erfurt).toMatchObject({ found: true, name: "Erfurt Hbf", inTrain: false });
      expect(nuernberg).toMatchObject({ found: true, name: "Nürnberg Hbf", inTrain: false });
      expect(erfurt?.stayS).toBeGreaterThanOrEqual(1800);
      expect(nuernberg?.stayS).toBeGreaterThanOrEqual(2700);
      expect(Date.parse(nuernberg?.arrival ?? "")).toBeGreaterThan(
        Date.parse(erfurt?.departure ?? ""),
      );
    }
  });

  it("finds a via stop the router knows only by a platform row under the station's own id", () => {
    const visits = visitsOf("motis-plan-koeln-trier-via-oberbettingen.json", [
      ask(OBERBETTINGEN, 30, OBERBETTINGEN_ROW),
    ]);
    for (const [visit] of visits) {
      expect(visit).toMatchObject({ stopId: OBERBETTINGEN, found: true, inTrain: false });
      expect(visit?.stayS).toBeGreaterThanOrEqual(1800);
    }
  });

  it("names the via stop by its station's display name where the search knows it", () => {
    const visits = visitsOf(
      "motis-plan-berlin-muenchen-via-erfurt-60.json",
      [ask(ERFURT, 60)],
      (id) => (id === ERFURT ? "Erfurt Hauptbahnhof" : null),
    );
    expect(visits[0]?.[0]?.name).toBe("Erfurt Hauptbahnhof");
  });

  it("does not take an in-train call for a via stop that asks for a stay", () => {
    const visits = visitsOf("motis-plan-berlin-muenchen-via-erfurt-0.json", [ask(ERFURT, 10)]);
    for (const [visit] of visits) {
      expect(visit).toEqual({
        stopId: ERFURT,
        minimumStayS: 600,
        found: false,
        matchedBy: null,
        visitedStopId: null,
        name: null,
        arrival: null,
        departure: null,
        stayS: null,
        inTrain: null,
      });
    }
  });

  it("counts the stay from the FlixTrain's arrival at Erfurt Hbf's _G stop, where MOTIS waits", () => {
    const visits = visitsOf("motis-plan-berlin-muenchen-via-erfurt-60.json", [ask(ERFURT, 60)]);
    expect(visits[2]?.[0]).toMatchObject({
      matchedBy: "stop",
      visitedStopId: "de:16051:8010101_G",
      arrival: "2026-11-17T10:45:00Z",
      departure: "2026-11-17T12:14:00Z",
      stayS: 5340,
    });
  });
});

describe("viaVisits over a journey built stop by stop", () => {
  const T = (time: string) => `2026-11-17T${time}:00Z`;
  const place = (id: string, name: string, arrival?: string, departure?: string): MotisPlace => ({
    name,
    stopId: `${PREFIX}${id}`,
    lat: 50,
    lon: 11,
    ...(arrival ? { arrival: T(arrival) } : {}),
    ...(departure ? { departure: T(departure) } : {}),
  });
  const leg = (from: MotisPlace, to: MotisPlace, mode = "HIGHSPEED_RAIL"): MotisLeg => {
    const startTime = from.departure ?? T("00:00");
    const endTime = to.arrival ?? T("00:00");
    return {
      mode,
      from,
      to,
      duration: (Date.parse(endTime) - Date.parse(startTime)) / 1000,
      startTime,
      endTime,
      scheduledStartTime: startTime,
      scheduledEndTime: endTime,
      realTime: false,
    };
  };
  const journey = (...legs: MotisLeg[]): MotisItinerary => ({
    duration: 0,
    startTime: legs[0]?.startTime ?? T("00:00"),
    endTime: legs.at(-1)?.endTime ?? T("00:00"),
    transfers: legs.length - 1,
    legs,
  });
  const WEIMAR = "de:16055:8010366";

  it("takes the later visit of a via stop passed twice when only it keeps the stay, else the first", () => {
    const twice = journey(
      leg(place(BERLIN, "Berlin Hbf", undefined, "06:00"), place(ERFURT, "Erfurt Hbf", "08:00")),
      leg(place(ERFURT, "Erfurt Hbf", undefined, "08:10"), place(WEIMAR, "Weimar", "08:25")),
      leg(place(WEIMAR, "Weimar", undefined, "08:35"), place(ERFURT, "Erfurt Hbf", "08:50")),
      leg(place(ERFURT, "Erfurt Hbf", undefined, "10:00"), place(MUENCHEN, "München Hbf", "13:00")),
    );
    expect(viaVisits(twice, [ask(ERFURT, 60)], { prefix: PREFIX })[0]).toMatchObject({
      arrival: T("08:50"),
      departure: T("10:00"),
      stayS: 4200,
    });
    expect(viaVisits(twice, [ask(ERFURT, 5)], { prefix: PREFIX })[0]).toMatchObject({
      arrival: T("08:00"),
      stayS: 600,
    });
    expect(viaVisits(twice, [ask(ERFURT, 120)], { prefix: PREFIX })[0]).toMatchObject({
      found: true,
      arrival: T("08:00"),
      stayS: 600,
    });
  });

  it("finds a via stop reached on foot from the origin, and one left on foot for the destination", () => {
    const walkedFrom = journey(
      leg(
        place("de:16051:1", "Erfurt Anger", undefined, "07:40"),
        place(ERFURT, "Erfurt Hbf", "08:00"),
        "WALK",
      ),
      leg(place(ERFURT, "Erfurt Hbf", undefined, "08:30"), place(MUENCHEN, "München Hbf", "12:00")),
    );
    expect(viaVisits(walkedFrom, [ask(ERFURT, 20)], { prefix: PREFIX })[0]).toMatchObject({
      found: true,
      arrival: T("08:00"),
      departure: T("08:30"),
      stayS: 1800,
      inTrain: false,
    });
    const walkedTo = journey(
      leg(place(BERLIN, "Berlin Hbf", undefined, "06:00"), place(ERFURT, "Erfurt Hbf", "08:00")),
      leg(
        place(ERFURT, "Erfurt Hbf", undefined, "08:40"),
        place("de:16051:1", "Erfurt Anger", "09:00"),
        "WALK",
      ),
    );
    expect(viaVisits(walkedTo, [ask(ERFURT, 30)], { prefix: PREFIX })[0]).toMatchObject({
      found: true,
      arrival: T("08:00"),
      departure: T("08:40"),
      stayS: 2400,
    });
  });

  it("names and times a change by the departing stop when only it is the via stop", () => {
    const walked = journey(
      leg(
        place(BERLIN, "Berlin Hbf", undefined, "06:00"),
        place("de:16051:2", "Erfurt Nord", "08:00"),
      ),
      leg(
        place("de:16051:2", "Erfurt Nord", undefined, "08:05"),
        place(ERFURT, "Erfurt Hbf", "08:20"),
        "WALK",
      ),
      leg(place(ERFURT, "Erfurt Hbf", undefined, "09:30"), place(MUENCHEN, "München Hbf", "13:00")),
    );
    expect(viaVisits(walked, [ask(ERFURT, 60)], { prefix: PREFIX })[0]).toMatchObject({
      name: "Erfurt Hbf",
      visitedStopId: ERFURT,
      arrival: T("08:20"),
      departure: T("09:30"),
      stayS: 4200,
    });
  });

  it("tells two stations with the same display name apart by their station ids, and reports a match by name alone", () => {
    const OTHER = "de:05315:4711";
    const change = journey(
      leg(place(BERLIN, "Berlin Hbf", undefined, "06:00"), place(OTHER, "Hauptbahnhof", "08:00")),
      leg(
        place(OTHER, "Hauptbahnhof", undefined, "09:30"),
        place(MUENCHEN, "München Hbf", "13:00"),
      ),
    );
    const names = (id: string) => (id === ERFURT || id === OTHER ? "Hauptbahnhof" : null);
    const stations = new Map([
      [ERFURT, "station-erfurt"],
      [OTHER, "station-koeln"],
    ]);
    const twoStations = viaVisits(change, [ask(ERFURT, 60)], {
      prefix: PREFIX,
      stopName: names,
      stationOf: (id) => stations.get(id) ?? null,
    });
    expect(twoStations[0]?.found).toBe(false);
    const oneStation = viaVisits(change, [ask(ERFURT, 60)], {
      prefix: PREFIX,
      stopName: names,
      stationOf: () => "station-erfurt",
    });
    expect(oneStation[0]).toMatchObject({ found: true, matchedBy: "station" });
    const unknownStations = viaVisits(change, [ask(ERFURT, 60)], {
      prefix: PREFIX,
      stopName: names,
    });
    expect(unknownStations[0]).toMatchObject({ found: true, matchedBy: "name" });
  });

  it("prefers a match by id over an earlier match by name", () => {
    const LOOKALIKE = "de:14713:1";
    const change = journey(
      leg(place(BERLIN, "Berlin Hbf", undefined, "06:00"), place(LOOKALIKE, "Erfurt Hbf", "07:00")),
      leg(place(LOOKALIKE, "Erfurt Hbf", undefined, "07:10"), place(ERFURT, "Erfurt Hbf", "08:00")),
      leg(place(ERFURT, "Erfurt Hbf", undefined, "09:10"), place(MUENCHEN, "München Hbf", "13:00")),
    );
    const [visit] = viaVisits(change, [ask(ERFURT, 60)], {
      prefix: PREFIX,
      stopName: (id) => (id === ERFURT || id === LOOKALIKE ? "Erfurt Hbf" : null),
    });
    expect(visit).toMatchObject({ matchedBy: "stop", arrival: T("08:00"), stayS: 4200 });
  });

  it("exposes the DHID rule it matches stops by", () => {
    expect(underStation("de:16051:8010101:1:3", ERFURT)).toBe(true);
    expect(underStation("de:16051:8010101_G", ERFURT)).toBe(true);
    expect(underStation("de:16051:80101019", ERFURT)).toBe(false);
  });
});

describe("viaVisits matching", () => {
  function changeAt(stopId: string | undefined, parentId: string | undefined): MotisItinerary {
    const itinerary = structuredClone(
      loadPlanFixture("motis-plan-berlin-muenchen-via-erfurt-60.json").itineraries[0],
    );
    if (!itinerary) throw new Error("fixture has a journey");
    const [first, second] = itinerary.legs.filter((leg) => leg.mode !== "WALK");
    if (!(first && second)) throw new Error("fixture journey changes once");
    first.to = { ...first.to, stopId, parentId };
    second.from = { ...second.from, stopId, parentId };
    return itinerary;
  }

  it("matches a platform by its parent stop id", () => {
    const itinerary = changeAt(`${PREFIX}de:16051:8010101:1:3`, `${PREFIX}${ERFURT}`);
    const [visit] = viaVisits(itinerary, [ask(ERFURT, 60)], { prefix: PREFIX });
    expect(visit?.found).toBe(true);
  });

  it("matches a platform whose DHID lies under the station's", () => {
    const itinerary = changeAt(`${PREFIX}de:16051:8010101:1:3`, undefined);
    const [visit] = viaVisits(itinerary, [ask(ERFURT, 60)], { prefix: PREFIX });
    expect(visit?.found).toBe(true);
  });

  it("matches a stop of the same station by its display name when the ids do not say so", () => {
    const itinerary = changeAt(`${PREFIX}de:16051:9999`, undefined);
    const names = new Map([
      [ERFURT, "Erfurt Hbf"],
      ["de:16051:9999", "Erfurt Hbf"],
    ]);
    const [visit] = viaVisits(itinerary, [ask(ERFURT, 60)], {
      prefix: PREFIX,
      stopName: (id) => names.get(id) ?? null,
    });
    expect(visit?.found).toBe(true);
    const [unnamed] = viaVisits(itinerary, [ask(ERFURT, 60)], { prefix: PREFIX });
    expect(unnamed?.found).toBe(false);
  });

  it("does not match a stop whose id only starts like the via stop's", () => {
    const itinerary = changeAt(`${PREFIX}de:16051:80101019`, undefined);
    const [visit] = viaVisits(itinerary, [ask(ERFURT, 60)], { prefix: PREFIX });
    expect(visit?.found).toBe(false);
  });
});

import { isBrokenJourney } from "@gerlines/schema/connection";
import { type Journey, JourneysResponse, type TransitLeg } from "@gerlines/schema/journeys";
import { describe, expect, it } from "vitest";
import type { AddedTrain } from "../boards/added.ts";
import type { CallHistory, PredictionChange } from "../boards/realtime.ts";
import type { PlannedCall } from "../boards/timetable.ts";
import { fixtureClient, loadPlanFixture } from "../router/fixtures.ts";
import { isReplacementBus } from "../router/replacement-bus.ts";
import { type JourneyQueryInput, journeyQuerySchema } from "./query.ts";
import { JourneyRealtime } from "./realtime.ts";
import { searchJourneys } from "./service.ts";

const KOELN = "de:05315:11201";
const BERLIN = "de:11000:900003200";
const AT = Date.parse("2026-11-13T16:18:00Z");
const MIN = 60_000;
const DAY = "2026-11-13";
const ids = new Map<string, string>();
const uuid = (key: string) => {
  const held = ids.get(key) ?? `0190f000-0000-7000-8000-${String(ids.size + 1).padStart(12, "0")}`;
  ids.set(key, held);
  return held;
};
/** The station of a platform's stop id: de:05315:11201 of de:05315:11201:2:4. */
const stationOf = (stopId: string) => stopId.split(":").slice(0, 3).join(":");

interface Told {
  readonly departure?: number;
  readonly arrival?: number;
  readonly cancelled?: boolean;
  readonly observedAt?: number;
  readonly product?: string;
  readonly movedMinutes?: number;
}

function search(fixture: string, input: Partial<JourneyQueryInput> = {}) {
  const client = fixtureClient(loadPlanFixture(fixture));
  const query = journeyQuerySchema.parse({ from: KOELN, to: BERLIN, ...input });
  return {
    client,
    run: (realtime?: JourneyRealtime, at = AT) =>
      searchJourneys(query, {
        client,
        datasetTag: "de-DELFI",
        now: () => AT,
        ...(realtime
          ? {
              withRealtime: async (journeys) => {
                const found = await realtime.enrich(journeys, at, stationOf);
                return {
                  journeys: found.journeys,
                  realtime: {
                    state: "included" as const,
                    at: new Date(at).toISOString(),
                    knownAt: found.knownAt === null ? null : new Date(found.knownAt).toISOString(),
                    legs: found.legs,
                    legsWithRealtime: found.legsWithRealtime,
                  },
                };
              },
            }
          : {}),
      }),
  };
}

const trains = (journey: Journey | undefined) =>
  (journey?.legs ?? []).filter((leg): leg is TransitLeg => leg.kind === "transit");
const riding = (journeys: readonly Journey[], ...numbers: string[]) =>
  journeys.find(
    (journey) =>
      trains(journey)
        .map((leg) => leg.tripNumber?.replace(/^0+/, ""))
        .join() === numbers.join(),
  );

function callsOf(leg: TransitLeg, told: Told): PlannedCall[] {
  const number = leg.tripNumber?.replace(/^0+/, "") ?? null;
  const moved = (told.movedMinutes ?? 0) * MIN;
  const call = (end: "from" | "to", stopIndex: number): PlannedCall => ({
    tripInstanceId: uuid(`train ${number}`),
    serviceDate: leg.tripId?.replace(/^(\d{4})(\d{2})(\d{2})_.*$/, "$1-$2-$3") ?? DAY,
    version: 53,
    patternId: "p",
    routeKey: "r",
    tripKey: `t${number}`,
    stopIndex,
    stopCount: 12,
    stopPlaceId: stationOf(leg[end].stopId ?? ""),
    platform: "4",
    dhid: null,
    arrival: Date.parse(end === "to" ? leg.scheduledArrival : leg.scheduledDeparture) + moved,
    departure: Date.parse(end === "to" ? leg.scheduledArrival : leg.scheduledDeparture) + moved,
    boarding: true,
    alighting: true,
    run: { departure: AT - 60 * MIN, arrival: AT + 400 * MIN },
    train: {
      title: `ICE ${number}`,
      productName: told.product ?? "ICE",
      line: leg.line,
      trainNumber: number,
      category: leg.category,
      foreign: false,
      operator: { id: "db", name: leg.operator ?? "-" },
    },
  });
  return [call("from", 3), call("to", 7)];
}

async function enriched(
  told: Readonly<Record<string, Told>>,
  {
    added = [],
    at = AT,
    fixture = "motis-plan-koeln-berlin-friday.json",
    input = {},
  }: {
    added?: AddedTrain[];
    at?: number;
    fixture?: string;
    input?: Partial<JourneyQueryInput>;
  } = {},
) {
  const plain = await search(fixture, input).run();
  const legs = new Map(
    plain.journeys
      .flatMap(trains)
      .map((leg) => [`${leg.tripNumber?.replace(/^0+/, "")}|${leg.from.stopId}`, leg]),
  );
  const calls = [...legs].flatMap(([key, leg]) => {
    const one = told[key.split("|")[0] ?? ""];
    return one ? callsOf(leg, one) : [];
  });
  const reads = { calls: 0, histories: 0 };
  const change = (call: PlannedCall): PredictionChange[] => {
    const one = told[call.train.trainNumber ?? ""];
    const minutes = one && (call.stopIndex === 3 ? one.departure : one.arrival);
    if (!one || call.added || (minutes === undefined && !one.cancelled)) return [];
    const time = one.cancelled ? null : (call.departure ?? 0) + (minutes ?? 0) * MIN;
    return [
      {
        sourceId: "db-iris",
        stopIndex: call.stopIndex,
        observedAt: one.observedAt ?? AT - 5 * MIN,
        arrival: time,
        departure: time,
        arrivalDelayS: null,
        departureDelayS: null,
        cancelled: one.cancelled ?? false,
        explicit: true,
      },
    ];
  };
  const realtime = new JourneyRealtime({
    timetable: {
      version: async () => ({ id: 53, label: "53" }),
      family: async (_version, id) => ({ id, name: id, eva: null, evas: [], stopPlaceIds: [id] }),
      callsOfNumbers: async (date, numbers) => {
        reads.calls += 1;
        return calls.filter(
          (call) => call.serviceDate === date && numbers.includes(call.train.trainNumber ?? ""),
        );
      },
    },
    realtime: {
      histories: async (wanted) => {
        reads.histories += 1;
        return wanted.map(
          (call): CallHistory => ({
            changes: change(call as PlannedCall),
            otherStops: [],
            folded: [],
            platforms: [],
            spans: [],
          }),
        );
      },
    },
    added: { of: async () => added },
    catalog: { block: async () => [] },
  });
  const answer = await search(fixture, input).run(realtime, at);
  expect(JourneysResponse.parse(answer)).toEqual(answer);
  return { answer, plain, reads };
}

describe("realtime of journey legs (recorded answer Köln to Berlin, 2026-11-13 17:18)", () => {
  it("names the train and gives it the times the board knows, all legs in one read", async () => {
    const { answer, reads } = await enriched({
      157: { departure: 16, arrival: 14 },
      276: { departure: 0, arrival: 2 },
    });
    const [first, second] = trains(riding(answer.journeys, "157", "276"));
    expect(first).toMatchObject({
      product: "ICE",
      realtime: true,
      scheduledDeparture: "2026-11-13T16:18:00Z",
      departure: "2026-11-13T16:34:00Z",
      live: { sourceId: "db-iris", departureDelayS: 960, arrivalDelayS: 840, ageSeconds: 300 },
      run: { tripInstanceId: uuid("train 157") },
    });
    expect(second?.live?.arrivalDelayS).toBe(120);
    expect(riding(answer.journeys, "157", "276")?.departure).toBe("2026-11-13T16:34:00Z");
    expect(reads).toEqual({ calls: 1, histories: 1 });
  });

  it("uses nothing reported after the map's instant", async () => {
    const { answer } = await enriched({
      157: { departure: 16, arrival: 14, observedAt: AT + MIN },
    });
    const [first] = trains(riding(answer.journeys, "157", "276"));
    expect(first).toMatchObject({ live: null, product: "ICE", departure: "2026-11-13T16:18:00Z" });
  });

  it("calls a change missed when the second train leaves before the first arrives, and tags no such journey", async () => {
    const { answer } = await enriched({
      157: { departure: 60, arrival: 75 },
      276: { departure: 5, arrival: 5 },
    });
    const missed = riding(answer.journeys, "157", "276");
    expect(isBrokenJourney(missed?.legs ?? [])).toBe(true);
    expect(missed?.tags).toEqual([]);
    expect(answer.journeys.some(({ tags }) => tags.includes("fastest"))).toBe(true);
  });

  it("gives the visit of a via stop and the walk there the times the trains have", async () => {
    const fixture = "motis-plan-berlin-muenchen-via-erfurt-60.json";
    const input = { from: BERLIN, to: "de:09162:100", via: "de:16051:8010101", viaStay: "60" };
    const planned = (await search(fixture, input).run()).journeys[0];
    const [train] = trains(planned);
    const number = train?.tripNumber?.replace(/^0+/, "") ?? "";
    const { answer } = await enriched(
      { [number]: { departure: 0, arrival: 12 } },
      { fixture, input, at: Date.parse(train?.departure ?? "") },
    );
    const late = answer.journeys.find(({ id }) => id === planned?.id);
    const [before, after] = [planned?.via?.[0], late?.via?.[0]];
    expect(trains(late)[0]?.live?.arrivalDelayS).toBe(720);
    expect(Date.parse(after?.arrival ?? "") - Date.parse(before?.arrival ?? "")).toBe(12 * MIN);
    expect(after?.departure).toBe(before?.departure);
    expect(after?.stayS).toBe((before?.stayS ?? 0) - 720);
    const walks = (late?.legs ?? []).filter((leg) => leg.kind === "walk");
    expect(walks.length).toBeGreaterThan(0);
    for (const walk of walks) {
      const was = planned?.legs[late?.legs.indexOf(walk) ?? -1];
      const moved = Date.parse(walk.departure) - Date.parse(was?.departure ?? "");
      expect(Date.parse(walk.from.time ?? "") - Date.parse(was?.from.time ?? "")).toBe(moved);
      expect(Date.parse(walk.to.time ?? "") - Date.parse(was?.to.time ?? "")).toBe(moved);
    }
  });

  it("marks a cancelled train and keeps its planned times", async () => {
    const { answer } = await enriched({ 157: { cancelled: true } });
    const journey = riding(answer.journeys, "157", "276");
    expect(trains(journey)[0]).toMatchObject({
      cancelled: true,
      departure: "2026-11-13T16:18:00Z",
      live: { departureDelayS: null },
    });
    expect(isBrokenJourney(journey?.legs ?? [])).toBe(true);
  });

  it("takes the added train that runs in place of a cancelled one", async () => {
    const plain = await search("motis-plan-koeln-berlin-friday.json").run();
    const leg = trains(riding(plain.journeys, "157", "276"))[0] as TransitLeg;
    const stop = (end: "from" | "to", stopIndex: number) => ({
      stopIndex,
      stopPlaceId: stationOf(leg[end].stopId ?? ""),
      name: leg[end].name,
      arrival: Date.parse(end === "to" ? leg.scheduledArrival : leg.scheduledDeparture),
      departure: Date.parse(end === "to" ? leg.scheduledArrival : leg.scheduledDeparture),
      platform: null,
    });
    const added: AddedTrain = {
      tripInstanceId: uuid("replacement"),
      serviceDate: DAY,
      knownAt: AT - 60 * MIN,
      trainNumber: "157",
      category: "hsr",
      operator: null,
      stops: [stop("from", 0), stop("to", 1)],
    };
    const { answer } = await enriched({ 157: { cancelled: true } }, { added: [added] });
    expect(trains(riding(answer.journeys, "157", "276"))[0]).toMatchObject({
      cancelled: false,
      product: "ICE",
    });
  });

  it("leaves a train it cannot match to the timetable, with the product its number runs as", async () => {
    const { answer } = await enriched({ 157: { departure: 16, arrival: 14, movedMinutes: 7 } });
    const journey = riding(answer.journeys, "157", "276");
    expect(trains(journey)[0]).toMatchObject({
      product: "ICE",
      live: null,
      realtime: false,
      departure: "2026-11-13T16:18:00Z",
    });
    expect(trains(journey)[1]).toMatchObject({ product: null, live: null });
  });

  it("matches a leg after midnight to the train of the service day before", async () => {
    const fixture = "motis-plan-koeln-berlin-coach.json";
    const plain = await search(fixture).run();
    const late = plain.journeys
      .flatMap(trains)
      .find(
        (leg) =>
          leg.tripNumber &&
          leg.tripId?.startsWith("20261113") &&
          leg.scheduledDeparture > "2026-11-13T23",
      );
    expect(late).toBeDefined();
    const number = late?.tripNumber?.replace(/^0+/, "") ?? "";
    const at = Date.parse("2026-11-13T23:20:00Z");
    const { answer } = await enriched({ [number]: { departure: 3, arrival: 4 } }, { fixture, at });
    const found = answer.journeys.flatMap(trains).find((leg) => leg.tripId === late?.tripId);
    expect(found?.live).toMatchObject({ serviceDate: DAY, departureDelayS: 180 });
  });
});

describe("buses in a search for trains only (recorded answers)", () => {
  const rail = "hsr,ld,night,rfast,reg,sbahn";

  it("leaves out the journey with a FlixBus coach", async () => {
    const fixture = "motis-plan-koeln-berlin-coach.json";
    const coaches = (journeys: readonly Journey[]) =>
      journeys.flatMap(trains).filter((leg) => leg.motisMode === "COACH").length;
    expect(coaches((await search(fixture).run()).journeys)).toBeGreaterThan(0);
    const { run } = search(fixture, { categories: rail, replacementBuses: "true" });
    const answer = await run();
    expect(answer.journeys.length).toBeGreaterThan(0);
    expect(coaches(answer.journeys)).toBe(0);
  });

  it("keeps the buses that replace RE50, marked as such, and asks for buses beside the trains", async () => {
    const fixture = "motis-plan-regensburg-passau-bus.json";
    const strict = await search(fixture, { categories: rail }).run();
    expect(strict.journeys).toEqual([]);
    const { run, client } = search(fixture, { categories: rail, replacementBuses: "true" });
    const answer = await run();
    expect(answer.journeys.length).toBeGreaterThan(0);
    expect(answer.journeys.flatMap(trains).every((leg) => leg.replacementBus === true)).toBe(true);
    expect(client.requests.map(({ transitModes }) => transitModes?.includes("BUS"))).toContain(
      false,
    );
    expect(client.requests.every(({ transitModes }) => !transitModes?.includes("COACH"))).toBe(
      true,
    );
  });

  it("tells a replacement bus from an express bus, a tram's bus and a coach", () => {
    const bus = (displayName: string, agencyName: string, mode = "BUS") =>
      isReplacementBus({ displayName, agencyName, mode });
    expect(bus("S3", "S-Bahn Hannover")).toBe(true);
    expect(bus("SEV RE1", "DB Regio Mitte")).toBe(true);
    expect(bus("EXB", "DB Fernverkehr AG")).toBe(true);
    expect(bus("S50", "RVM Kreis Coesfeld")).toBe(false);
    expect(bus("SEV52", "Mainzer Mobilität")).toBe(false);
    expect(bus("132", "Kölner VB")).toBe(false);
    expect(bus("RE1", "FlixBus-de", "COACH")).toBe(false);
  });
});

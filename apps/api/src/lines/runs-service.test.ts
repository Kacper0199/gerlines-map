import { LINE_TRIPS_MAX } from "@gerlines/schema/line-runs";
import {
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { describe, expect, it } from "vitest";
import type { DayRow, DayTrips, ServiceDay } from "../boards/day-trips.ts";
import type { TimetableNetwork } from "../boards/network.ts";
import type { TimetableReader } from "../boards/timetable.ts";
import type { CatalogueLine, LineCatalogue, LineCatalogues } from "./catalogue.ts";
import type { RoutePattern } from "./group.ts";
import { LineRunsService } from "./runs-service.ts";
import { LinesService } from "./service.ts";

const DATE = "2026-11-13";
const NOON = Date.parse("2026-11-13T12:00:00Z");
const PLACES = ["Aachen Hbf", "Köln Hbf", "Düsseldorf Hbf", "Hamm Hbf"].map((name, index) => ({
  id: `0190f000-0000-7000-8000-00000000000${index}`,
  name,
  eva: null,
  lon: 6 + index,
  lat: 51,
  land: "DE-NW",
}));
const FORWARD = "0190f000-0000-7000-8000-000000000101";
const BACKWARD = "0190f000-0000-7000-8000-000000000102";
const STRANGER = "0190f000-0000-7000-8000-000000000103";

const pattern = (patternId: string, stops: readonly number[]): RoutePattern => ({
  routeKey: "r1",
  patternId,
  rawName: "RE1",
  category: "rfast",
  foreign: false,
  operatorId: "nx",
  operatorName: "National Express",
  agencyKey: null,
  product: "RE",
  directionId: 0,
  allTrips: 70,
  tripsToday: 10,
  firstDepartureS: 5 * 3600,
  lastDepartureS: 22 * 3600,
  lastArrivalS: 23 * 3600,
  stops,
});

const forward = pattern(FORWARD, [0, 1, 2, 3]);
const backward = pattern(BACKWARD, [3, 2, 1, 0]);
const line: CatalogueLine = {
  summary: {
    id: "re1.nx",
    name: "RE 1",
    rawName: "RE1",
    productName: "RE",
    category: "rfast",
    foreign: false,
    operators: [{ id: "nx", name: "National Express", tripsToday: 20 }],
    termini: [
      { stopPlaceId: PLACES[0]?.id ?? "", name: "Aachen Hbf" },
      { stopPlaceId: PLACES[3]?.id ?? "", name: "Hamm Hbf" },
    ],
    lands: ["DE-NW"],
    colour: null,
    stops: 4,
    lengthKm: 218.4,
    tripsToday: 20,
    firstDeparture: null,
    lastArrival: null,
    bbox: [6, 51, 9, 51],
  },
  patterns: [forward, backward],
  directions: [[forward], [backward]],
  mains: [forward, backward],
  stops: new Set([0, 1, 2, 3]),
};
const catalogue: LineCatalogue = {
  version: { id: 7, label: "test" },
  serviceDate: DATE,
  places: PLACES,
  lines: [line],
  shapes: new Map(),
  byId: new Map([[line.summary.id, line]]),
  byRoute: new Map(),
};
const network: TimetableNetwork = {
  version: 7,
  places: PLACES,
  routes: new Map([
    [
      "r1",
      {
        routeKey: "r1",
        name: "RE1",
        operatorId: "nx",
        operatorName: "National Express",
        agencyKey: null,
      },
    ],
  ]),
  patterns: new Map([
    [FORWARD, [0, 1, 2, 3]],
    [BACKWARD, [3, 2, 1, 0]],
    [STRANGER, [0, 3]],
  ]),
  routePatterns: [],
  stations: new Map(),
};

const row = (number: string, patternId: string, departureS: number): DayRow => ({
  tripKey: `trip-${number}`,
  routeKey: "r1",
  patternId,
  number,
  category: "RE",
  foreign: false,
  product: "RE",
  departureS,
  arrivalS: departureS + 3600,
});

function fakeDb() {
  const seen: string[] = [];
  const connection: DatabaseConnection = {
    executeQuery: async <R>(query: CompiledQuery) => {
      seen.push(query.sql);
      return { rows: [] as R[] };
    },
    streamQuery: () => {
      throw new Error("no streaming in this fake");
    },
  };
  const driver: Driver = {
    init: async () => {},
    acquireConnection: async () => connection,
    beginTransaction: async () => {},
    commitTransaction: async () => {},
    rollbackTransaction: async () => {},
    releaseConnection: async () => {},
    destroy: async () => {},
  };
  const db = new Kysely<never>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  return { db, seen };
}

function setup(rows: readonly DayRow[]) {
  const { db, seen } = fakeDb();
  const timetable = {
    db,
    patternStops: async () => new Map(),
  } as unknown as TimetableReader;
  const lines = new LinesService({
    timetable,
    catalogues: { at: async () => catalogue } as unknown as LineCatalogues,
    catalog: { block: async () => [] },
    logger: { error: () => {} },
    elapsed: () => 0,
  });
  const day: ServiceDay = { date: DATE, network, rows };
  let reads = 0;
  const days = {
    of: async () => {
      reads += 1;
      return day;
    },
  } as unknown as DayTrips;
  const service = new LineRunsService({ timetable, lines, days, elapsed: () => 0 });
  return { service, seen, reads: () => reads };
}

describe("LineRunsService.trips", () => {
  it("takes only the line's own runs, ordered by departure, each in its direction", async () => {
    const { service } = setup([
      row("1", FORWARD, 9 * 3600),
      row("2", STRANGER, 6 * 3600),
      row("3", BACKWARD, 7 * 3600),
      row("4", FORWARD, 8 * 3600),
    ]);
    const answer = await service.trips(NOON, "re1.nx");
    expect(answer?.total).toBe(3);
    expect(answer?.trips.map((trip) => [trip.trainNumber, trip.direction])).toEqual([
      ["3", 1],
      ["4", 0],
      ["1", 0],
    ]);
    expect(answer?.axis.map((stop) => stop.name)).toEqual([
      "Aachen Hbf",
      "Köln Hbf",
      "Düsseldorf Hbf",
      "Hamm Hbf",
    ]);
    expect(answer?.axisKind).toBe("straight");
    expect(answer?.dayStart).toBe("2026-11-12T23:00:00.000Z");
  });

  it("orders runs leaving at the same minute by their instance id, whatever the row order", async () => {
    const rows = ["5", "6", "7"].map((number) => row(number, FORWARD, 8 * 3600));
    const one = await setup(rows).service.trips(NOON, "re1.nx");
    const other = await setup([...rows].reverse()).service.trips(NOON, "re1.nx");
    const ids = one?.trips.map((trip) => trip.tripInstanceId) ?? [];
    expect(ids).toEqual([...ids].sort());
    expect(other?.trips.map((trip) => trip.tripInstanceId)).toEqual(ids);
  });

  it(`sends at most ${LINE_TRIPS_MAX} runs, the earliest, and counts them all`, async () => {
    const rows = Array.from({ length: LINE_TRIPS_MAX + 2 }, (_, index) =>
      row(String(10_000 + index), FORWARD, 4 * 3600 + (LINE_TRIPS_MAX + 2 - index) * 30),
    );
    const answer = await setup(rows).service.trips(NOON, "re1.nx");
    expect(answer?.total).toBe(LINE_TRIPS_MAX + 2);
    expect(answer?.trips).toHaveLength(LINE_TRIPS_MAX);
    expect(answer?.trips[0]?.trainNumber).toBe(String(10_000 + LINE_TRIPS_MAX + 1));
  });

  it("reads once per minute and answers at the minute", async () => {
    const { service, reads } = setup([row("1", FORWARD, 9 * 3600)]);
    const first = await service.trips(NOON + 5_000, "re1.nx");
    await service.trips(NOON + 50_000, "re1.nx");
    expect(reads()).toBe(1);
    expect(first?.at).toBe("2026-11-13T12:00:00.000Z");
    await service.trips(NOON + 60_000, "re1.nx");
    expect(reads()).toBe(2);
  });

  it("answers null for a line the catalogue does not hold", async () => {
    const { service, reads } = setup([]);
    expect(await service.trips(NOON, "nope.xx")).toBeNull();
    expect(reads()).toBe(0);
  });
});

describe("LineRunsService.profile", () => {
  it("reads once per quarter hour and request, and answers at the instant asked", async () => {
    const { service, seen } = setup([]);
    const first = await service.profile(NOON + 60_000, "re1.nx", 7, false);
    const reads = seen.length;
    expect(reads).toBeGreaterThan(0);
    const second = await service.profile(NOON + 14 * 60_000, "re1.nx", 7, false);
    expect(seen.length).toBe(reads);
    expect(first?.at).toBe("2026-11-13T12:01:00.000Z");
    expect(second?.at).toBe("2026-11-13T12:14:00.000Z");
    await service.profile(NOON + 14 * 60_000, "re1.nx", 7, true);
    await service.profile(NOON + 14 * 60_000, "re1.nx", 3, false);
    await service.profile(NOON + 15 * 60_000, "re1.nx", 7, false);
    expect(seen.length).toBe(reads * 4);
  });

  it("gives the requested days and no direction when nothing was observed", async () => {
    const answer = await setup([]).service.profile(NOON, "re1.nx", 7, false);
    expect(answer?.lineId).toBe("re1.nx");
    expect(answer?.days).toMatchObject({ requested: 7, observed: 0 });
    expect(
      answer?.directions.every((direction) =>
        direction.sections.every((section) => section.runs === 0),
      ),
    ).toBe(true);
  });

  it("answers null for a line the catalogue does not hold", async () => {
    expect(await setup([]).service.profile(NOON, "nope.xx", 7, false)).toBeNull();
  });
});

describe("LineRunsService.fastest", () => {
  it("reads a section once per quarter hour and answers at the instant asked", async () => {
    const { service, seen } = setup([]);
    const first = await service.fastest(NOON + 60_000, PLACES[0]?.id ?? "", PLACES[1]?.id ?? "");
    const reads = seen.length;
    const second = await service.fastest(
      NOON + 2 * 60_000,
      PLACES[0]?.id ?? "",
      PLACES[1]?.id ?? "",
    );
    expect(seen.length).toBe(reads);
    expect(first.at).toBe("2026-11-13T12:01:00.000Z");
    expect(second.at).toBe("2026-11-13T12:02:00.000Z");
    expect(first.runs).toBe(0);
    await service.fastest(NOON + 2 * 60_000, PLACES[1]?.id ?? "", PLACES[0]?.id ?? "");
    expect(seen.length).toBe(reads * 2);
  });
});

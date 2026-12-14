import type { LineVariant } from "@gerlines/schema/lines";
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
import type { TimetableReader } from "../boards/timetable.ts";
import type { CatalogueLine, LineCatalogue, LineCatalogues } from "./catalogue.ts";
import type { RoutePattern } from "./group.ts";
import { LinesService, variantsOf } from "./service.ts";

const PLACES = [
  "Aachen Hbf",
  "Köln Hbf",
  "Düsseldorf Hbf",
  "Duisburg Hbf",
  "Essen Hbf",
  "Hamm Hbf",
].map((name, index) => ({
  id: `0190f000-0000-7000-8000-00000000000${index}`,
  name,
  eva: null,
  lon: 6 + index / 2,
  lat: 51,
  land: "DE-NW",
}));

let patternCount = 0;
const pattern = (
  stops: readonly number[],
  tripsToday: number,
  more: Partial<RoutePattern> = {},
): RoutePattern => {
  patternCount += 1;
  return {
    routeKey: "r1",
    patternId: `0190f000-0000-7000-8000-0000000001${String(patternCount).padStart(2, "0")}`,
    rawName: "RE1",
    category: "rfast",
    foreign: false,
    operatorId: "nx",
    operatorName: "National Express",
    agencyKey: null,
    product: "RE",
    directionId: 0,
    allTrips: tripsToday * 7,
    tripsToday,
    firstDepartureS: tripsToday > 0 ? 5 * 3600 : null,
    lastDepartureS: tripsToday > 0 ? 22 * 3600 : null,
    lastArrivalS: tripsToday > 0 ? 23 * 3600 : null,
    stops,
    ...more,
  };
};

function lineOf(
  forward: readonly RoutePattern[],
  backward: readonly RoutePattern[] = [],
): CatalogueLine {
  const main = forward[0] as RoutePattern;
  const place = (index: number) => ({
    stopPlaceId: PLACES[index]?.id ?? "",
    name: PLACES[index]?.name ?? "",
  });
  return {
    summary: {
      id: "re1.nx",
      name: "RE 1",
      rawName: "RE1",
      productName: "RE",
      category: "rfast",
      foreign: false,
      operators: [{ id: "nx", name: "National Express", tripsToday: 5 }],
      termini: [place(0), place(5)],
      lands: ["DE-NW"],
      colour: null,
      stops: 6,
      lengthKm: 218.4,
      tripsToday: 5,
      firstDeparture: null,
      lastArrival: null,
      bbox: [6, 51, 9, 51],
    },
    patterns: [...forward, ...backward],
    directions: [forward, backward],
    mains: [main, backward[0]],
    stops: new Set([...forward, ...backward].flatMap((entry) => entry.stops)),
  };
}

function catalogueOf(line: CatalogueLine, places = PLACES): LineCatalogue {
  return {
    version: { id: 7, label: "test" },
    serviceDate: "2026-11-13",
    places,
    lines: [line],
    shapes: new Map(),
    byId: new Map([[line.summary.id, line]]),
    byRoute: new Map(),
  };
}

const names = (variant: LineVariant) => [variant.from.name, variant.to.name];

describe("variantsOf", () => {
  it("has none when every run of the day stops like the main run", () => {
    const main = pattern([0, 1, 2, 3], 20);
    const line = lineOf([main, pattern([0, 1, 2, 3], 4, { routeKey: "r2" })]);
    expect(variantsOf(catalogueOf(line), line)).toEqual([]);
  });

  it("gives a run that turns short its own ends and no other stops", () => {
    const line = lineOf([pattern([0, 1, 2, 3], 20), pattern([0, 1, 2], 6)]);
    const [short] = variantsOf(catalogueOf(line), line);
    expect(short && names(short)).toEqual(["Aachen Hbf", "Düsseldorf Hbf"]);
    expect(short).toMatchObject({ direction: 0, stops: 3, tripsToday: 6, otherStops: [] });
  });

  it("names the stops the main run does not call at, each once", () => {
    const line = lineOf([pattern([0, 1, 3], 20), pattern([0, 4, 1, 4, 3], 2)]);
    const [detour] = variantsOf(catalogueOf(line), line);
    expect(detour?.otherStops).toEqual([{ stopPlaceId: PLACES[4]?.id, name: "Essen Hbf" }]);
    expect(detour?.stops).toBe(5);
  });

  it("adds up the trips of runs with the same stops and puts the most trips first", () => {
    const line = lineOf([
      pattern([0, 1, 2, 3], 20),
      pattern([0, 1], 3),
      pattern([1, 2, 3], 2, { routeKey: "r2" }),
      pattern([1, 2, 3], 2, { routeKey: "r3" }),
    ]);
    const variants = variantsOf(catalogueOf(line), line);
    expect(variants.map((variant) => [names(variant), variant.tripsToday])).toEqual([
      [["Köln Hbf", "Duisburg Hbf"], 4],
      [["Aachen Hbf", "Köln Hbf"], 3],
    ]);
  });

  it("leaves out runs without a trip today and runs whose end is not a known place", () => {
    const line = lineOf([pattern([0, 1, 2, 3], 20), pattern([0, 1], 0), pattern([0, 1, 9], 4)]);
    expect(variantsOf(catalogueOf(line), line)).toEqual([]);
  });

  it("keeps the two directions apart, each against its own main run", () => {
    const line = lineOf(
      [pattern([0, 1, 2, 3], 20), pattern([0, 1, 2], 5)],
      [pattern([3, 2, 1, 0], 20), pattern([3, 2, 1], 7), pattern([0, 1, 2, 3], 1)],
    );
    const variants = variantsOf(catalogueOf(line), line);
    expect(
      variants.map((variant) => [variant.direction, ...names(variant), variant.tripsToday]),
    ).toEqual([
      [1, "Duisburg Hbf", "Köln Hbf", 7],
      [0, "Aachen Hbf", "Düsseldorf Hbf", 5],
      [1, "Aachen Hbf", "Duisburg Hbf", 1],
    ]);
  });

  it("gives no variant of a direction without a main run", () => {
    const line = lineOf([pattern([0, 1, 2, 3], 20)]);
    const withStray = { ...line, directions: [line.directions[0], [pattern([3, 2], 4)]] as const };
    expect(variantsOf(catalogueOf(withStray), withStray)).toEqual([]);
  });

  it("returns at most forty, the ones with most trips", () => {
    const many = Array.from({ length: 45 }, (_, index) =>
      pattern([0, 1, 2, 3, 4, 5, index % 6, (index + 1) % 6, index], index + 1),
    );
    const places = [
      ...PLACES,
      ...Array.from({ length: 40 }, (_, index) => ({
        ...PLACES[0],
        id: `extra-${index}`,
        name: `Extra ${index}`,
      })),
    ] as typeof PLACES;
    const line = lineOf([pattern([0, 1, 2, 3, 4, 5], 100), ...many]);
    const variants = variantsOf(catalogueOf(line, places), line);
    expect(variants).toHaveLength(40);
    expect(variants[0]?.tripsToday).toBe(45);
    expect(variants.at(-1)?.tripsToday).toBe(6);
  });
});

type Responder = (
  sql: string,
  parameters: readonly unknown[],
) => readonly Record<string, unknown>[];

/** A Postgres dialect whose queries are answered by `respond`, and counted. */
function fakeDb(respond: Responder) {
  const seen: string[] = [];
  const connection: DatabaseConnection = {
    executeQuery: async <R>(query: CompiledQuery) => {
      seen.push(query.sql);
      return { rows: respond(query.sql, query.parameters) as R[] };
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

const H = 3600;

function serviceOf(
  line: CatalogueLine,
  respond: Responder,
  block: () => Promise<unknown> = async () => [],
) {
  const { db, seen } = fakeDb(respond);
  const errors: string[] = [];
  const catalogue = catalogueOf(line);
  const service = new LinesService({
    timetable: { db } as unknown as TimetableReader,
    catalogues: { at: async () => catalogue } as unknown as LineCatalogues,
    catalog: { block: block as never },
    logger: { error: (text) => errors.push(text) },
    elapsed: () => 0,
  });
  return { service, seen, errors };
}

function answering(
  offsets: readonly Record<string, unknown>[],
  departures: readonly Record<string, unknown>[],
): Responder {
  return (sql) =>
    sql.includes("percentile_disc") ? offsets : sql.includes("array_agg") ? departures : [];
}

describe("LinesService.detail", () => {
  const main = pattern([0, 1, 2, 3], 4);
  const short = pattern([0, 1], 4);
  const line = lineOf([main, short]);

  it("puts on each stop its share of the day's trips and its usual offsets, open at the ends", async () => {
    const offsets = [
      { stop_index: 0, arrival: 0, departure: 0 },
      { stop_index: 1, arrival: 600, departure: 660 },
      { stop_index: 2, arrival: -30, departure: 1500 },
      { stop_index: 3, arrival: 2400, departure: 2460 },
    ];
    const { service } = serviceOf(line, answering(offsets, []));
    const detail = await service.detail(Date.parse("2026-11-13T12:00:00Z"), "re1.nx");
    const [forward] = detail?.directions ?? [];
    expect(
      forward?.stops.map((stop) => [
        stop.name,
        stop.share,
        stop.arrivalOffsetS,
        stop.departureOffsetS,
      ]),
    ).toEqual([
      ["Aachen Hbf", 1, null, 0],
      ["Köln Hbf", 1, 600, 660],
      ["Düsseldorf Hbf", 0.5, 0, 1500],
      ["Duisburg Hbf", 0.5, 2400, null],
    ]);
    expect(forward?.tripsToday).toBe(8);
    expect(forward?.stops.every((stop) => stop.distanceM === null)).toBe(true);
    expect(forward?.geometry).toEqual({ kind: "none", coordinates: [] });
  });

  it("reads the daytime headway at the busiest stop as the median gap, in minutes", async () => {
    const busiest = PLACES[0]?.id;
    const times = [
      5 * H,
      6 * H,
      6 * H + 600,
      6 * H + 1200,
      6 * H + 1200,
      6 * H + 3000,
      7 * H,
      21 * H,
    ];
    const { service } = serviceOf(line, answering([], [{ place: busiest, times }]));
    const detail = await service.detail(Date.parse("2026-11-13T12:00:00Z"), "re1.nx");
    expect(detail?.directions[0]?.headwayMinutes).toBe(10);
  });

  it("gives no headway with fewer than four daytime departures", async () => {
    const busiest = PLACES[0]?.id;
    const times = [5 * H, 6 * H, 7 * H, 7 * H, 8 * H, 20 * H + 1];
    const { service } = serviceOf(line, answering([], [{ place: busiest, times }]));
    const detail = await service.detail(Date.parse("2026-11-13T12:00:00Z"), "re1.nx");
    expect(detail?.directions[0]?.headwayMinutes).toBeNull();
  });

  it("gives the day's first and last departure over all runs of a direction", async () => {
    const early = pattern([0, 1], 2, { firstDepartureS: 4 * H + 300, lastDepartureS: 9 * H });
    const late = pattern([1, 2, 3], 2, { firstDepartureS: 12 * H, lastDepartureS: 23 * H + 1800 });
    const spread = lineOf([pattern([0, 1, 2, 3], 4), early, late]);
    const { service } = serviceOf(spread, answering([], []));
    const detail = await service.detail(Date.parse("2026-11-13T12:00:00Z"), "re1.nx");
    expect(detail?.directions[0]?.firstDeparture).toBe("2026-11-13T03:05:00.000Z");
    expect(detail?.directions[0]?.lastDeparture).toBe("2026-11-13T22:30:00.000Z");
    expect(detail?.variants.map(names)).toEqual([
      ["Aachen Hbf", "Köln Hbf"],
      ["Köln Hbf", "Duisburg Hbf"],
    ]);
  });

  it("reads a line once per version and day, and answers at the instant asked", async () => {
    const { service, seen } = serviceOf(line, answering([], []));
    const first = await service.detail(Date.parse("2026-11-13T12:00:00Z"), "re1.nx");
    const reads = seen.length;
    const second = await service.detail(Date.parse("2026-11-13T12:30:00Z"), "re1.nx");
    expect(seen.length).toBe(reads);
    expect(first?.at).toBe("2026-11-13T12:00:00.000Z");
    expect(second?.at).toBe("2026-11-13T12:30:00.000Z");
  });

  it("answers null for a line the catalogue does not hold", async () => {
    const { service } = serviceOf(line, answering([], []));
    expect(await service.detail(Date.parse("2026-11-13T12:00:00Z"), "nope.xx")).toBeNull();
  });

  it("still answers, without sources, when the source catalogue fails", async () => {
    const { service, errors } = serviceOf(line, answering([], []), async () => {
      throw new Error("catalogue down");
    });
    const detail = await service.detail(Date.parse("2026-11-13T12:00:00Z"), "re1.nx");
    expect(detail?.directions).toHaveLength(1);
    expect(detail && "sources" in detail).toBe(false);
    expect(errors).toEqual(["line sources failed: catalogue down"]);
  });

  it("drops a direction whose main run has fewer than two known places", async () => {
    const lonely = lineOf([pattern([0, 9], 4)]);
    const { service } = serviceOf(lonely, answering([], []));
    const detail = await service.detail(Date.parse("2026-11-13T12:00:00Z"), "re1.nx");
    expect(detail?.directions).toEqual([]);
  });
});

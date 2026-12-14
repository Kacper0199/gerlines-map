import { describe, expect, it } from "vitest";
import { type CatalogueLine, type LineCatalogue, resolveLine, withIds } from "./catalogue.ts";
import {
  directionsOf,
  displayNameOf,
  lineKeyOf,
  type RoutePattern,
  slugOf,
  splitByStops,
} from "./group.ts";
import { listLines } from "./list.ts";
import { figuresOf, profileDirection, type SectionRow } from "./profile.ts";
import { axisOf, lineTripOf } from "./trips.ts";

const pattern = (overrides: Partial<RoutePattern> = {}): RoutePattern => ({
  routeKey: "r",
  patternId: "p",
  rawName: "RE1",
  category: "rfast",
  foreign: false,
  operatorId: "nx",
  operatorName: "National Express",
  agencyKey: null,
  product: "RE",
  directionId: 0,
  allTrips: 10,
  tripsToday: 5,
  firstDepartureS: 18_000,
  lastDepartureS: 72_000,
  lastArrivalS: 80_000,
  stops: [0, 1, 2, 3],
  ...overrides,
});

describe("line names", () => {
  it("keys a line by its name, a long-distance line by its number however it is written", () => {
    expect(lineKeyOf("RE 1", "rfast")).toBe("RE1");
    expect(lineKeyOf("56", "ld")).toBe("#56");
    expect(lineKeyOf("IC56", "ld")).toBe("#56");
    expect(lineKeyOf("FLX10", "ld")).toBe("#FLX10");
    expect(lineKeyOf("FEX", "rfast")).toBe("FEX");
  });

  it("takes a product, a special train and a blank for no line", () => {
    for (const name of ["IC", "RJ", "DRF", "P", "Os", " ", null]) {
      expect(lineKeyOf(name, "ld")).toBeNull();
    }
    expect(lineKeyOf("RE", "rfast")).toBeNull();
  });

  it("writes it as people read it", () => {
    expect(displayNameOf("RE1", "RE")).toBe("RE 1");
    expect(displayNameOf("S 41", "S")).toBe("S 41");
    expect(displayNameOf("11", "ICE")).toBe("ICE 11");
    expect(displayNameOf("84", null)).toBe("84");
    expect(slugOf("Lößnitzgrundbahn (Görlitz)")).toBe("loessnitzgrundbahn-goerlitz");
  });
});

describe("splitByStops", () => {
  it("keeps two RE1 without common track apart and joins the routes of one", () => {
    const rhine = pattern({ routeKey: "a" });
    const short = pattern({ routeKey: "b", stops: [1, 2] });
    const havel = pattern({ routeKey: "c", stops: [10, 11, 12] });
    const groups = splitByStops([rhine, short, havel], false);
    expect(groups.map((group) => group.map(({ routeKey }) => routeKey))).toEqual([
      ["a", "b"],
      ["c"],
    ]);
  });

  it("does not join regional lines that share one junction", () => {
    const groups = splitByStops(
      [pattern({ routeKey: "a" }), pattern({ routeKey: "b", stops: [3, 4, 5, 6] })],
      false,
    );
    expect(groups).toHaveLength(2);
  });
});

describe("directionsOf", () => {
  it("tells the way back by the order of its stops, not by the feed's direction alone", () => {
    const there = pattern({ patternId: "there" });
    const back = pattern({ patternId: "back", stops: [3, 2, 0], directionId: 0, allTrips: 9 });
    const { patterns } = directionsOf([there, back]);
    expect(patterns.map((list) => list.map(({ patternId }) => patternId))).toEqual([
      ["there"],
      ["back"],
    ]);
  });
});

describe("withIds", () => {
  const draft = (base: string, anchor: string, trips: number) => ({
    patterns: [],
    base,
    anchor,
    trips,
  });

  it("adds the stop only where one operator runs two lines of one name", () => {
    const alone = draft("re1.nx", "koeln", 9);
    const dresden = draft("s1.db", "dresden", 9);
    const leipzig = draft("s1.db", "leipzig", 5);
    const ids = withIds([alone, dresden, leipzig]);
    expect([ids.get(alone), ids.get(dresden), ids.get(leipzig)]).toEqual([
      "re1.nx",
      "s1.db.dresden",
      "s1.db.leipzig",
    ]);
  });
});

const PLACES = ["Aachen Hbf", "Köln Hbf", "Düsseldorf Hbf", "Hamm Hbf"].map((name, index) => ({
  id: `0190f000-0000-7000-8000-00000000000${index}`,
  name,
  eva: null,
  lon: 6 + index,
  lat: 51,
  land: "DE-NW",
}));

function line(
  id: string,
  name: string,
  more: Partial<CatalogueLine["summary"]> = {},
): CatalogueLine {
  const main = pattern();
  const place = (index: number) => ({
    stopPlaceId: PLACES[index]?.id ?? "",
    name: PLACES[index]?.name ?? "",
  });
  return {
    summary: {
      id,
      name,
      rawName: name.replace(" ", ""),
      productName: "RE",
      category: "rfast",
      foreign: false,
      operators: [{ id: "nx", name: "National Express", tripsToday: 5 }],
      termini: [place(0), place(3)],
      lands: ["DE-NW"],
      colour: null,
      stops: 4,
      lengthKm: 218.4,
      tripsToday: 5,
      firstDeparture: null,
      lastArrival: null,
      bbox: [6, 51, 9, 51],
      ...more,
    },
    patterns: [main],
    directions: [[main], []],
    mains: [main, undefined],
    stops: new Set(main.stops),
  };
}

const lines = [
  line("re1.nx", "RE 1"),
  line("re11.nx", "RE 11", { tripsToday: 0 }),
  line("11.db", "ICE 11", { category: "hsr", lands: ["DE-BY"], productName: "ICE", rawName: "11" }),
];
const catalogue: LineCatalogue = {
  version: { id: 7, label: "test" },
  serviceDate: "2026-11-13",
  places: PLACES,
  lines,
  shapes: new Map(),
  byId: new Map(lines.map((entry) => [entry.summary.id, entry])),
  byRoute: new Map(),
};
const ids = (filter: Partial<Parameters<typeof listLines>[1]>) =>
  listLines(catalogue, { sort: "relevance", ...filter }).lines.map(({ id }) => id);

describe("listLines", () => {
  it("puts long distance first and a line named exactly before its likes", () => {
    expect(ids({})).toEqual(["11.db", "re1.nx", "re11.nx"]);
    expect(ids({ q: "re1" })[0]).toBe("re1.nx");
    expect(ids({ q: "ice 11" })).toEqual(["11.db"]);
  });

  it("finds a line by a stop, with a typo, and nothing for a word no line has", () => {
    expect(ids({ q: "re dusseldorf" })).toContain("re1.nx");
    expect(ids({ q: "re achen" })).toContain("re1.nx");
    expect(ids({ q: "re stralsund" })).toEqual([]);
  });

  it("filters, and counts beside each choice what that choice alone would change", () => {
    expect(ids({ running: true })).toEqual(["11.db", "re1.nx"]);
    const { lines: found, facets } = listLines(catalogue, {
      sort: "name",
      categories: ["rfast"],
      land: "DE-NW",
    });
    expect(found.map(({ id }) => id)).toEqual(["re1.nx", "re11.nx"]);
    expect(facets.categories).toEqual([{ category: "rfast", lines: 2 }]);
    expect(facets.lands).toEqual([{ land: "DE-NW", lines: 2 }]);
  });
});

describe("resolveLine", () => {
  it("takes its own id, search's id and an id whose stop part is new or gone", () => {
    expect(resolveLine(catalogue, "re1.nx")?.summary.id).toBe("re1.nx");
    expect(resolveLine(catalogue, "nx:RE1")?.summary.id).toBe("re1.nx");
    expect(resolveLine(catalogue, "re1.nx.koeln-hbf")?.summary.id).toBe("re1.nx");
    expect(resolveLine(catalogue, "re9.nx")).toBeNull();
    expect(resolveLine(catalogue, "nonsense")).toBeNull();
  });
});

const row = (overrides: Partial<SectionRow> = {}): SectionRow => ({
  direction: 0,
  section: 0,
  hour: null,
  runs: 40,
  median: 20.4,
  p90: 180,
  losing: 10,
  gaining: 6,
  mean: 37.46,
  delay: 120,
  run_scheduled: 600,
  run_actual: 720,
  ...overrides,
});

describe("profile", () => {
  it("shows no figure below the minimum number of runs", () => {
    expect(figuresOf(row({ runs: 19 }), 20)).toMatchObject({
      status: "too_few_runs",
      runs: 19,
      medianChangeS: null,
      losingShare: null,
    });
    expect(figuresOf(undefined, 20)).toMatchObject({ status: "no_runs", runs: 0 });
    expect(figuresOf(row(), 20)).toMatchObject({ medianChangeS: 20, losingShare: 0.25 });
  });

  it("gives the share of runs that make up a minute or more and the mean change, which a median of 0 hides", () => {
    expect(figuresOf(row(), 20)).toMatchObject({ gainingShare: 0.15, meanChangeS: 37 });
    expect(figuresOf(row({ runs: 19 }), 20)).toMatchObject({
      gainingShare: null,
      meanChangeS: null,
    });
  });

  const shape = {
    kind: "measured" as const,
    coordinates: [],
    lengthM: 60_000,
    stopArcM: [0, 20_000, 40_000, 60_000],
  };

  it("gives each section its place on the track and its speeds", () => {
    const [entry] = lines;
    if (!entry) throw new Error("no line");
    const rows = [row(), row({ section: 1, runs: 3 }), row({ hour: 7, runs: 9 })];
    const direction = profileDirection(catalogue, entry, 0, shape, rows, true);
    expect(direction?.sections.map(({ status }) => status)).toEqual([
      "known",
      "too_few_runs",
      "no_runs",
    ]);
    expect(direction?.sections[0]).toMatchObject({
      fromM: 0,
      toM: 20_000,
      speed: { scheduledKmh: 120, observedKmh: 100 },
    });
    expect(direction?.sections[1]?.speed).toEqual({ scheduledKmh: null, observedKmh: null });
    expect(direction?.hours).toEqual([
      {
        hour: 7,
        sections: [
          expect.objectContaining({ status: "known", runs: 9 }),
          expect.objectContaining({ status: "no_runs" }),
          expect.objectContaining({ status: "no_runs" }),
        ],
      },
    ]);
    expect(profileDirection(catalogue, entry, 1, shape, rows, false)).toBeNull();
  });

  it("puts the trips of the day on the stops of direction 0, what happened apart from what is expected", () => {
    const [entry] = lines;
    if (!entry) throw new Error("no line");
    const { axis, axisKind } = axisOf(catalogue, entry, { ...shape, stopArcM: null });
    expect(axisKind).toBe("straight");
    expect(axis[1]?.distanceM).toBeGreaterThan(69_000);
    const at = Date.parse("2026-11-13T09:00:00Z");
    const stops = PLACES.slice(0, 3).map(({ id, name }, stopIndex) => ({
      stopIndex,
      stopPlaceId: id,
      name,
    }));
    const forecast = (stopIndex: number, time: string) => ({
      stopIndex,
      arrival: Date.parse(time),
      departure: Date.parse(time),
      arrivalDelayS: 60,
      departureDelayS: 60,
      cancelled: false,
    });
    const trip = lineTripOf(
      {
        trip: {
          tripInstanceId: "t",
          train: { title: "RE1", trainNumber: "1" },
        } as Parameters<typeof lineTripOf>[0]["trip"],
        direction: 0,
        stops,
        times: new Map(
          stops.map(({ stopIndex }) => [
            stopIndex,
            { arrivalS: 36_000 + stopIndex * 600, departureS: 36_000 + stopIndex * 600 },
          ]),
        ),
        forecast: {
          sourceId: "delfi-gtfs-rt",
          stops: new Map([
            [0, forecast(0, "2026-11-13T08:59:00Z")],
            [1, forecast(1, "2026-11-13T09:12:00Z")],
          ]),
        },
      },
      new Map(PLACES.slice(0, 3).map(({ id }, index) => [id, index])),
      "2026-11-13",
      at,
    );
    expect(trip.calls.map(({ kind }) => kind)).toEqual(["happened", "predicted", "none"]);
    expect(trip.calls[0]).toMatchObject({
      scheduledArrivalS: null,
      scheduledDepartureS: 36_000,
      arrivalS: null,
      departureS: 35_940,
    });
    expect(trip.calls[2]?.scheduledDepartureS).toBeNull();
  });
});

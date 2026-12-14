import { describe, expect, it } from "vitest";
import type { TimetableNetwork } from "../boards/network.ts";
import { stationItems } from "../boards/pickers.ts";
import { foldText } from "./fold.ts";
import { SAME_PLACE_ROWS } from "./same-place-rows.ts";
import { SearchIndex } from "./search-index.ts";
import { foldStationMembers, type StationMembers } from "./station-members.ts";
import { type StationRow, stationRecordsOf } from "./timetable-source.ts";

interface Listed {
  readonly id: string;
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
}

const metres = (a: Listed, b: Listed) =>
  Math.hypot(
    (a.lat - b.lat) * 111_200,
    (a.lon - b.lon) * 111_200 * Math.cos((a.lat * Math.PI) / 180),
  );

/** Pairs of a list that show one display name within 250 m. */
function twice(list: readonly Listed[]): string[] {
  const found: string[] = [];
  list.forEach((a, i) => {
    for (const b of list.slice(i + 1)) {
      if (foldText(a.name) === foldText(b.name) && metres(a, b) <= 250) {
        found.push(`${a.name} ${a.id} ${b.id} ${Math.round(metres(a, b))} m`);
      }
    }
  });
  return found;
}

type Place = readonly [string, string, number, number, string | null];

const defaultTrains = ([id, , , , station]: Place): number =>
  station === id ? 40 : station ? 6 : 1;

function rowsOf(places: readonly Place[], trainsOf = defaultTrains): StationRow[] {
  return places.map((place) => {
    const [id, name, lon, lat] = place;
    return {
      stop_place_id: id,
      name,
      other_names: null,
      eva: null,
      dhid: null,
      stop_id: `stop-${id}`,
      lon,
      lat,
      trains: trainsOf(place),
      lines: [{ line: "RB1", product: null, source: null, category: "reg" }],
      in_newest_feed: true,
      stop_id_seen_ms: null,
      stop_id_is_row: true,
      stop_id_synthesised: false,
    };
  });
}

function membersOf(places: readonly Place[]): StationMembers[] {
  return [
    ...Map.groupBy(
      places.filter(([, , , , station]) => station !== null),
      ([, , , , station]) => station as string,
    ),
  ].map(([stationId, members]) => ({ stationId, memberIds: members.map(([id]) => id) }));
}

const NAMES = [...new Set(SAME_PLACE_ROWS.map(([, name]) => name))];

function searchIndex(
  places: readonly Place[] = SAME_PLACE_ROWS,
  trainsOf = defaultTrains,
): SearchIndex {
  const rows = rowsOf(places, trainsOf);
  const folded = foldStationMembers(rows, membersOf(places));
  return SearchIndex.of({
    serviceDate: "2026-11-13",
    timetableVersion: "53",
    stations: stationRecordsOf(folded.rows, folded.stopIdRows),
    sameStations: folded.sameAs,
    stopIds: rows.map((row) => ({
      stopId: `stop-${row.stop_place_id}`,
      stationId: row.stop_place_id,
    })),
    trains: [],
    lines: [],
    places: [],
  });
}

function network(places: readonly Place[] = SAME_PLACE_ROWS): TimetableNetwork {
  const indexOf = new Map(places.map(([id], index) => [id, index]));
  return {
    version: 53,
    places: places.map(([id, name, lon, lat]) => ({ id, name, eva: null, lon, lat, land: null })),
    routes: new Map(),
    patterns: new Map(places.map(([id], index) => [id, [index]])),
    routePatterns: [],
    stations: new Map(
      membersOf(places).map(({ stationId, memberIds }) => [
        indexOf.get(stationId) as number,
        { tier: 3, members: memberIds.map((id) => indexOf.get(id) as number) },
      ]),
    ),
  };
}

/** One train a day per call counted, so search and the picker see the same counts. */
function pickerItems(places: readonly Place[], trainsOf = defaultTrains) {
  const rows = places.flatMap((place) =>
    Array.from({ length: trainsOf(place) }, () => ({ patternId: place[0], category: "reg" })),
  );
  return stationItems(network(places), rows);
}

describe("one station once, over the stop places of the timetable that share a name", () => {
  it("search lists no display name twice within 250 m", () => {
    const index = searchIndex();
    const found = NAMES.flatMap((name) =>
      twice(
        index
          .search(name, { locale: "en", limit: 20 })
          .flatMap((result) => (result.kind === "station" ? [result] : [])),
      ),
    );
    expect([...new Set(found)]).toEqual([]);
  });

  it("the station picker lists no display name twice within 250 m", () => {
    expect(twice(pickerItems(SAME_PLACE_ROWS))).toEqual([]);
  });

  it("keeps a second name of one station and a namesake farther than 250 m", () => {
    const index = searchIndex();
    const names = (q: string) =>
      index
        .search(q, { locale: "en", limit: 20 })
        .flatMap((result) => (result.kind === "station" ? [result.name] : []));
    expect(names("Frankfurt (Main) Hbf")).toEqual(
      expect.arrayContaining(["Frankfurt (Main) Hbf", "Frankfurt (Main) Hbf tief"]),
    );
    expect(names("Niebüll")).toEqual(expect.arrayContaining(["Niebüll", "Niebüll neg"]));
    expect(names("Zittau").filter((name) => name === "Zittau")).toHaveLength(2);
  });

  it("a deep link to a stop place left out of search opens the station that stands for it", () => {
    const index = searchIndex();
    expect(index.station("a878f8be-d28e-5569-9188-adeb735afdd3")?.id).toBe(
      "2c655c84-84e4-5088-b0f2-a0c4e391ae0e",
    );
    expect(index.stationIdOfStop("stop-a878f8be-d28e-5569-9188-adeb735afdd3")).toBe(
      "2c655c84-84e4-5088-b0f2-a0c4e391ae0e",
    );
  });
});

describe("a station of station_tier folded into another of its name", () => {
  const north = (lat: number, metres: number) => lat + metres / 111_200;
  const PLACES: Place[] = [
    ["a", "Xstadt", 7, 51, "a"],
    ["a-deep", "Xstadt tief", 7, north(51, 10), "a"],
    ["b", "Xstadt", 7, north(51, 100), "b"],
    ["b-same", "Xstadt", 7, north(51, 120), "b"],
    ["b-deep", "Xstadt tief", 7, north(51, 110), "b"],
  ];
  const TRAINS: Record<string, number> = { a: 30, "a-deep": 3, b: 5, "b-same": 1, "b-deep": 2 };
  const trainsOf = ([id]: Place) => TRAINS[id] ?? 0;

  it("sends the second station and its member of the same name to the survivor in search", () => {
    const index = searchIndex(PLACES, trainsOf);
    expect(index.station("b")?.id).toBe("a");
    expect(index.station("b-same")?.id).toBe("a");
    expect(index.stationIdOfStop("stop-b-same")).toBe("a");
    const found = index
      .search("Xstadt", { locale: "en", limit: 20 })
      .flatMap((result) => (result.kind === "station" ? [result.name] : []));
    expect(found.sort()).toEqual(["Xstadt", "Xstadt tief"]);
  });

  it("counts the second station and its members into the survivor in the picker", () => {
    expect(pickerItems(PLACES, trainsOf).map(({ id, name, trains }) => [id, name, trains])).toEqual(
      [["a", "Xstadt", 41]],
    );
  });
});

describe("search and the station picker choose one survivor", () => {
  const DUISBURG = SAME_PLACE_ROWS.filter(([, name]) => name === "Duisburg Hbf");
  const survivors = (places: readonly Place[], trainsOf: (place: Place) => number) => {
    const searched = searchIndex(places, trainsOf)
      .search("Duisburg Hbf", { locale: "en", limit: 5 })
      .flatMap((result) => (result.kind === "station" ? [result.id] : []));
    const picked = pickerItems(places, trainsOf).map(({ id }) => id);
    return { searched, picked };
  };

  it.each([
    ["the tier station", DUISBURG, () => 3, "2c655c84-84e4-5088-b0f2-a0c4e391ae0e"],
    [
      "the smallest id when neither is a tier station and both run as many trains",
      DUISBURG.map(([id, name, lon, lat]): Place => [id, name, lon, lat, null]),
      () => 3,
      "2c655c84-84e4-5088-b0f2-a0c4e391ae0e",
    ],
    [
      "the busier when neither is a tier station",
      DUISBURG.map(([id, name, lon, lat]): Place => [id, name, lon, lat, null]),
      ([id]: Place) => (id.startsWith("a878") ? 9 : 2),
      "a878f8be-d28e-5569-9188-adeb735afdd3",
    ],
  ] as const)("%s", (_, places, trainsOf, survivor) => {
    expect(survivors(places, trainsOf)).toEqual({ searched: [survivor], picked: [survivor] });
  });
});

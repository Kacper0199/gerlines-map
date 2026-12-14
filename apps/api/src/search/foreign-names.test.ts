import type { SearchResult } from "@gerlines/schema/search";
import { describe, expect, it } from "vitest";
import type { ForeignPlace } from "./foreign-places.ts";
import type { PlaceRecord, SearchData, StationRecord } from "./records.ts";
import { SearchIndex, type SearchOptions } from "./search-index.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function station(n: number, name: string, trainsToday: number, eva: number | null): StationRecord {
  return {
    id: id(n),
    name,
    otherNames: [],
    lon: 10,
    lat: 50,
    eva,
    dhid: null,
    stopId: null,
    lines: [],
    trainsToday,
  };
}

function town(placeId: string, names: PlaceRecord["names"], rank: number): PlaceRecord {
  return {
    id: placeId,
    type: "town",
    names,
    region: null,
    landCode: null,
    lon: 10,
    lat: 50,
    bbox: null,
    rank,
  };
}

const KOELN = "town:05315000";
const MUENCHEN = "town:09162000";
const OBERDING = "town:09177133";
const STRASBURG = "town:13071001";
const FOREIGN: readonly ForeignPlace[] = [
  { item: "Q1085", local: ["Praha"], names: { de: "Prag", en: "Prague", pl: "Praga" } },
  { item: "Q6602", local: ["Strasbourg"], names: { de: "Straßburg", pl: "Strasburg" } },
];

function data(): SearchData {
  return {
    serviceDate: "2026-11-18",
    timetableVersion: "1",
    stations: [
      station(1, "Köln Hbf", 900, 8000207),
      station(2, "Köln Messe/Deutz", 950, 8003368),
      station(3, "München Hbf", 2000, 8000261),
      station(4, "Flughafen München", 290, 8004168),
      station(5, "Praha hlavni nadrazi", 65, null),
      station(6, "Praha-Holesovice", 40, 5400014),
      station(7, "Strasbourg", 84, 8700023),
      station(8, "Strasburg", 30, 8013084),
    ],
    trains: [],
    lines: [],
    places: [
      town(KOELN, { en: "Cologne", de: "Köln", pl: "Kolonia" }, 2),
      town(MUENCHEN, { en: "Munich", de: "München", pl: "Monachium" }, 2),
      town(OBERDING, { en: "Oberding", de: "Oberding", pl: "Oberding" }, 0),
      town(
        STRASBURG,
        { en: "Strasburg (Uckermark)", de: "Strasburg (Uckermark)", pl: "Strasburg (Uckermark)" },
        0,
      ),
    ],
    aliases: [
      { name: "Cologne", language: "en", placeId: KOELN },
      { name: "Kolonia", language: "pl", placeId: KOELN },
      { name: "Munich", language: "en", placeId: MUENCHEN },
    ],
    stationPlaces: [
      { stationId: id(1), placeIds: [KOELN], tier: 1 },
      { stationId: id(2), placeIds: [KOELN], tier: 1 },
      { stationId: id(3), placeIds: [MUENCHEN], tier: 1 },
      { stationId: id(4), placeIds: [OBERDING], tier: 1 },
      { stationId: id(8), placeIds: [STRASBURG], tier: 3 },
    ],
  };
}

const index = SearchIndex.of(data(), { foreignPlaces: FOREIGN });

function find(query: string, options: Partial<SearchOptions> = {}) {
  return index.search(query, { limit: 10, locale: "en", ...options });
}

function named(results: readonly SearchResult[]): string[] {
  return results.map((r) => {
    if (r.kind !== "station" && r.kind !== "place") return r.kind;
    return r.foundAs === undefined ? r.name : `${r.name} (${r.foundAs})`;
  });
}

describe("towns abroad by their names in English, German and Polish", () => {
  it("leads from a town's label to its stations, the busiest first", () => {
    expect(named(find("Prague"))).toEqual([
      "Praha hlavni nadrazi (Prague)",
      "Praha-Holesovice (Prague)",
    ]);
    expect(named(find("Praga", { locale: "pl" }))[0]).toBe("Praha hlavni nadrazi (Praga)");
    expect(named(find("Straßburg", { locale: "de" }))[0]).toBe("Strasbourg (Straßburg)");
  });

  it("ranks a label that folds like a name in Germany as an alias in every language", () => {
    expect(named(find("Strasburg", { locale: "pl" }))).toEqual([
      "Strasburg",
      "Strasburg (Uckermark)",
      "Strasbourg (Strasburg)",
    ]);
    expect(named(find("Strasburg", { locale: "de" }))).toEqual([
      "Strasburg",
      "Strasburg (Uckermark)",
      "Strasbourg (Strasburg)",
    ]);
  });

  it("adds no label without the committed table's town and leaves names typed as they are", () => {
    const plain = SearchIndex.of(data(), { foreignPlaces: [] });
    expect(plain.search("Prague", { limit: 10, locale: "en" })).toEqual([]);
    expect(named(find("Praha"))[0]).toBe("Praha hlavni nadrazi");
  });
});

describe("station-type words", () => {
  it("answers a main-station word with the town's main station", () => {
    expect(named(find("Cologne Central Station"))).toEqual(["Köln Hbf (Cologne)"]);
    expect(named(find("Kolonia dworzec główny", { locale: "pl" }))).toEqual(["Köln Hbf (Kolonia)"]);
    expect(named(find("Prague main station"))).toEqual(["Praha hlavni nadrazi (Prague)"]);
  });

  it("answers an airport word with the airport station, also one outside the town", () => {
    expect(named(find("Munich Airport"))).toEqual(["Flughafen München"]);
    expect(named(find("lotnisko Monachium", { locale: "pl" }))).toEqual(["Flughafen München"]);
  });

  it("answers a word for any station with the town's stations", () => {
    expect(named(find("Köln Bahnhof", { locale: "de" }))).toEqual(["Köln Hbf", "Köln Messe/Deutz"]);
  });

  it("reads a German main-station word as a word of the names when they hold it", () => {
    expect(named(find("Köln Hbf", { locale: "de" }))).toEqual(["Köln Hbf"]);
  });

  it("asks for stations only when stations are asked for", () => {
    expect(find("Cologne Central Station", { kinds: ["place"] })).toEqual([]);
  });
});

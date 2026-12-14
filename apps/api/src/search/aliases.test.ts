import { SearchResult } from "@gerlines/schema/search";
import { describe, expect, it } from "vitest";
import type { PlaceRecord, SearchData, StationRecord } from "./records.ts";
import { SearchIndex, type SearchOptions } from "./search-index.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function station(n: number, name: string, trainsToday: number): StationRecord {
  return {
    id: id(n),
    name,
    otherNames: [],
    lon: 6.09,
    lat: 50.77,
    eva: null,
    dhid: null,
    stopId: null,
    lines: [],
    trainsToday,
  };
}

function place(
  placeId: string,
  type: PlaceRecord["type"],
  names: PlaceRecord["names"],
  rank: number,
): PlaceRecord {
  return {
    id: placeId,
    type,
    names,
    region: null,
    landCode: type === "town" ? null : "DE-BY",
    lon: 10,
    lat: 50,
    bbox: type === "town" ? null : [9, 49, 11, 51],
    rank,
  };
}

const AACHEN = "town:05334002";
const FLENSBURG = "town:01001000";
const MUENCHEN = "town:09162000";
const OBERBAYERN = "region:Q10562";
const stations = [
  station(1, "Aachen Hbf", 300),
  station(2, "Aachen Schanz", 90),
  station(3, "Aachen West", 60),
  station(4, "München Hbf", 2000),
  station(5, "Bonn Hbf", 400),
  station(6, "Rothe Erde", 50),
  station(7, "Würselen", 70),
  station(8, "München Ost", 2500),
];

function data(): SearchData {
  return {
    serviceDate: "2026-11-07",
    timetableVersion: "1",
    stations,
    trains: [],
    lines: [],
    places: [
      place(AACHEN, "town", { en: "Aachen", de: "Aachen", pl: "Aachen" }, 2),
      place(FLENSBURG, "town", { en: "Flensburg", de: "Flensburg", pl: "Flensburg" }, 2),
      place(MUENCHEN, "town", { en: "Munich", de: "München", pl: "Monachium" }, 2),
      place("land:DE-BY", "land", { en: "Bavaria", de: "Bayern", pl: "Bawaria" }, 3),
    ],
    aliases: [
      { name: "Akwizgran", language: "pl", placeId: AACHEN },
      { name: "Aix la Chapelle", language: "en", placeId: AACHEN },
      { name: "Bonn", language: "en", placeId: AACHEN },
      { name: "Flensborg", language: "en", placeId: FLENSBURG },
      { name: "Monachium", language: "pl", placeId: MUENCHEN },
      { name: "Freistaat", language: "de", placeId: "land:DE-BY" },
      { name: "Upper Bavaria", language: "en", placeId: OBERBAYERN },
      { name: "Oberbayern", language: "de", placeId: OBERBAYERN },
      { name: "Nowhere", language: "en", placeId: "town:99999999" },
      { name: "Aachen am Wurm", language: "de", placeId: AACHEN },
    ],
    stationPlaces: [
      { stationId: id(1), placeIds: [AACHEN], tier: 1 },
      { stationId: id(2), placeIds: [AACHEN], tier: 3 },
      { stationId: id(3), placeIds: [AACHEN], tier: 2 },
      { stationId: id(6), placeIds: [AACHEN], tier: null },
      { stationId: id(4), placeIds: [MUENCHEN, OBERBAYERN], tier: 1 },
      { stationId: id(7), placeIds: [], nearPlaceIds: [AACHEN], tier: 2 },
      { stationId: id(8), placeIds: [MUENCHEN, OBERBAYERN], tier: 1 },
    ],
  };
}

const index = SearchIndex.of(data());

function find(query: string, options: Partial<SearchOptions> = {}) {
  return index.search(query, { limit: 10, locale: "de", ...options });
}

function named(results: readonly SearchResult[]): string[] {
  return results.map((r) => {
    if (r.kind !== "station" && r.kind !== "place") return r.kind;
    return r.foundAs === undefined ? r.name : `${r.name} (${r.foundAs})`;
  });
}

describe("search through place aliases (WP-13.5)", () => {
  it("leads from an alias to its town, then to the town's stations by tier", () => {
    expect(named(find("Akwizgran"))).toEqual([
      "Aachen (Akwizgran)",
      "Aachen Hbf (Akwizgran)",
      "Aachen West (Akwizgran)",
      "Aachen Schanz (Akwizgran)",
      "Rothe Erde (Akwizgran)",
      "Würselen (Akwizgran)",
    ]);
  });

  it("puts a Hauptbahnhof first among the stations of a tier, as when the town is typed", () => {
    expect(named(find("Monachium")).slice(0, 3)).toEqual([
      "München",
      "München Hbf (Monachium)",
      "München Ost (Monachium)",
    ]);
  });

  it("adds the stations only for an alias typed in full, and not for one word of a long alias", () => {
    expect(named(find("Akwiz"))).toEqual(["Aachen (Akwizgran)"]);
    expect(named(find("Wurm"))).toEqual([]);
    expect(named(find("Aachen am Wurm"))[0]).toBe("Aachen (Aachen am Wurm)");
  });

  it("finds an alias while it is typed and despite a typo when nothing matches as typed", () => {
    expect(named(find("Akwiz"))[0]).toBe("Aachen (Akwizgran)");
    expect(named(find("Akwizgarn"))[0]).toBe("Aachen (Akwizgran)");
    expect(named(find("aix la chap"))[0]).toBe("Aachen (Aix la Chapelle)");
  });

  it("picks among the town's stations with the words typed beside the alias", () => {
    expect(named(find("Akwizgran Hbf"))).toEqual(["Aachen Hbf (Akwizgran)"]);
    expect(named(find("Monachium Hbf"))[0]).toBe("München Hbf (Monachium)");
    expect(named(find("Akwizgran Schanz"))).toEqual(["Aachen Schanz (Akwizgran)"]);
  });

  it("shows a place matched by its own names without an alias", () => {
    const answer = find("Aachen");
    expect(named(answer).slice(0, 2)).toEqual(["Aachen", "Aachen Hbf"]);
    expect(answer.some((result) => "foundAs" in result && result.foundAs)).toBe(false);
  });

  it("keeps a name as typed above an alias of the same words", () => {
    expect(named(find("Bonn"))).toEqual([
      "Bonn Hbf",
      "Aachen (Bonn)",
      "Aachen Hbf (Bonn)",
      "Aachen West (Bonn)",
      "Aachen Schanz (Bonn)",
      "Rothe Erde (Bonn)",
    ]);
    expect(named(find("Bonn", { kinds: ["station"], limit: 10 }))).toContain("Würselen (Bonn)");
  });

  it("leads the alias of a town without a station to the place alone, and leaves out an unknown place", () => {
    expect(named(find("Flensborg"))).toEqual(["Flensburg (Flensborg)"]);
    expect(find("Flensborg", { kinds: ["station"] })).toEqual([]);
    expect(find("Nowhere")).toEqual([]);
    expect(named(find("Freistaat"))).toEqual(["Bayern (Freistaat)"]);
  });

  it("leads from a region's names to its stations, a region having no place of its own", () => {
    expect(named(find("Oberbayern"))).toEqual([
      "München Hbf (Oberbayern)",
      "München Ost (Oberbayern)",
    ]);
    expect(named(find("Upper Bavaria", { locale: "en" }))[0]).toBe("München Hbf (Upper Bavaria)");
    expect(find("Oberbayern", { kinds: ["place"] })).toEqual([]);
  });

  it("answers only the kinds asked for", () => {
    expect(named(find("Akwizgran", { kinds: ["station"] }))[0]).toBe("Aachen Hbf (Akwizgran)");
    expect(named(find("Akwizgran", { kinds: ["place"] }))).toEqual(["Aachen (Akwizgran)"]);
    expect(find("Akwizgran", { kinds: ["train", "line"] })).toEqual([]);
  });

  it("answers within the shared contract", () => {
    for (const query of ["Akwizgran", "Upper Bavaria", "Monachium Hbf", "Freistaat"]) {
      for (const result of find(query)) expect(SearchResult.safeParse(result).success).toBe(true);
    }
  });

  it("is the same index without aliases when the tables are empty", () => {
    const plain = SearchIndex.of({ ...data(), aliases: [], stationPlaces: [] });
    expect(plain.search("Akwizgran", { limit: 10, locale: "de" })).toEqual([]);
    expect(named(plain.search("Aachen", { limit: 10, locale: "de" }))).toEqual(
      named(find("Aachen")),
    );
  });
});

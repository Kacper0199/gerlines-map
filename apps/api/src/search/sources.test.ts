import { SearchResponse, StationAnswer } from "@gerlines/schema/search";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { FILE_SOURCES, type SourceRow } from "../stats/source-catalog.ts";
import { TEST_SOURCE_ROWS } from "../stats/test-data.ts";
import type { SearchData } from "./records.ts";
import { SearchService } from "./service.ts";
import type { SearchSourceData } from "./sources.ts";
import { KOELN_HBF, MUENCHEN_HBF, SEARCH_NOW_MS, testData } from "./test-data.ts";

const silent = { error: () => undefined };

const STADA: SourceRow = {
  id: "db-stada-stations",
  name: "DB StaDa station data, full list",
  homepage: "https://developers.deutschebahn.com/db-api-marketplace/apis/product/stada",
  licence: "CC-BY-4.0",
  licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
  attribution: "Deutsche Bahn AG",
};
const WIKIDATA: SourceRow = {
  id: "wikidata",
  name: "Wikidata",
  homepage: "https://www.wikidata.org/",
  licence: "CC0-1.0",
  licenceUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
  attribution: "Wikidata contributors",
};

const DATA: SearchSourceData = {
  rows: new Map([...TEST_SOURCE_ROWS, [STADA.id, STADA], [WIKIDATA.id, WIKIDATA]]),
  timetable: { sourceId: "delfi-gtfs", version: "2026-10-17T14:46:34" },
  nameSources: new Map([[KOELN_HBF, "db-stada-stations"]]),
  aliasSources: [{ id: "wikidata", version: "2026-11-13" }],
};

const GTFSDE_FV: SourceRow = {
  id: "gtfsde-static-fv",
  name: "gtfs.de static GTFS, long distance rail",
  homepage: "https://gtfs.de/",
  licence: "CC-BY-4.0",
  licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
  attribution: "DELFI e.V. and GTFS.de",
};

/** München Hbf with the chips of a long-distance line whose product gtfs.de named, and a regional line. */
function withProductChips(data: SearchData): SearchData {
  return {
    ...data,
    stations: data.stations.map((station) =>
      station.id === MUENCHEN_HBF
        ? {
            ...station,
            lines: ["ICE 41", "RE1"],
            linesOmitted: 7,
            lineSources: ["delfi-gtfs", "gtfsde-static-fv"],
          }
        : station,
    ),
  };
}

async function appWith(
  sources: SearchSourceData | null | "failing",
  edit: (data: SearchData) => SearchData = (data) => data,
) {
  const { places, ...timetable } = edit(testData());
  const service = new SearchService({
    timetable: {
      load: async () => timetable,
      ...(sources === null
        ? {}
        : {
            sources: async () => {
              if (sources === "failing") throw new Error("source table away");
              return sources;
            },
          }),
    },
    places: async () => places,
    now: () => SEARCH_NOW_MS,
    logger: silent,
  });
  await service.ready();
  return createApp({ search: service, logger: silent, now: () => SEARCH_NOW_MS });
}

const rolesOf = (body: { sources?: { role: string; id: string }[] | undefined }) =>
  body.sources?.map((source) => [source.role, source.id]);

describe("the sources block of search", () => {
  it("names the timetable version of the day and a display name taken from DB StaDa", async () => {
    const app = await appWith(DATA);
    const body = SearchResponse.parse(
      await (await app.request("/api/v1/search?q=koeln%20hbf&kinds=station")).json(),
    );
    expect(body.results[0]?.id).toBe(KOELN_HBF);
    expect(rolesOf(body)).toEqual([
      ["timetable", "delfi-gtfs"],
      ["names", "db-stada-stations"],
    ]);
    expect(body.sources?.[0]).toMatchObject({
      version: "2026-10-17T14:46:34",
      from: "2026-11-07",
      to: "2026-11-07",
      licence: { id: "CC-BY-4.0" },
    });
  });

  it("names BKG VG250 for a place and Natural Earth admin 1 for a Land's name that is not the German one", async () => {
    const app = await appWith(DATA);
    const polish = SearchResponse.parse(
      await (await app.request("/api/v1/search?q=bayern&lang=pl&kinds=place")).json(),
    );
    expect(polish.results[0]).toMatchObject({ name: "Bawaria" });
    expect(rolesOf(polish)).toEqual([
      ["timetable", "delfi-gtfs"],
      ["places", "bkg-vg250"],
      ["places", "natural-earth-admin-1"],
    ]);
    expect(polish.sources?.find((source) => source.id === "natural-earth-admin-1")).toMatchObject({
      name: "Natural Earth 10m admin 1",
      version: "5.1.1",
      attribution: "Natural Earth",
    });
    expect(polish.sources?.find((source) => source.id === "bkg-vg250")).toMatchObject({
      attribution: FILE_SOURCES["bkg-vg250"]?.attribution,
      version: "2026-01-01",
    });
    const german = SearchResponse.parse(
      await (await app.request("/api/v1/search?q=bayern&lang=de&kinds=place")).json(),
    );
    expect(rolesOf(german)).toEqual([
      ["timetable", "delfi-gtfs"],
      ["places", "bkg-vg250"],
    ]);
  });

  it("names Natural Earth admin 1 for the Land beside a town whose own name is German in every language", async () => {
    const app = await appWith(DATA);
    const body = SearchResponse.parse(
      await (await app.request("/api/v1/search?q=koelln-reisiek&lang=pl&kinds=place")).json(),
    );
    expect(body.results[0]).toMatchObject({ name: "Kölln-Reisiek", region: "Szlezwik-Holsztyn" });
    expect(rolesOf(body)).toEqual([
      ["timetable", "delfi-gtfs"],
      ["places", "bkg-vg250"],
      ["places", "natural-earth-admin-1"],
    ]);
  });

  it("names Natural Earth populated places for a town's own name that is not the German one", async () => {
    const { places, ...timetable } = testData();
    const koeln = places.find((place) => place.id === "town:05315000");
    if (!koeln) throw new Error("no Köln in the test data");
    const renamed = { ...koeln, names: { ...koeln.names, pl: "Kolonia" } };
    const service = new SearchService({
      timetable: { load: async () => timetable, sources: async () => DATA },
      places: async () => [renamed],
      now: () => SEARCH_NOW_MS,
      logger: silent,
    });
    await service.ready();
    const app = createApp({ search: service, logger: silent, now: () => SEARCH_NOW_MS });
    const body = SearchResponse.parse(
      await (await app.request("/api/v1/search?q=kolonia&lang=pl&kinds=place")).json(),
    );
    expect(body.results[0]).toMatchObject({ name: "Kolonia" });
    expect(rolesOf(body)).toEqual([
      ["timetable", "delfi-gtfs"],
      ["places", "bkg-vg250"],
      ["places", "natural-earth-admin-1"],
      ["places", "natural-earth-populated-places"],
    ]);
  });

  it("names Wikidata for a result found through an alias, and not for one found by its own name", async () => {
    const { places, ...timetable } = testData();
    const service = new SearchService({
      timetable: {
        load: async () => timetable,
        sources: async () => DATA,
        aliases: async () => ({
          aliases: [{ name: "Kolonia", language: "pl", placeId: "town:05315000" }],
          stationPlaces: [{ stationId: KOELN_HBF, placeIds: ["town:05315000"], tier: 1 }],
        }),
      },
      places: async () => places,
      now: () => SEARCH_NOW_MS,
      logger: silent,
    });
    await service.ready();
    const app = createApp({ search: service, logger: silent, now: () => SEARCH_NOW_MS });
    const alias = SearchResponse.parse(
      await (await app.request("/api/v1/search?q=kolonia&lang=pl")).json(),
    );
    expect(
      alias.results.some((result) => "foundAs" in result && result.foundAs === "Kolonia"),
    ).toBe(true);
    expect(alias.sources?.find((source) => source.role === "aliases")).toMatchObject({
      id: "wikidata",
      name: "Wikidata",
      licence: { id: "CC0-1.0" },
      version: "2026-11-13",
    });
    const own = SearchResponse.parse(
      await (await app.request("/api/v1/search?q=koeln&lang=pl")).json(),
    );
    expect(own.results.some((result) => "foundAs" in result && result.foundAs !== undefined)).toBe(
      false,
    );
    expect(own.sources?.some((source) => source.role === "aliases")).toBe(false);
  });

  it("puts the block on the station answer", async () => {
    const app = await appWith(DATA);
    const body = StationAnswer.parse(
      await (await app.request(`/api/v1/stations/${KOELN_HBF}`)).json(),
    );
    expect(rolesOf(body)).toEqual([
      ["timetable", "delfi-gtfs"],
      ["names", "db-stada-stations"],
    ]);
  });

  it("names gtfs.de's long-distance timetable beside DELFI for a line chip whose product it named", async () => {
    const rows = new Map([...DATA.rows, [GTFSDE_FV.id, GTFSDE_FV]]);
    const app = await appWith({ ...DATA, rows }, withProductChips);
    const text = await (await app.request(`/api/v1/stations/${MUENCHEN_HBF}`)).text();
    const station = StationAnswer.parse(JSON.parse(text));
    expect(station.lines).toEqual(["ICE 41", "RE1"]);
    expect(station.linesOmitted).toBe(7);
    expect(text).not.toContain("lineSources");
    expect(rolesOf(station)).toEqual([
      ["timetable", "delfi-gtfs"],
      ["timetable", "gtfsde-static-fv"],
    ]);
    expect(station.sources?.[1]).toMatchObject({
      attribution: "DELFI e.V. and GTFS.de",
      licence: { id: "CC-BY-4.0" },
      version: null,
      from: "2026-11-07",
      to: "2026-11-07",
    });
    const search = await (
      await app.request("/api/v1/search?q=muenchen%20hbf&kinds=station")
    ).text();
    expect(search).not.toContain("lineSources");
    const answer = SearchResponse.parse(JSON.parse(search));
    expect(rolesOf(answer)).toEqual([
      ["timetable", "delfi-gtfs"],
      ["timetable", "gtfsde-static-fv"],
    ]);
    expect(answer.results.find((result) => result.kind === "station")).toMatchObject({
      id: MUENCHEN_HBF,
      linesOmitted: 7,
    });
  });

  it("names no product source for stations whose chips name none", async () => {
    const app = await appWith(DATA, withProductChips);
    const koeln = StationAnswer.parse(
      await (await app.request(`/api/v1/stations/${KOELN_HBF}`)).json(),
    );
    expect(rolesOf(koeln)).toEqual([
      ["timetable", "delfi-gtfs"],
      ["names", "db-stada-stations"],
    ]);
  });

  it("answers without the block while the sources could not be read with the index", async () => {
    for (const app of [await appWith(null), await appWith("failing")]) {
      const body = (await (await app.request("/api/v1/search?q=koeln")).json()) as object;
      expect(body).not.toHaveProperty("sources");
      expect(SearchResponse.parse(body).results.length).toBeGreaterThan(0);
    }
  });

  it("leaves the block out, never a source without its licence, when a row is missing", async () => {
    const app = await appWith({ ...DATA, rows: new Map() });
    const body = (await (await app.request("/api/v1/search?q=koeln%20hbf")).json()) as object;
    expect(body).not.toHaveProperty("sources");
  });
});

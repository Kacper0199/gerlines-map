import type { JourneysResponse } from "@gerlines/schema/journeys";
import { describe, expect, it } from "vitest";
import { TEST_SOURCE_ROWS } from "../stats/test-data.ts";
import { journeySources, legServiceDay } from "./sources.ts";

const INDEX = {
  data: {
    rows: TEST_SOURCE_ROWS,
    timetable: { sourceId: "delfi-gtfs", version: "2026-10-17T14:46:34" },
    nameSources: new Map<string, string>(),
    aliasSources: [],
  },
  serviceDate: "2026-10-25",
};

function leg(tripId: string | null, run: boolean, departure = "2026-10-27T07:00:00+01:00") {
  return {
    kind: "transit" as const,
    tripId,
    scheduledDeparture: departure,
    run: run
      ? {
          tripInstanceId: "01234567-89ab-4def-8123-456789abcdef",
          departure,
          arrival: departure,
        }
      : null,
  };
}

function answer(...legs: ReturnType<typeof leg>[]): Pick<JourneysResponse, "journeys"> {
  return { journeys: [{ legs }] } as unknown as Pick<JourneysResponse, "journeys">;
}

const roles = (block: ReturnType<typeof journeySources>) =>
  block?.map((source) => [source.role, source.version, source.from, source.to]);

const NONE = { any: false, stopPlaceIds: new Set<string>() };
const STADA = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const VG250 = "5eda9b92-2ddf-5610-b59b-ed665a8b2610";
const OWN = "6eda9b92-2ddf-5610-b59b-ed665a8b2610";

describe("journeySources", () => {
  it("dates the router's dataset by the service days of the legs, not by the search index's day", () => {
    const block = journeySources(
      "de-DELFI",
      INDEX,
      answer(leg("20261027_07:00_de-DELFI_1", false), leg("20261028_00:10_de-DELFI_2", false)),
      NONE,
    );
    expect(roles(block)).toEqual([["router", "de-DELFI", "2026-10-27", "2026-10-28"]]);
  });

  it("names the index's timetable when a leg's run came from it, over the days of those runs", () => {
    const block = journeySources(
      "de-DELFI",
      INDEX,
      answer(leg("20261025_16:00_de-DELFI_1", true), leg("20261027_07:00_de-DELFI_2", false)),
      NONE,
    );
    expect(roles(block)).toEqual([
      ["timetable", "2026-10-17T14:46:34", "2026-10-25", "2026-10-25"],
      ["router", "de-DELFI", "2026-10-25", "2026-10-27"],
    ]);
  });

  it("names the index's timetable without days when only station names came from it", () => {
    const block = journeySources(
      "de-DELFI",
      INDEX,
      answer(leg("20261027_07:00_de-DELFI_1", false)),
      { any: true, stopPlaceIds: new Set() },
    );
    expect(roles(block)).toEqual([
      ["timetable", "2026-10-17T14:46:34", null, null],
      ["router", "de-DELFI", "2026-10-27", "2026-10-27"],
    ]);
  });

  it("names the index's timetable, and gtfs.de's beside it, when a leg's product came from them", () => {
    const rows = new Map([
      ...INDEX.data.rows,
      [
        "gtfsde-static-fv",
        {
          id: "gtfsde-static-fv",
          name: "gtfs.de static GTFS, long distance rail",
          homepage: "https://gtfs.de/",
          licence: "CC-BY-4.0",
          licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
          attribution: "DELFI e.V. and GTFS.de",
        },
      ],
    ]);
    const block = journeySources(
      "de-DELFI",
      { ...INDEX, data: { ...INDEX.data, rows } },
      answer(leg("20261027_07:00_de-DELFI_1", false)),
      { ...NONE, productSources: new Set(["gtfsde-static-fv", "delfi-gtfs"]) },
    );
    expect(block?.map((source) => [source.role, source.id, source.version])).toEqual([
      ["timetable", "delfi-gtfs", "2026-10-17T14:46:34"],
      ["timetable", "gtfsde-static-fv", null],
      ["router", "delfi-gtfs", "de-DELFI"],
    ]);
    const own = journeySources("de-DELFI", INDEX, answer(leg("20261027_07:00_de-DELFI_1", false)), {
      ...NONE,
      productSources: new Set(["delfi-gtfs"]),
    });
    expect(own?.map((source) => [source.role, source.id])).toEqual([
      ["timetable", "delfi-gtfs"],
      ["router", "delfi-gtfs"],
    ]);
  });

  it("names the router's dataset alone without a search index", () => {
    expect(
      journeySources("de-DELFI", null, answer(leg(null, false)), NONE)?.map((s) => s.role),
    ).toEqual(["router"]);
  });

  it("names the display name source of each station named from the index, unless the timetable's own", () => {
    const rows = new Map(TEST_SOURCE_ROWS);
    rows.set("db-stada-stations", {
      id: "db-stada-stations",
      name: "DB Station&Service station data",
      homepage: null,
      licence: "CC-BY-4.0",
      licenceUrl: null,
      attribution: "DB Station&Service AG",
    });
    const index = {
      ...INDEX,
      data: {
        ...INDEX.data,
        rows,
        nameSources: new Map([
          [STADA, "db-stada-stations"],
          [VG250, "bkg-vg250"],
          [OWN, "delfi-gtfs"],
        ]),
      },
    };
    const block = journeySources(
      "de-DELFI",
      index,
      answer(leg("20261027_07:00_de-DELFI_1", false)),
      {
        any: true,
        stopPlaceIds: new Set([STADA, VG250, OWN]),
      },
    );
    expect(block?.map((source) => [source.role, source.id])).toEqual([
      ["timetable", "delfi-gtfs"],
      ["router", "delfi-gtfs"],
      ["names", "bkg-vg250"],
      ["names", "db-stada-stations"],
    ]);
  });

  it("takes a leg's day from its trip id, else from the Berlin day of its planned departure", () => {
    expect(
      legServiceDay({
        tripId: "20261026_23:50_de-DELFI_9",
        scheduledDeparture: "2026-10-26T22:50:00Z",
      }),
    ).toBe("2026-10-26");
    expect(legServiceDay({ tripId: null, scheduledDeparture: "2026-10-26T23:30:00Z" })).toBe(
      "2026-10-27",
    );
  });
});

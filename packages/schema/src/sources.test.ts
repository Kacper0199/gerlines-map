import { describe, expect, it } from "vitest";
import { JourneyReliabilityResponse } from "./journeys.ts";
import { SearchResponse, StationAnswer } from "./search.ts";
import { AnswerSource, AnswerSources } from "./sources.ts";
import { StatsLand } from "./stats.ts";
import { DataSourceStatus } from "./status.ts";

const DELFI = {
  id: "delfi-gtfs",
  role: "timetable",
  name: "DELFI GTFS",
  attribution: "DELFI e.V.",
  licence: { id: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
  link: "https://www.opendata-oepnv.de/ht/de/organisation/delfi/startseite",
  version: "2026-10-17T14:46:34",
  from: "2026-10-25",
  to: "2026-10-25",
} as const;

describe("the sources block", () => {
  it("takes a source with its licence, link, version and days", () => {
    expect(AnswerSource.parse(DELFI)).toEqual(DELFI);
  });

  it.each([
    ["an unknown role", { ...DELFI, role: "guess" }],
    [
      "a licence link over http",
      { ...DELFI, licence: { id: "CC-BY-SA", url: "http://dcat-ap.de/x" } },
    ],
    ["a blank attribution", { ...DELFI, attribution: " " }],
    ["a source id with capitals", { ...DELFI, id: "DELFI" }],
    ["a day that is no day", { ...DELFI, from: "2026-13-01" }],
  ])("refuses %s", (_name, value) => {
    expect(AnswerSource.safeParse(value).success).toBe(false);
  });

  it("keeps every answer of before the block valid: the block is optional", () => {
    const search = { query: "Köln", serviceDate: "2026-10-25", timetableVersion: "1", results: [] };
    expect(SearchResponse.parse(search)).toEqual(search);
    expect(SearchResponse.parse({ ...search, sources: [DELFI] }).sources).toEqual([DELFI]);
    const reliability = {
      period: { from: "2026-09-26", to: "2026-10-25", days: 30 },
      refreshedAt: null,
      trains: [],
    };
    expect(JourneyReliabilityResponse.parse(reliability)).toEqual(reliability);
    const status = {
      id: "delfi-gtfs-rt",
      name: "DELFI GTFS-RT",
      kind: "realtime",
      country: "DE",
      recordedAt: null,
      dataTime: null,
      staleAfterSeconds: 300,
      state: "down",
    } as const;
    expect(DataSourceStatus.parse(status)).toEqual(status);
    expect(DataSourceStatus.parse({ ...status, licence: null, attribution: null }).licence).toBe(
      null,
    );
  });

  it("puts the block on the station answer and on every statistic", () => {
    expect(StationAnswer.shape.sources).toBeDefined();
    expect(StatsLand.shape.sources).toBeDefined();
  });

  it("holds at most 40 sources", () => {
    expect(AnswerSources.safeParse(Array(41).fill(DELFI)).success).toBe(false);
    expect(AnswerSources.safeParse(Array(40).fill(DELFI)).success).toBe(true);
  });
});

import { AnswerSources } from "@gerlines/schema/sources";
import { describe, expect, it } from "vitest";
import {
  FILE_SOURCES,
  httpsLink,
  mergeSources,
  SOURCE_CATALOG_TTL_MS,
  SourceCatalog,
  type SourceRow,
  sourcesBlock,
  UnknownSourceError,
} from "./source-catalog.ts";
import { TEST_SOURCE_ROWS } from "./test-data.ts";

describe("sourcesBlock", () => {
  it("names each source once per role and version, from its first to its last day", () => {
    const block = sourcesBlock(
      [
        { id: "delfi-gtfs-rt", role: "observations", from: "2026-10-25", to: "2026-10-25" },
        { id: "delfi-gtfs-rt", role: "observations", from: "2026-10-24", to: "2026-10-24" },
        { id: "delfi-gtfs", role: "timetable", version: "2026-10-17T14:46:34", from: "2026-10-25" },
      ],
      TEST_SOURCE_ROWS,
    );
    expect(AnswerSources.parse(block)).toEqual(block);
    expect(block.map((source) => [source.role, source.id, source.from, source.to])).toEqual([
      ["timetable", "delfi-gtfs", "2026-10-25", null],
      ["observations", "delfi-gtfs-rt", "2026-10-24", "2026-10-25"],
    ]);
  });

  it("lists each version a statistic read, with its own days, up to four", () => {
    const block = sourcesBlock(
      [
        {
          id: "delfi-gtfs",
          role: "timetable",
          version: "v1",
          from: "2026-10-01",
          to: "2026-10-03",
        },
        {
          id: "delfi-gtfs",
          role: "timetable",
          version: "v2",
          from: "2026-10-04",
          to: "2026-10-05",
        },
        {
          id: "delfi-gtfs",
          role: "timetable",
          version: "v1",
          from: "2026-09-30",
          to: "2026-10-01",
        },
      ],
      TEST_SOURCE_ROWS,
    );
    expect(
      block.map((source) => [source.version, source.from, source.to, source.versions]),
    ).toEqual([
      ["v1", "2026-09-30", "2026-10-03", undefined],
      ["v2", "2026-10-04", "2026-10-05", undefined],
    ]);
  });

  it("gives a source read in more than four versions one entry naming how many and the first and last", () => {
    const weekly = Array.from({ length: 52 }, (_, week) => {
      const day = new Date(Date.UTC(2025, 0, 1 + week * 7)).toISOString().slice(0, 10);
      const end = new Date(Date.UTC(2025, 0, 7 + week * 7)).toISOString().slice(0, 10);
      return {
        id: "delfi-gtfs",
        role: "timetable" as const,
        version: `week ${String(week + 1).padStart(2, "0")}`,
        from: day,
        to: end,
      };
    });
    const block = sourcesBlock(weekly, TEST_SOURCE_ROWS);
    expect(block).toHaveLength(1);
    expect(block[0]).toMatchObject({
      version: null,
      from: "2025-01-01",
      to: "2025-12-30",
      versions: { count: 52, first: "week 01", last: "week 52" },
    });
    expect(
      sourcesBlock(weekly.slice(0, 4), TEST_SOURCE_ROWS).map((source) => source.version),
    ).toEqual(["week 01", "week 02", "week 03", "week 04"]);
    expect(sourcesBlock(weekly.slice(0, 5), TEST_SOURCE_ROWS)).toMatchObject([
      { version: null, versions: { count: 5, first: "week 01", last: "week 05" } },
    ]);
  });

  it("names a two-month statistic of every recorded feed and both archives in 13 entries, a month in 16", () => {
    const feeds = [
      "be-sncb-gtfs-rt",
      "ch-otd-gtfs-rt",
      "cz-czptt-gtfs-rt",
      "delfi-gtfs-rt",
      "delfi-gtfs-rt-deincr",
      "fr-sncf-gtfs-rt",
      "gtfsde-rt",
      "pl-pkpic-gtfs-rt",
      "vbb-gtfs-rt",
      "vbn-gtfs-rt",
      "piebro-deutsche-bahn-data",
      "bahn-vorhersage",
    ];
    const rows = new Map<string, SourceRow>(
      feeds.map((id) => [
        id,
        { id, name: id, homepage: null, licence: "CC-BY-4.0", licenceUrl: null, attribution: id },
      ]),
    );
    for (const [id, row] of TEST_SOURCE_ROWS) rows.set(id, row);
    const weeks = (count: number) =>
      Array.from({ length: count }, (_, week) => ({
        id: "delfi-gtfs",
        role: "timetable" as const,
        version: `week ${week + 1}`,
        from: new Date(Date.UTC(2026, 8, 1 + week * 7)).toISOString().slice(0, 10),
        to: new Date(Date.UTC(2026, 8, 7 + week * 7)).toISOString().slice(0, 10),
      }));
    const observed = feeds.map((id) => ({
      id,
      role: "observations" as const,
      from: "2026-09-01",
      to: "2026-10-31",
    }));
    const twoMonths = sourcesBlock([...weeks(9), ...observed], rows);
    expect(twoMonths).toHaveLength(13);
    expect(twoMonths.filter((source) => source.role === "timetable")).toMatchObject([
      { versions: { count: 9 } },
    ]);
    expect(sourcesBlock([...weeks(4), ...observed], rows)).toHaveLength(16);
  });

  it("keeps the source row's wording and links only pages served over https", () => {
    const [rt] = sourcesBlock(
      [{ id: "delfi-gtfs-rt", role: "observations", from: "2026-10-25", to: "2026-10-25" }],
      TEST_SOURCE_ROWS,
    );
    expect(rt).toEqual({
      id: "delfi-gtfs-rt",
      role: "observations",
      name: "DELFI GTFS-RT (Prognosedaten) via the traines.eu community mirror",
      attribution: "DELFI e.V., mirrored by traines.eu",
      licence: { id: "LicenseRef-dcat-ap-de-cc-by-sa", url: null },
      link: "https://mobilithek.info/offers/858688352316981248",
      version: null,
      from: "2026-10-25",
      to: "2026-10-25",
    });
  });

  it("names a file of the API's own by docs/data-sources.md when no row holds it", () => {
    const [places] = sourcesBlock([{ id: "bkg-vg250", role: "places" }], new Map());
    expect(places?.attribution).toBe(FILE_SOURCES["bkg-vg250"]?.attribution);
    expect(places?.licence.id).toBe("DL-DE-BY-2.0");
  });

  it("refuses the block when a source can be named with neither a row nor a file entry", () => {
    expect(() => sourcesBlock([{ id: "no-such-feed", role: "observations" }], new Map())).toThrow(
      UnknownSourceError,
    );
  });
});

describe("mergeSources", () => {
  const train = (from: string, to: string) =>
    sourcesBlock([{ id: "delfi-gtfs-rt", role: "observations", from, to }], TEST_SOURCE_ROWS);

  it("joins the blocks of several answers", () => {
    const merged = mergeSources([
      train("2026-10-01", "2026-10-10"),
      train("2026-09-26", "2026-10-03"),
    ]);
    expect(merged?.map((source) => [source.from, source.to])).toEqual([
      ["2026-09-26", "2026-10-10"],
    ]);
  });

  it("knows no sources when one answer came without a block", () => {
    expect(mergeSources([train("2026-10-01", "2026-10-10"), undefined])).toBeUndefined();
    expect(mergeSources([])).toEqual([]);
  });
});

describe("httpsLink", () => {
  it.each([
    [
      "https://creativecommons.org/licenses/by/4.0/",
      "https://creativecommons.org/licenses/by/4.0/",
    ],
    ["http://dcat-ap.de/def/licenses/cc-by-sa", null],
    ["javascript:alert(1)", null],
    [null, null],
  ])("%s gives %s", (url, expected) => {
    expect(httpsLink(url)).toBe(expected);
  });
});

describe("SourceCatalog", () => {
  it("reads the table once per ten minutes and again after a failed read", async () => {
    let now = 0;
    let reads = 0;
    let fail = true;
    const catalog = new SourceCatalog(
      async () => {
        reads += 1;
        if (fail) throw new Error("database away");
        return [...TEST_SOURCE_ROWS.values()];
      },
      () => now,
    );
    await expect(catalog.rows()).rejects.toThrow("database away");
    fail = false;
    expect((await catalog.rows()).size).toBe(2);
    await catalog.rows();
    expect(reads).toBe(2);
    now = SOURCE_CATALOG_TTL_MS;
    await catalog.rows();
    expect(reads).toBe(3);
  });
});

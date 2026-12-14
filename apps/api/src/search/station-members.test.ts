import { describe, expect, it } from "vitest";
import { SearchIndex } from "./search-index.ts";
import { foldStationMembers } from "./station-members.ts";
import { type StationRow, stationRecordsOf } from "./timetable-source.ts";

const row = (id: string, name: string, trains: number, line: string): StationRow => ({
  stop_place_id: id,
  name,
  other_names: null,
  eva: null,
  dhid: null,
  stop_id: `stop-${id}`,
  lon: 13.4,
  lat: 52.5,
  trains,
  lines: [{ line, product: null, source: null, category: "sbahn" }],
  in_newest_feed: true,
  stop_id_seen_ms: null,
  stop_id_is_row: true,
  stop_id_synthesised: false,
});

const ROWS = [
  row("hbf", "Berlin Hbf", 21, "S5"),
  row("hbf-2", "Berlin Hbf", 1682, "S3"),
  row("ffm", "Frankfurt (Main) Hbf", 1162, "RB10"),
  row("ffm-deep", "Frankfurt (Main) Hbf tief", 816, "S1"),
];

describe("foldStationMembers", () => {
  const folded = foldStationMembers(ROWS, [
    { stationId: "hbf", memberIds: ["hbf", "hbf-2"] },
    { stationId: "ffm", memberIds: ["ffm", "ffm-deep"] },
    { stationId: "gone", memberIds: ["gone", "ffm"] },
  ]);

  it("counts the trains and lines of every stop place of the station", () => {
    expect(stationRecordsOf(folded.rows).map((r) => [r.name, r.trainsToday, r.lines])).toEqual([
      ["Berlin Hbf", 1703, ["S3", "S5"]],
      ["Frankfurt (Main) Hbf", 1978, ["RB10", "S1"]],
      ["Frankfurt (Main) Hbf tief", 816, ["S1"]],
    ]);
  });

  it("answers a link to a left out stop place with its station", () => {
    const index = SearchIndex.of({
      serviceDate: "2026-11-13",
      timetableVersion: "53",
      stations: stationRecordsOf(folded.rows),
      sameStations: folded.sameAs,
      stopIds: [{ stopId: "de:1:2", stationId: "hbf-2" }],
      trains: [],
      lines: [],
      places: [],
    });
    expect(index.station("hbf-2")?.id).toBe("hbf");
    expect(index.stationNameOfStop("de:1:2")).toBe("Berlin Hbf");
    expect(index.stationIdOfStop("de:1:2")).toBe("hbf");
    const found = index.search("Berlin Hbf", { locale: "en", limit: 10 });
    expect(found.filter(({ kind }) => kind === "station")).toHaveLength(1);
  });

  it("leaves a database without stations of several stop places as it is but for one name at one place", () => {
    const apart = ROWS.map((row, index) => ({ ...row, lat: row.lat + index * 0.01 }));
    expect(foldStationMembers(apart, [])).toEqual({
      rows: apart,
      sameAs: new Map(),
      stopIdRows: apart,
    });
    const folded = foldStationMembers(ROWS, []);
    expect(folded.rows.map((r) => [r.stop_place_id, r.trains])).toEqual([
      ["hbf-2", 1703],
      ["ffm", 1162],
      ["ffm-deep", 816],
    ]);
    expect(folded.sameAs).toEqual(new Map([["hbf", "hbf-2"]]));
  });
});

import type { SearchLine, SearchResult } from "@gerlines/schema/search";
import { describe, expect, it } from "vitest";
import {
  chipSummaryOf,
  flatOrder,
  groupResults,
  lineTitleOf,
  stationChipsOf,
} from "./result-view.ts";

const LINE: SearchLine = {
  kind: "line",
  id: "db-fernverkehr-ag:11",
  line: "11",
  productName: "ICE",
  category: "hsr",
  operator: "DB Fernverkehr AG",
  trainsToday: 22,
  bbox: [7.1, 47.9, 13.4, 52.6],
};

const word = (line: string) => `Line ${line}`;

describe("lineTitleOf", () => {
  it("shows the product before a line named by a bare number, ICE 11", () => {
    expect(lineTitleOf(LINE, word)).toBe("ICE 11");
  });

  it("keeps a named line, and a bare number without a product, as they are", () => {
    expect(lineTitleOf({ ...LINE, line: "RE1", productName: "RE" }, word)).toBe("RE1");
    expect(lineTitleOf({ ...LINE, line: "3", productName: null }, word)).toBe("Line 3");
  });
});

describe("the line chips of a station", () => {
  const station = { lines: ["ICE 1", "ICE 11", "IC 55", "RE2", "RE3", "RE4", "RB10"] };

  it("adds the lines the API left out to those the list cuts", () => {
    expect(stationChipsOf({ ...station, linesOmitted: 26 }, 5)).toEqual({
      shown: ["ICE 1", "ICE 11", "IC 55", "RE2", "RE3"],
      more: 28,
    });
    expect(stationChipsOf({ ...station, linesOmitted: 26 })).toMatchObject({ more: 26 });
    expect(stationChipsOf(station)).toMatchObject({ more: 0 });
  });

  it("writes the rest as +N after the chips a list shows, and nothing when there is no rest", () => {
    const andMore = (lines: string, more: number) => `${lines} and ${more} more`;
    expect(chipSummaryOf({ ...station, linesOmitted: 26 }, 5, andMore)).toBe(
      "ICE 1, ICE 11, IC 55, RE2, RE3 and 28 more",
    );
    expect(chipSummaryOf({ lines: ["RE1", "S1"], linesOmitted: 0 }, 5, andMore)).toBe("RE1, S1");
  });
});

describe("groupResults", () => {
  const place = { kind: "place", id: "place:hanover" } as SearchResult;
  const station = { kind: "station", id: "hannover-hbf" } as SearchResult;
  const line = { kind: "line", id: "s1" } as SearchResult;

  it("orders the groups by their best result", () => {
    expect(groupResults([place, station, line]).map((group) => group.kind)).toEqual([
      "place",
      "station",
      "line",
    ]);
  });

  it("puts the group an errand asks for first, so Enter takes its best result", () => {
    const groups = groupResults([place, line, station], "station");
    expect(groups.map((group) => group.kind)).toEqual(["station", "place", "line"]);
    expect(flatOrder(groups)[0]).toBe(station);
    expect(groups[0]?.results[0]?.index).toBe(0);
  });
});

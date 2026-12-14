import { describe, expect, it } from "vitest";
import {
  SearchStation,
  STATION_LINE_CHIPS,
  STATION_LONG_DISTANCE_CHIPS,
  searchLocaleFor,
} from "./search.ts";

const station = {
  kind: "station",
  id: "30a23232-6791-5f12-b051-9eeb831b14e8",
  name: "Beispielstadt Hbf",
  lon: 8.6,
  lat: 50.1,
  eva: 1234567,
  dhid: "de:06412:10",
  lines: ["ICE 1", "RE2"],
  trainsToday: 12,
};

describe("the station of a search answer", () => {
  it("caps the chips at 24, of them at most 16 long-distance lines", () => {
    expect([STATION_LINE_CHIPS, STATION_LONG_DISTANCE_CHIPS]).toEqual([24, 16]);
    const lines = Array.from({ length: STATION_LINE_CHIPS + 1 }, (_, n) => `RB${n + 1}`);
    expect(SearchStation.safeParse({ ...station, lines }).success).toBe(false);
  });

  it("takes the number of lines left out as an additive field, absent in older answers", () => {
    expect(SearchStation.parse({ ...station, linesOmitted: 26 }).linesOmitted).toBe(26);
    expect(SearchStation.parse(station).linesOmitted).toBeUndefined();
    for (const linesOmitted of [-1, 1.5, "3"]) {
      expect(
        SearchStation.safeParse({ ...station, linesOmitted }).success,
        String(linesOmitted),
      ).toBe(false);
    }
  });
});

describe("the language of a search", () => {
  it("keeps English, German and Polish, which have place names", () => {
    expect(["en", "de", "pl"].map(searchLocaleFor)).toEqual(["en", "de", "pl"]);
  });

  it("searches in English for an interface language without place names", () => {
    expect(["cs", "da", "es", "fr", "it", "nl", "xx"].map(searchLocaleFor)).toEqual(
      Array(7).fill("en"),
    );
  });
});

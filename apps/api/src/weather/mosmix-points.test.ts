import { describe, expect, it } from "vitest";
import {
  degreesOf,
  forecastPoint,
  MOSMIX_POINTS,
  type MosmixPoint,
  parseCatalogue,
  parseListing,
  withinBounds,
} from "./mosmix-points.ts";

const CATALOGUE = [
  "ID    ICAO NAME                 LAT    LON     ELEV",
  "----- ---- -------------------- -----  ------- -----",
  "10513 EDDK KOELN/BONN            50.52    7.10    91",
  " K2221 ---- KOELN (BOTAN.GART.)   50.58    6.58    45".slice(1),
  "37531 ---- GORI                  41.60   44.07   588",
  "01001 ENJA JAN MAYEN             70.56   -8.40    10",
  "ID    ICAO NAME                 LAT    LON     ELEV",
].join("\n");

describe("the MOSMIX catalogue", () => {
  it("reads DD.MM as degrees and minutes and refuses minutes past 59", () => {
    expect(degreesOf("50.52")).toBe(50.8667);
    expect(degreesOf("-8.40")).toBe(-8.6667);
    expect(degreesOf("41.60")).toBeNull();
    expect(degreesOf("50.5")).toBeNull();
  });

  it("parses the rows, skips a row whose angles are not DD.MM and repeats of the header", () => {
    const { points, skipped } = parseCatalogue(CATALOGUE);
    expect(points).toEqual([
      ["10513", "KOELN/BONN", 50.8667, 7.1667, 91],
      ["K2221", "KOELN (BOTAN.GART.)", 50.9667, 6.9667, 45],
      ["01001", "JAN MAYEN", 70.9333, -8.6667, 10],
    ]);
    expect(skipped).toEqual(["37531"]);
    expect(() => parseCatalogue("10513 EDDK KOELN/BONN            50.52    7.10")).toThrow(
      /unknown form/,
    );
  });

  it("reads the point folders of the listing", () => {
    const html = '<a href="../">../</a>\n<a href="01001/">01001/</a>\n<a href="K2221/">K2221/</a>';
    expect([...parseListing(html)]).toEqual(["01001", "K2221"]);
  });

  it("holds the points around Germany of the pinned catalogue, each in the bounds and once", () => {
    expect(MOSMIX_POINTS.length).toBe(2872);
    expect(MOSMIX_POINTS.every(withinBounds)).toBe(true);
    expect(new Set(MOSMIX_POINTS.map(([id]) => id)).size).toBe(MOSMIX_POINTS.length);
    expect(MOSMIX_POINTS.find(([id]) => id === "K2221")).toEqual([
      "K2221",
      "KOELN (BOTAN.GART.)",
      50.9667,
      6.9667,
      45,
    ]);
  });
});

describe("forecastPoint", () => {
  const points: MosmixPoint[] = [
    ["AAAA", "HIGH NEAR", 50.0, 10.0, 900],
    ["BBBB", "LOW FAR", 50.1, 10.0, 250],
    ["CCCC", "FAR AWAY", 51.0, 10.0, 200],
  ];

  it("takes the nearest point within the height band first", () => {
    expect(forecastPoint(50.0, 10.0, 200, points)).toMatchObject({
      id: "BBBB",
      role: "band",
      distanceM: 11_120,
      heightDifferenceM: 50,
    });
  });

  it("takes the nearest point when none is in the band, or when the station has no height", () => {
    expect(forecastPoint(50.0, 10.0, 2_000, points)).toMatchObject({
      id: "AAAA",
      role: "nearest_out_of_band",
      heightDifferenceM: -1_100,
    });
    expect(forecastPoint(50.0, 10.0, null, points)).toMatchObject({
      id: "AAAA",
      role: "nearest",
      heightDifferenceM: null,
    });
  });

  it("breaks a tie in distance by the smaller id", () => {
    const tied: MosmixPoint[] = [
      ["ZZZZ", "EAST", 50.0, 10.1, 200],
      ["YYYY", "WEST", 50.0, 9.9, 200],
    ];
    expect(forecastPoint(50.0, 10.0, 200, tied)?.id).toBe("YYYY");
    expect(forecastPoint(50.0, 10.0, null, tied)?.id).toBe("YYYY");
  });

  it("names no point beyond 30 km", () => {
    expect(forecastPoint(48.0, 10.0, 200, points)).toBeNull();
  });

  it("gives Köln Hbf the botanical garden and Bayerisch Eisenstein Zwiesel rather than the Arber", () => {
    expect(forecastPoint(50.943, 6.9589, 53)).toMatchObject({ id: "K2221", role: "band" });
    expect(forecastPoint(49.1222, 13.2017, 724)).toMatchObject({
      id: "10796",
      role: "band",
      heightDifferenceM: -112,
    });
  });
});

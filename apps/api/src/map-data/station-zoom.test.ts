import { describe, expect, it } from "vitest";
import { NATIONAL_MAX, NATIONAL_ZOOM, stationZooms, TIER_ZOOM } from "./station-zoom.ts";

describe("stationZooms", () => {
  it("shows the busier of two close main stations from afar and the other closer in", () => {
    expect(
      stationZooms(1, [
        { lon: 13.369, lat: 52.525, german: true },
        { lon: 13.365, lat: 52.475, german: true },
        { lon: 9.993, lat: 53.553, german: true },
      ]),
    ).toEqual([NATIONAL_ZOOM, TIER_ZOOM[1], NATIONAL_ZOOM]);
  });

  it("never shows more than the national limit", () => {
    const grid = Array.from({ length: 400 }, (_, i) => ({
      lon: 6 + (i % 20),
      lat: 47 + Math.floor(i / 20),
      german: true,
    }));
    const national = stationZooms(1, grid).filter((zoom) => zoom === NATIONAL_ZOOM);
    expect(national).toHaveLength(NATIONAL_MAX);
  });

  it("leaves stations abroad to the closer view", () => {
    expect(stationZooms(1, [{ lon: 16.37, lat: 48.18, german: false }])).toEqual([TIER_ZOOM[1]]);
  });

  it("keeps the other tiers out of the national view", () => {
    expect(stationZooms(2, [{ lon: 9, lat: 50, german: true }])).toEqual([TIER_ZOOM[2]]);
    expect(stationZooms(4, [{ lon: 9, lat: 50, german: true }])).toEqual([TIER_ZOOM[4]]);
  });
});

import type { ReachStation } from "@gerlines/schema/reach";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import { composeOverlay } from "../layers/compose-overlay.ts";
import { DEFAULT_LAYERS } from "../layers/layer-state.ts";
import { REACH_MARK_LAYER, reachFeatures } from "../map/stations/reach-layer.ts";
import { STATION_MARK_LAYERS, stationCollection } from "../map/stations/station-layers.ts";
import { buildStyle } from "../map/style/build-style.ts";
import { MAP_STYLES } from "../map/style/map-styles.ts";
import { farthest, hourOf, kmBetween, perHour, reachBox, within } from "./reach-model.ts";

const station = (
  name: string,
  lon: number,
  lat: number,
  minutes: number,
  changes = 0,
): ReachStation => [`00000000-0000-4000-8000-${name}`, name, lon, lat, minutes, changes];
const FRANKFURT = { lon: 8.6627, lat: 50.1068 };
const MANNHEIM = station("000000000001", 8.469, 49.4796, 57, 1);
const KOELN = station("000000000002", 6.9589, 50.9432, 75);
const BERLIN = station("000000000003", 13.3691, 52.5256, 289);
const ALL = [MANNHEIM, KOELN, BERLIN];

describe("the reach in the browser", () => {
  it("puts a full hour into the hour it ends", () => {
    expect([1, 60, 61, 120, 301, 360].map(hourOf)).toEqual([0, 0, 1, 1, 5, 5]);
    expect(perHour(ALL)).toEqual([1, 1, 0, 0, 1, 0]);
  });

  it("cuts the stations at the edge, the edge included", () => {
    expect(within(ALL, 75)).toEqual([MANNHEIM, KOELN]);
    expect(within(ALL, 74)).toEqual([MANNHEIM]);
  });

  it("names the farthest station by distance, not by time", () => {
    expect(farthest(FRANKFURT, ALL, 2).map(({ station }) => station)).toEqual([BERLIN, KOELN]);
    expect(kmBetween(FRANKFURT, { lon: 13.3691, lat: 52.5256 })).toBeCloseTo(422, -1);
  });

  it("frames the origin with the stations", () => {
    expect(reachBox(FRANKFURT, [KOELN])).toEqual([6.9589, 50.1068, 8.6627, 50.9432]);
  });

  it.each(MAP_STYLES)("draws dots in place of the station marks, valid on %s", (style) => {
    const features = reachFeatures({
      from: { stopId: "de:06412:10", id: null },
      departAt: "2026-11-13T15:30:00.000Z",
      maxMinutes: 360,
      stations: ALL,
    });
    const spec = buildStyle({
      style,
      assetBaseUrl: "https://gerlines.test",
      labelLanguage: "en",
      overlay: composeOverlay({
        origin: "https://gerlines.test",
        on: { ...DEFAULT_LAYERS, stations: true },
        stations: { 1: stationCollection([]) },
        reach: { features, minutes: 180 },
      })({ style }),
    });
    const ids = spec.layers.map(({ id }) => id);
    expect(validateStyleMin(spec)).toEqual([]);
    expect(ids).toContain(REACH_MARK_LAYER);
    expect(ids.filter((id) => STATION_MARK_LAYERS.includes(id))).toEqual([]);
  });
});

import type { MapStation, MapWarnings } from "@gerlines/schema/map-data";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import { RAIL_NETWORK_LAYER } from "../map/signals/rail-network-layer.ts";
import { warningFeatures } from "../map/signals/warning-layers.ts";
import { WORKS_MARK_LAYERS } from "../map/signals/works-layers.ts";
import { STATION_MARK_LAYERS, stationCollection } from "../map/stations/station-layers.ts";
import { buildStyle, TRAIN_ANCHOR_LAYER_ID } from "../map/style/build-style.ts";
import { MAP_STYLES } from "../map/style/map-styles.ts";
import { composeOverlay } from "./compose-overlay.ts";
import { DEFAULT_LAYERS, type LayerSwitches } from "./layer-state.ts";

const ORIGIN = "https://gerlines.test";

function styleWith(on: LayerSwitches, style: (typeof MAP_STYLES)[number] = "dark") {
  return buildStyle({
    style,
    assetBaseUrl: ORIGIN,
    labelLanguage: "en",
    overlay: composeOverlay({ origin: ORIGIN, on })({ style }),
  });
}

const ids = (on: LayerSwitches) => styleWith(on).layers.map((layer) => layer.id);

const WARNED: MapWarnings = {
  at: "2026-11-13T12:00:00.000Z",
  warnings: [],
  levels: [{ level: 2, area: { type: "MultiPolygon", coordinates: [] } }],
  cellsNotDrawn: 0,
  geometryCredit: "BKG",
  sources: [],
  recordedAt: null,
  covered: true,
  reason: null,
};

describe("composeOverlay", () => {
  it("is valid with every layer on and keeps all marks under the trains", () => {
    const all = { rail: true, stations: true, warnings: true, weather: true, works: true };
    const station: MapStation = ["4eda9b92-2ddf-5610-b59b-ed665a8b2610", "Köln Hbf", 7, 51, 4, 9];
    for (const style of MAP_STYLES) {
      const spec = buildStyle({
        style,
        assetBaseUrl: ORIGIN,
        labelLanguage: "en",
        overlay: composeOverlay({
          origin: ORIGIN,
          on: all,
          stations: {
            1: stationCollection([station]),
            2: stationCollection([]),
            3: stationCollection([]),
            4: stationCollection([]),
          },
          selectedStation: station[0],
          warnings: warningFeatures(WARNED, "en"),
          weather: { type: "FeatureCollection", features: [] },
          weatherValue: "gust",
          works: { type: "FeatureCollection", features: [] },
        })({ style }),
      });
      expect(validateStyleMin(spec)).toEqual([]);
      const order = spec.layers.map((layer) => layer.id);
      const anchor = order.indexOf(TRAIN_ANCHOR_LAYER_ID);
      for (const id of [
        ...STATION_MARK_LAYERS,
        "warning-fill",
        "weather-dry",
        ...WORKS_MARK_LAYERS,
      ]) {
        expect(order.indexOf(id), id).toBeGreaterThan(-1);
        expect(order.indexOf(id), id).toBeLessThan(anchor);
      }
      expect(order.indexOf("warning-fill")).toBeLessThan(order.indexOf("railway"));
      expect(order.indexOf("stations-2-name")).toBeLessThan(order.indexOf("place_town"));
    }
  });

  it("gives a valid style in every map style", () => {
    for (const style of MAP_STYLES) {
      expect(validateStyleMin(styleWith(DEFAULT_LAYERS, style))).toEqual([]);
    }
  });

  it("draws the rail network under the trains and leaves the exact rails for close in", () => {
    const layers = styleWith(DEFAULT_LAYERS).layers;
    const order = layers.map((layer) => layer.id);
    expect(order.indexOf(RAIL_NETWORK_LAYER)).toBeGreaterThan(order.indexOf("railway"));
    expect(order.indexOf(RAIL_NETWORK_LAYER)).toBeLessThan(order.indexOf(TRAIN_ANCHOR_LAYER_ID));
    const zoomOf = (id: string) => layers.find((layer) => layer.id === id)?.minzoom;
    expect(zoomOf("railway")).toBe(10.5);
    expect(zoomOf("highway_motorway_inner")).toBe(8.5);
  });

  it("draws no rail at all with the rail lines off, and the motorways as before", () => {
    const off = { ...DEFAULT_LAYERS, rail: false };
    expect(ids(off).filter((id) => /rail/.test(id) && !id.startsWith("landuse"))).toEqual([]);
    expect(
      styleWith(off).layers.find((layer) => layer.id === "highway_motorway_inner")?.minzoom,
    ).toBe(5);
  });
});

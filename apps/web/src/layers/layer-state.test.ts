import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYERS,
  formatLayers,
  LAYERS_KEY,
  parseLayers,
  startLayers,
  storeLayers,
  writeLayersParam,
} from "./layer-state.ts";
import { createLayerStore } from "./store.ts";

function memory(held: Record<string, string> = {}) {
  return {
    held,
    getItem: (key: string) => held[key] ?? null,
    setItem: (key: string, value: string) => {
      held[key] = value;
    },
  };
}

describe("layer switches", () => {
  it("reads a list of layers, none, and refuses what names no layer", () => {
    expect(parseLayers("stations.warnings")).toEqual({
      ...DEFAULT_LAYERS,
      rail: false,
      warnings: true,
    });
    expect(Object.values(parseLayers("none") ?? {})).toEqual([false, false, false, false, false]);
    expect(parseLayers("works")?.works).toBe(true);
    expect(parseLayers("trains,x")).toBeNull();
    expect(parseLayers("")).toBeNull();
  });

  it("starts from the link, then the stored choice, then the defaults", () => {
    const storage = memory({ [LAYERS_KEY]: "weather" });
    expect(startLayers("?layers=rail", storage)).toEqual(parseLayers("rail"));
    expect(startLayers("?layers=", storage)).toEqual(parseLayers("weather"));
    expect(startLayers("", memory())).toEqual(DEFAULT_LAYERS);
  });

  it("writes the address only when the layers differ from the defaults", () => {
    const weather = { ...DEFAULT_LAYERS, weather: true };
    expect(writeLayersParam("?lang=pl&map=9.50,50.9,6.9", weather)).toBe(
      "?lang=pl&map=9.50,50.9,6.9&layers=rail.stations.weather",
    );
    expect(writeLayersParam("?layers=none", DEFAULT_LAYERS)).toBe("");
  });

  it("stores what it formats", () => {
    const storage = memory();
    storeLayers({ ...DEFAULT_LAYERS, rail: false, stations: false }, storage);
    expect(storage.held[LAYERS_KEY]).toBe("none");
    expect(formatLayers(startLayers("", storage))).toBe("none");
  });
});

describe("layer store", () => {
  it("switches one layer, remembers it and tells the address", () => {
    const storage = memory();
    const written: string[] = [];
    const store = createLayerStore({
      search: () => "?lang=de",
      writeSearch: (search) => written.push(search),
      storage,
    });
    store.getState().setLayer("warnings", true);
    expect(store.getState().on.warnings).toBe(true);
    expect(store.getState().on.rail).toBe(true);
    expect(storage.held[LAYERS_KEY]).toBe("rail.stations.warnings");
    expect(written).toEqual(["?lang=de&layers=rail.stations.warnings"]);
    store.getState().setLayer("warnings", true);
    expect(written).toHaveLength(1);
  });

  it("leaves the works off until somebody switches them on", () => {
    const store = createLayerStore({ search: () => "", writeSearch: () => undefined });
    expect(store.getState().on.works).toBe(false);
    store.getState().setLayer("works", true);
    expect(store.getState().on.works).toBe(true);
  });
});

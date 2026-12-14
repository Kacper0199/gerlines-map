import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { StyleSpecification } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { GeoFiles } from "./geo-base.ts";
import {
  keepLoadedSources,
  type LookMap,
  type LookState,
  lookStyle,
  MapLook,
  RELIEF_FALLBACK_MS,
} from "./map-look.ts";
import { nameText } from "./style/layer-kit.ts";

const ORIGIN = "http://host";
const STATE: LookState = {
  style: "dark",
  labelLanguage: "en",
  focus: null,
  terrain3d: false,
  buildings: false,
  quietPlaces: [],
};
const laender = JSON.parse(
  readFileSync(join(process.cwd(), "public/geo/laender.geojson"), "utf8"),
) as unknown;

function servedFiles() {
  const fetchJson = vi.fn(async (url: string) =>
    url.endsWith("/laender.geojson")
      ? laender
      : { type: "FeatureCollection", features: [], name: url.split("/geo/")[1] },
  );
  return { files: new GeoFiles(ORIGIN, fetchJson), fetchJson };
}

function fakeMap(failing: readonly string[] = []) {
  const handlers = new Map<string, Array<() => void>>();
  const map = {
    on: vi.fn((type: string, handler: () => void) => {
      handlers.set(type, [...(handlers.get(type) ?? []), handler]);
    }),
    once: vi.fn((type: string, handler: () => void) => {
      handlers.set(type, [...(handlers.get(type) ?? []), handler]);
    }),
    setStyle: vi.fn(),
    getLayer: vi.fn(() => ({})),
    setLayoutProperty: vi.fn((id: string) => {
      if (failing.includes(id)) {
        throw new Error(`cannot relabel ${id}`);
      }
    }),
  };
  const fire = (type: string) => {
    const list = handlers.get(type) ?? [];
    handlers.set(type, []);
    for (const handler of list) {
      handler();
    }
  };
  return { map, fire, asLookMap: map as unknown as LookMap };
}

function sourceData(spec: StyleSpecification, id: string): unknown {
  return (spec.sources[id] as { data?: unknown }).data;
}

describe("MapLook", () => {
  it("leaves the faint relief out until the map has loaded and the first tracks are in, in either order", () => {
    const { files } = servedFiles();
    const fake = fakeMap();
    const first = lookStyle(STATE, ORIGIN);
    const look = new MapLook(fake.asLookMap, STATE, ORIGIN, files, first);

    expect(first.sources.hillshade).toBeUndefined();
    expect(first.layers.some((entry) => entry.type === "hillshade")).toBe(false);
    expect(fake.map.setStyle).not.toHaveBeenCalled();

    fake.fire("load");
    expect(fake.map.setStyle).not.toHaveBeenCalled();
    expect(look.reliefSettled).toBe(false);
    look.tracksArrived();
    look.tracksArrived();
    expect(look.reliefSettled).toBe(true);
    expect(fake.map.setStyle).toHaveBeenCalledTimes(1);

    const early = fakeMap();
    new MapLook(early.asLookMap, STATE, ORIGIN, files, first).tracksArrived();
    expect(early.map.setStyle).not.toHaveBeenCalled();
    early.fire("load");
    expect(shades(lastStyle(early))).toBe(true);

    const next = fake.map.setStyle.mock.calls.at(-1)?.[0] as unknown as StyleSpecification;
    expect(next.sources.hillshade).toBeDefined();
    expect(next.layers.some((entry) => entry.type === "hillshade")).toBe(true);
  });

  const lastStyle = (fake: ReturnType<typeof fakeMap>) =>
    fake.map.setStyle.mock.calls.at(-1)?.[0] as unknown as StyleSpecification;
  const shades = (spec: StyleSpecification) =>
    spec.sources.hillshade !== undefined && spec.layers.some((entry) => entry.type === "hillshade");

  it("adds the faint relief anyway a while after the base map first stood still, when the tracks never come", () => {
    vi.useFakeTimers();
    try {
      const { files } = servedFiles();
      const fake = fakeMap();
      const look = new MapLook(fake.asLookMap, STATE, ORIGIN, files, lookStyle(STATE, ORIGIN));
      fake.fire("load");
      vi.advanceTimersByTime(RELIEF_FALLBACK_MS * 2);
      expect(fake.map.setStyle).not.toHaveBeenCalled();
      fake.fire("idle");
      vi.advanceTimersByTime(RELIEF_FALLBACK_MS - 1);
      expect(look.reliefSettled).toBe(false);
      vi.advanceTimersByTime(1);
      expect(look.reliefSettled).toBe(true);
      expect(shades(lastStyle(fake))).toBe(true);

      const gone = fakeMap();
      const disposed = new MapLook(gone.asLookMap, STATE, ORIGIN, files, lookStyle(STATE, ORIGIN));
      gone.fire("load");
      gone.fire("idle");
      disposed.dispose();
      vi.advanceTimersByTime(RELIEF_FALLBACK_MS);
      expect(gone.map.setStyle).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds Terrain's hillshade back to the load too, but keeps its 3D elevation source from the start", () => {
    const { files } = servedFiles();
    const fake = fakeMap();
    const state = { ...STATE, style: "terrain" as const, terrain3d: true };
    const first = lookStyle(state, ORIGIN);
    new MapLook(fake.asLookMap, state, ORIGIN, files, first, () => false);

    expect(shades(first)).toBe(false);
    expect(first.sources["terrain-dem"]).toBeDefined();
    fake.fire("load");
    expect(shades(lastStyle(fake))).toBe(true);
  });

  it("leaves the faint relief out on a low GPU tier, and draws Terrain's", () => {
    const { files } = servedFiles();
    const fake = fakeMap();
    const look = new MapLook(
      fake.asLookMap,
      STATE,
      ORIGIN,
      files,
      lookStyle(STATE, ORIGIN),
      () => false,
    );

    fake.fire("load");
    expect(fake.map.setStyle).not.toHaveBeenCalled();
    expect(look.reliefSettled).toBe(true);
    look.update({ style: "terrain" });
    expect(shades(lastStyle(fake))).toBe(true);
    look.update({ style: "light" });
    expect(shades(lastStyle(fake))).toBe(false);
  });

  it("switches styles before the load without the relief and with it after", () => {
    const { files } = servedFiles();
    const fake = fakeMap();
    const look = new MapLook(
      fake.asLookMap,
      STATE,
      ORIGIN,
      files,
      lookStyle(STATE, ORIGIN),
      () => true,
    );

    look.update({ style: "light" });
    expect(shades(lastStyle(fake))).toBe(false);
    fake.fire("load");
    look.tracksArrived();
    expect(shades(lastStyle(fake))).toBe(true);
    look.update({ style: "satellite" });
    expect(shades(lastStyle(fake))).toBe(false);
    look.update({ style: "dark" });
    expect(shades(lastStyle(fake))).toBe(true);
    look.update({ style: "terrain" });
    expect(shades(lastStyle(fake))).toBe(true);
    expect(fake.map.setStyle).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ diff: true }),
    );
  });

  it("changes the label language without reloading the style", () => {
    const { files } = servedFiles();
    const fake = fakeMap();
    const look = new MapLook(fake.asLookMap, STATE, ORIGIN, files, lookStyle(STATE, ORIGIN));

    look.update({ labelLanguage: "pl" });

    expect(fake.map.setStyle).not.toHaveBeenCalled();
    expect(fake.map.setLayoutProperty).toHaveBeenCalledWith(
      "place_city",
      "text-field",
      nameText("pl"),
    );
  });

  it("keeps relabelling after a layer fails and retries once the map is idle", () => {
    const { files } = servedFiles();
    const fake = fakeMap(["water_name"]);
    const look = new MapLook(fake.asLookMap, STATE, ORIGIN, files, lookStyle(STATE, ORIGIN));

    look.update({ labelLanguage: "de" });

    const relabelled = fake.map.setLayoutProperty.mock.calls.map(([id]) => id);
    expect(relabelled.indexOf("water_name")).toBeLessThan(relabelled.indexOf("place_city"));
    expect(fake.map.once).toHaveBeenCalledWith("idle", expect.any(Function));
    fake.map.setLayoutProperty.mockClear();
    fake.fire("idle");
    expect(fake.map.setLayoutProperty).toHaveBeenCalledWith(
      "place_city",
      "text-field",
      nameText("de"),
    );
  });

  it("passes the geo files as data once they are loaded, and fetches them only once", async () => {
    const { files, fetchJson } = servedFiles();
    const fake = fakeMap();
    const look = new MapLook(fake.asLookMap, STATE, ORIGIN, files, lookStyle(STATE, ORIGIN));

    const facts = await look.laender();
    look.update({ style: "light" });
    look.update({ style: "satellite" });

    expect(facts).toHaveLength(16);
    const last = fake.map.setStyle.mock.calls.at(-1)?.[0] as StyleSpecification;
    expect(sourceData(last, "mask")).toBe(files.data.mask);
    expect(sourceData(last, "outline")).toBe(files.data.outline);
    expect(sourceData(last, "neighbours")).toBe(files.data.neighbours);
    expect(fetchJson).toHaveBeenCalledTimes(4);
  });

  it("applies a Land focus only once its mask is held, so no unmasked frame shows", async () => {
    const { files } = servedFiles();
    const fake = fakeMap();
    const look = new MapLook(fake.asLookMap, STATE, ORIGIN, files, lookStyle(STATE, ORIGIN));
    await look.laender();
    fake.map.setStyle.mockClear();

    look.update({ focus: "DE-BY" });
    expect(fake.map.setStyle).not.toHaveBeenCalled();
    await files.landMask("DE-BY");
    await Promise.resolve();

    const spec = fake.map.setStyle.mock.calls.at(-1)?.[0] as StyleSpecification;
    expect(sourceData(spec, "mask")).toBe(files.data.landMasks?.["DE-BY"]);
  });

  it("touches the map no more once disposed", async () => {
    const { files } = servedFiles();
    const fake = fakeMap();
    const look = new MapLook(fake.asLookMap, STATE, ORIGIN, files, lookStyle(STATE, ORIGIN));
    const loading = look.laender();
    look.dispose();
    await loading;

    expect(fake.map.setStyle).not.toHaveBeenCalled();
  });
});

describe("keepLoadedSources", () => {
  const RAIL = {
    type: "geojson",
    data: "http://host/rail/rail-network.geojson",
    maxzoom: 11,
  } as const;
  const loaded = {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    maxzoom: 11,
  };
  const style = (sources: Record<string, unknown>) =>
    ({ version: 8, sources, layers: [] }) as unknown as StyleSpecification;

  it("keeps a source loaded from an address the next style names unchanged, so it is not fetched again", () => {
    const next = keepLoadedSources(
      style({ rail: loaded, other: { type: "geojson", data: "http://host/b.geojson" } }),
      style({ rail: { ...RAIL }, other: { type: "geojson", data: "http://host/c.geojson" } }),
      style({ rail: RAIL, other: { type: "geojson", data: "http://host/b.geojson" } }),
    );
    expect(next.sources.rail).toBe(loaded);
    expect(next.sources.other).toEqual({ type: "geojson", data: "http://host/c.geojson" });
  });

  it("takes the next source when its options changed or the map does not hold it", () => {
    const changed = { ...RAIL, maxzoom: 12 };
    expect(
      keepLoadedSources(style({ rail: loaded }), style({ rail: changed }), style({ rail: RAIL }))
        .sources.rail,
    ).toBe(changed);
    expect(
      keepLoadedSources(style({}), style({ rail: RAIL }), style({ rail: RAIL })).sources.rail,
    ).toBe(RAIL);
  });

  it("is what the map look applies with, so the map diffs against what it holds", () => {
    const { files } = servedFiles();
    const fake = fakeMap();
    const look = new MapLook(fake.asLookMap, STATE, ORIGIN, files, lookStyle(STATE, ORIGIN));
    fake.fire("load");
    look.tracksArrived();
    const options = fake.map.setStyle.mock.calls.at(-1)?.[1] as unknown as {
      diff: boolean;
      transformStyle: unknown;
    };
    expect(options.diff).toBe(true);
    expect(typeof options.transformStyle).toBe("function");
  });
});

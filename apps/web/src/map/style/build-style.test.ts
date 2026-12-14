import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import { colorValue, hexToRgb } from "../../theme/tokens.ts";
import { hardBounds } from "../soft-bounds.ts";
import { DECK_MIN_ZOOM } from "../terrain/deck-windows.ts";
import {
  BUILDING_EXTRUSION_LAYER_ID,
  BUILDING_EXTRUSION_ZOOM,
  BUILDING_LIGHT_INTENSITY,
  buildStyle,
  FAINT_RELIEF_LAYER_ID,
  RELIEF_FADED_ZOOM,
  RELIEF_LAYER_ID,
  type StyleOptions,
  TERRAIN_SOURCE_ID,
  TRAIN_ANCHOR_LAYER_ID,
} from "./build-style.ts";
import { LABEL_KIND, nameText } from "./layer-kit.ts";
import { GREEN_FROM_ZOOM, GREEN_FULL_ZOOM } from "./layers-vector.ts";
import { MAP_STYLES, type MapStyleKind } from "./map-styles.ts";
import { BASEMAP, mapPalette } from "./palette.ts";

function luminanceOf(hex: string): number {
  const linear = hexToRgb(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return (
    0.2126 * (linear[0] as number) + 0.7152 * (linear[1] as number) + 0.0722 * (linear[2] as number)
  );
}

function contrastOf(a: string, b: string): number {
  const [high, low] = [luminanceOf(a), luminanceOf(b)].sort((x, y) => y - x);
  return ((high as number) + 0.05) / ((low as number) + 0.05);
}

const BASE = { assetBaseUrl: "http://127.0.0.1:5173/", labelLanguage: "en" } as const;

function build(style: MapStyleKind, extra: Partial<StyleOptions> = {}): StyleSpecification {
  return buildStyle({ ...BASE, style, ...extra });
}

function ids(style: StyleSpecification): string[] {
  return style.layers.map((entry) => entry.id);
}

function byId(style: StyleSpecification, id: string): LayerSpecification | undefined {
  return style.layers.find((entry) => entry.id === id);
}

function textField(entry: LayerSpecification | undefined): string {
  return JSON.stringify(
    (entry as { layout?: Record<string, unknown> } | undefined)?.layout?.["text-field"],
  );
}

function source(style: StyleSpecification, id: string): Record<string, unknown> {
  return style.sources[id] as unknown as Record<string, unknown>;
}

describe("buildStyle", () => {
  it.each(MAP_STYLES)("produces a valid MapLibre style for %s", (style) => {
    expect(validateStyleMin(build(style))).toEqual([]);
    expect(validateStyleMin(build(style, { focus: "DE-BY", terrain3d: true }))).toEqual([]);
  });

  it.each(MAP_STYLES)("names both zoom bounds of every layer in %s", (style) => {
    for (const extra of [
      {},
      { relief: true, terrain3d: true, buildings: true, focus: "DE-BY" },
    ] as const) {
      for (const entry of build(style, extra).layers) {
        expect(typeof entry.minzoom, entry.id).toBe("number");
        expect(typeof entry.maxzoom, entry.id).toBe("number");
      }
    }
  });

  it.each(MAP_STYLES)("has unique layer ids in %s", (style) => {
    const list = ids(build(style, { focus: "DE-HB" }));

    expect(new Set(list).size).toBe(list.length);
  });

  it("paints Light with L1 Fresh and Dark with D1 on the lifted land", () => {
    expect(BASEMAP.light).toMatchObject({ land: "#F4F4F1", water: "#9DD3EA" });
    expect(BASEMAP.light.ground.wood).toBe("#B6E0C2");
    expect(BASEMAP.dark).toMatchObject({ land: "#23252A", water: "#172131" });
    for (const theme of ["dark", "light"] as const) {
      const style = build(theme);
      const base = BASEMAP[theme];

      expect(byId(style, "background")?.paint).toMatchObject({ "background-color": base.land });
      expect(byId(style, "water")?.paint).toMatchObject({
        "fill-color": ["match", ["get", "class"], "ocean", base.seaGround, base.water],
      });
      expect(byId(style, "railway")?.paint).toMatchObject({ "line-color": base.rail });
      expect(byId(style, "landcover_wood")?.paint).toMatchObject({
        "fill-color": base.ground.wood,
      });
    }
    expect(byId(build("terrain"), "background")?.paint).toMatchObject({
      "background-color": BASEMAP.light.land,
    });
  });

  describe("the ground of Light, Dark and Terrain", () => {
    const GREENS = [
      "landcover_farmland",
      "landcover_grass",
      "landcover_park",
      "landcover_scrub",
      "landcover_wetland",
      "landcover_sand",
      "landcover_rock",
      "landcover_wood",
    ];

    it.each(["light", "dark", "terrain"] as const)(
      "shows no green while large parts of Germany are in view, and fades greens in from zoom 9 to 10 in %s",
      (name) => {
        const style = build(name);
        const drawn = GREENS.filter((id) => byId(style, id));

        expect(drawn.length).toBeGreaterThanOrEqual(name === "dark" ? 7 : 8);
        for (const id of drawn) {
          const entry = byId(style, id) as LayerSpecification & {
            minzoom?: number;
            paint: Record<string, unknown>;
          };
          expect(entry.minzoom, id).toBe(GREEN_FROM_ZOOM);
          expect(entry.paint["fill-opacity"], id).toEqual([
            "interpolate",
            ["linear"],
            ["zoom"],
            GREEN_FROM_ZOOM,
            0,
            GREEN_FULL_ZOOM,
            1,
          ]);
        }
        expect([GREEN_FROM_ZOOM, GREEN_FULL_ZOOM]).toEqual([9, 10]);
      },
    );

    it("draws farmland as land in Dark, so the dark map stays calm", () => {
      expect(byId(build("dark"), "landcover_farmland")).toBeUndefined();
      expect(byId(build("light"), "landcover_farmland")).toBeDefined();
    });

    it("fills parks by their land cover subclass, never the protected areas of the park layer", () => {
      const style = build("light");
      const park = byId(style, "landcover_park") as { "source-layer"?: string; filter?: unknown };

      expect(park["source-layer"]).toBe("landcover");
      expect(JSON.stringify(park.filter)).toContain("recreation_ground");
      expect(
        style.layers.some(
          (entry) => (entry as { "source-layer"?: string })["source-layer"] === "park",
        ),
      ).toBe(false);
    });

    it("draws water over the land cover, so lakes stay whole", () => {
      const list = ids(build("light"));

      for (const id of [...GREENS, "landuse_residential", "landuse_industrial"]) {
        expect(list.indexOf(id), id).toBeLessThan(list.indexOf("water"));
      }
    });

    it.each(["light", "dark"] as const)(
      "draws buildings from zoom 13, set off from the land, with an edge stronger than the fill in %s",
      (name) => {
        const entry = byId(build(name), "building") as LayerSpecification & {
          minzoom?: number;
          paint: Record<string, unknown>;
        };
        const fill = entry.paint["fill-color"] as string;
        const outline = entry.paint["fill-outline-color"] as string;
        const land = BASEMAP[name].land;

        expect(entry.minzoom).toBe(13);
        expect(contrastOf(fill, land)).toBeGreaterThan(1.05);
        expect(contrastOf(outline, land)).toBeGreaterThan(contrastOf(fill, land) + 0.15);
        if (name === "light") {
          expect(luminanceOf(outline)).toBeLessThan(luminanceOf(fill));
        }
      },
    );

    it("keeps the light water clearly blue and the dark water bluer than the land", () => {
      const [r, g, b] = hexToRgb(BASEMAP.light.water);
      expect(b).toBeGreaterThan(r + 60);
      expect(g).toBeGreaterThan(r + 40);
      const [dr, , db] = hexToRgb(BASEMAP.dark.water);
      const [lr, , lb] = hexToRgb(BASEMAP.dark.land);
      expect(db - dr).toBeGreaterThan(lb - lr + 15);
    });
  });

  it.each(MAP_STYLES)("draws no hillshade unless the caller opts in, in %s", (name) => {
    const style = build(name);

    expect(style.sources.hillshade).toBeUndefined();
    expect(style.layers.filter((entry) => entry.type === "hillshade")).toEqual([]);
  });

  it.each(["light", "dark", "terrain"] as const)(
    "draws nothing in a green fill before zoom 9 and every green at full strength from 10 in %s",
    (name) => {
      const ground = BASEMAP[name === "dark" ? "dark" : "light"].ground;
      const greens = new Set([
        ground.grass,
        ground.park,
        ground.scrub,
        ground.wetland,
        ground.wood,
      ]);
      const greenLayers = build(name).layers.filter(
        (entry) =>
          entry.type === "fill" &&
          greens.has((entry.paint as Record<string, unknown>)["fill-color"] as string),
      ) as (LayerSpecification & { minzoom?: number; paint: Record<string, unknown> })[];

      expect(greenLayers.length).toBeGreaterThanOrEqual(6);
      for (const entry of greenLayers) {
        expect(entry.minzoom ?? 0, entry.id).toBeGreaterThanOrEqual(GREEN_FROM_ZOOM);
        const ramp = entry.paint["fill-opacity"] as unknown[];
        const stops = ramp.slice(3) as number[];
        expect(stops[0], entry.id).toBeGreaterThanOrEqual(GREEN_FROM_ZOOM);
        expect(stops[1], entry.id).toBe(0);
        expect(stops.at(-1), entry.id).toBe(1);
        expect(stops.at(-2), entry.id).toBeGreaterThanOrEqual(GREEN_FULL_ZOOM);
      }
    },
  );

  describe("the faint relief of Light and Dark", () => {
    it.each(["light", "dark"] as const)(
      "shades %s from the Mapterhorn tiles above the water and below the roads",
      (name) => {
        const style = build(name, { relief: true });
        const list = ids(style);

        expect(source(style, "hillshade")).toMatchObject({
          type: "raster-dem",
          encoding: "terrarium",
          maxzoom: 12,
        });
        expect(style.sources[TERRAIN_SOURCE_ID]).toBeUndefined();
        expect(list.indexOf(FAINT_RELIEF_LAYER_ID)).toBeGreaterThan(list.indexOf("water"));
        expect(list.indexOf(FAINT_RELIEF_LAYER_ID)).toBeLessThan(
          list.indexOf("highway_motorway_casing"),
        );
      },
    );

    it.each(["light", "dark"] as const)(
      "keeps the relief faint in %s and fades it out by zoom 12, where the layer ends",
      (name) => {
        const entry = byId(
          build(name, { relief: true }),
          FAINT_RELIEF_LAYER_ID,
        ) as LayerSpecification & {
          maxzoom?: number;
          paint: Record<string, unknown>;
        };
        const ramp = entry.paint["hillshade-exaggeration"] as unknown[];
        const values = ramp.slice(3).filter((_, at) => at % 2 === 1) as number[];

        expect(entry.maxzoom).toBe(RELIEF_FADED_ZOOM);
        expect(RELIEF_FADED_ZOOM).toBe(12);
        expect(Math.max(...values)).toBeLessThanOrEqual(0.3);
        expect(ramp.at(-2)).toBe(RELIEF_FADED_ZOOM);
        expect(ramp.at(-1)).toBe(0);
      },
    );
  });

  it("shows railways from zoom 8 in every style", () => {
    for (const style of MAP_STYLES) {
      expect(byId(build(style), "railway")?.minzoom).toBe(8);
    }
  });

  it("keeps the national mask colours and opacities of the design", () => {
    expect(byId(build("dark"), "germany-mask")?.paint).toMatchObject({
      "fill-color": "#0C0C0D",
      "fill-opacity": 0.55,
    });
    expect(byId(build("light"), "germany-mask")?.paint).toMatchObject({
      "fill-color": "#6E6C66",
      "fill-opacity": 0.34,
    });
  });

  it("reads the national mask at the default tolerance and each Land mask without simplification", () => {
    const national = build("dark");
    const focused = build("dark", { focus: "DE-BE" });

    expect(source(national, "mask")).toMatchObject({
      data: "http://127.0.0.1:5173/geo/germany-mask.geojson",
    });
    expect(source(national, "mask")).not.toHaveProperty("tolerance");
    expect(source(focused, "mask")).toMatchObject({
      data: "http://127.0.0.1:5173/geo/laender-masks/DE-BE.geojson",
      tolerance: 0,
    });
    expect(source(focused, "laender")).toMatchObject({ tolerance: 0 });
  });

  it("draws the mask without the fill outline pass only below zoom 11, where the national outline and the multisampled canvas cover its edge", () => {
    for (const style of ["dark", "light", "satellite"] as const) {
      expect(byId(build(style), "germany-mask")?.paint).toMatchObject({
        "fill-antialias": ["step", ["zoom"], false, 11, true],
      });
    }
  });

  it("keeps the fill outline pass on the relief, which draws fills into targets without multisampling", () => {
    const relief = buildStyle({ ...BASE, style: "terrain", terrain3d: true });
    expect(byId(relief, "germany-mask")?.paint).toMatchObject({ "fill-antialias": true });
    const flatTerrain = buildStyle({ ...BASE, style: "terrain", terrain3d: false });
    expect(byId(flatTerrain, "germany-mask")?.paint).toMatchObject({
      "fill-antialias": ["step", ["zoom"], false, 11, true],
    });
  });

  it.each(MAP_STYLES)(
    "puts the mask above the ground and below rails, trains, borders and labels in %s",
    (name) => {
      const style = build(name);
      const list = ids(style);
      const mask = list.indexOf("germany-mask");
      const anchor = list.indexOf(TRAIN_ANCHOR_LAYER_ID);
      for (const below of [
        "landuse_residential",
        "building",
        "highway_motorway_inner",
        "satellite",
      ]) {
        if (list.includes(below)) {
          expect(list.indexOf(below)).toBeLessThan(mask);
        }
      }
      expect(mask).toBeLessThan(list.indexOf("railway"));
      expect(list.indexOf("railway")).toBeLessThan(anchor);
      expect(anchor).toBeLessThan(list.indexOf("boundary_state"));
      expect(anchor).toBeLessThan(list.indexOf("boundary_country_z5-"));
      style.layers.forEach((entry, index) => {
        if (entry.type === "symbol") {
          expect(index).toBeGreaterThan(anchor);
        }
      });
    },
  );

  it("passes geo files it already holds as data, so a style switch fetches nothing", () => {
    const collection = (name: string) => ({
      type: "FeatureCollection" as const,
      features: [],
      name,
    });
    const geo = {
      mask: collection("mask"),
      outline: collection("outline"),
      neighbours: collection("neighbours"),
      laender: collection("laender"),
      landMasks: { "DE-BY": collection("by") },
    };
    const national = build("dark", { geo });
    const focused = build("light", { focus: "DE-BY", geo });

    expect(source(national, "mask").data).toBe(geo.mask);
    expect(source(national, "outline").data).toBe(geo.outline);
    expect(source(national, "neighbours").data).toBe(geo.neighbours);
    expect(source(focused, "mask").data).toBe(geo.landMasks["DE-BY"]);
    expect(source(focused, "laender").data).toBe(geo.laender);
  });

  it("builds no geo URL from a focus value that is not a Land code", () => {
    const style = build("dark", { focus: "../../x" as never });

    expect(JSON.stringify(style.sources)).not.toContain("../../x");
    expect(style.sources.laender).toBeUndefined();
    expect(byId(style, "land-focus-outline")).toBeUndefined();
  });

  it.each(MAP_STYLES)(
    "draws the focus outline above the national outline and the tile country borders in %s",
    (name) => {
      const list = ids(build(name, { focus: "DE-SL" }));
      const focus = list.indexOf("land-focus-outline");

      for (const below of ["germany-outline", "boundary_country_z0-4", "boundary_country_z5-"]) {
        expect(list.indexOf(below)).toBeLessThan(focus);
      }
      expect(focus).toBeLessThan(list.indexOf("place_city"));
    },
  );

  it("draws a Land focus with the focus outline in ink and the other Länder in the outline colour", () => {
    const style = build("light", { focus: "DE-BY" });

    expect(byId(style, "land-focus-outline")).toMatchObject({
      filter: ["==", ["get", "code"], "DE-BY"],
      paint: { "line-color": colorValue("ink", "light"), "line-width": 1.6 },
    });
    expect(byId(style, "laender-borders")).toMatchObject({
      filter: ["!=", ["get", "code"], "DE-BY"],
      paint: { "line-color": colorValue("map-outline", "light"), "line-width": 0.8 },
    });
    expect(byId(style, "boundary_state")).toBeUndefined();
    expect(byId(build("light"), "boundary_state")).toBeDefined();
    expect(byId(build("light"), "land-focus-outline")).toBeUndefined();
    expect(build("light").sources.laender).toBeUndefined();
  });

  describe("satellite", () => {
    it("reads VersaTiles imagery as 512 pixel tiles up to zoom 17 and darkens it", () => {
      const style = build("satellite");

      expect(source(style, "satellite")).toMatchObject({
        type: "raster",
        tiles: ["https://tiles.versatiles.org/tiles/satellite/{z}/{x}/{y}"],
        tileSize: 512,
        minzoom: 13,
        maxzoom: 17,
      });
      for (const id of ["satellite-base", "satellite"]) {
        const raster = byId(style, id)?.paint as Record<string, number>;
        expect(raster["raster-brightness-max"]).toBeLessThan(1);
        expect(raster["raster-saturation"]).toBeLessThan(0);
      }
    });

    it("keeps the zoom 12 imagery under the detail, so places without detail tiles show no holes", () => {
      const style = build("satellite");
      const list = ids(style);

      expect(source(style, "satellite-base")).toMatchObject({
        type: "raster",
        tiles: ["https://tiles.versatiles.org/tiles/satellite/{z}/{x}/{y}"],
        tileSize: 512,
        maxzoom: 12,
      });
      expect(source(style, "satellite-base").bounds).toBeUndefined();
      expect(list.indexOf("satellite-base")).toBeLessThan(list.indexOf("satellite"));
      const [west, , east] = source(style, "satellite").bounds as number[];
      expect(east).toBeLessThan(15.2);
      expect(west).toBeLessThan(0);
    });

    it("paints rails and country borders with the satellite map tokens", () => {
      const style = build("satellite");

      expect(byId(style, "railway")?.paint).toMatchObject({ "line-color": "#A7A39B" });
      expect(byId(style, "boundary_country_z5-")?.paint).toMatchObject({
        "line-color": "#8D8A84",
      });
    });

    it("draws no vector ground, water or roads over the imagery", () => {
      const list = ids(build("satellite"));

      for (const absent of [
        "water",
        "landcover_wood",
        "building",
        "highway_minor",
        "railway_dashline",
      ]) {
        expect(list).not.toContain(absent);
      }
    });

    it("uses the dark theme for labels and the mask", () => {
      const style = build("satellite");

      expect(byId(style, "germany-mask")?.paint).toMatchObject({ "fill-color": "#0C0C0D" });
      expect(byId(style, "place_city")?.paint).toMatchObject({
        "text-halo-color": colorValue("map-land", "dark"),
      });
    });
  });

  describe("terrain", () => {
    const terrainShade = () =>
      (byId(build("terrain", { relief: true }), RELIEF_LAYER_ID)?.paint ?? {}) as Record<
        string,
        unknown
      >;

    it("asks for elevation tiles over the whole area the camera may reach, so the relief never ends in view", () => {
      const style = build("terrain", { relief: true, terrain3d: true });
      const [[west, south], [east, north]] = hardBounds();
      for (const id of ["hillshade", TERRAIN_SOURCE_ID]) {
        expect(source(style, id).bounds).toEqual([west, south, east, north]);
        for (const [place, lon, lat] of [
          ["Ardennes", 5.5, 50.2],
          ["French Jura", 6.0, 46.6],
          ["Tatras", 20.0, 49.2],
          ["Western Alps", 6.9, 44.4],
          ["Sylt", 8.3, 54.9],
        ] as const) {
          expect(lon > west && lon < east && lat > south && lat < north, place).toBe(true);
        }
      }
      expect(south).toBeLessThan(44);
    });

    it("shades the relief from the Mapterhorn terrarium tiles up to zoom 12", () => {
      const style = build("terrain", { relief: true });
      const expected = {
        type: "raster-dem",
        tiles: ["https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"],
        encoding: "terrarium",
        tileSize: 512,
        maxzoom: 12,
      };

      expect(source(style, "hillshade")).toMatchObject(expected);
      expect(source(style, TERRAIN_SOURCE_ID)).toMatchObject(expected);
      const list = ids(style);
      expect(list.indexOf("hillshade")).toBeGreaterThan(list.indexOf("landcover_wood"));
      expect(list.indexOf("hillshade")).toBeLessThan(list.indexOf("highway_minor"));
      expect(byId(style, "background")?.paint).toMatchObject({
        "background-color": BASEMAP.light.land,
      });
    });

    it("shades the relief from a light fixed to the top left of the screen, so hills read alike at every bearing", () => {
      const paint = terrainShade();

      expect(paint["hillshade-method"]).toBe("basic");
      expect(paint["hillshade-illumination-anchor"]).toBe("viewport");
      expect(paint["hillshade-illumination-direction"]).toBe(315);
      expect(paint["hillshade-accent-color"]).toBeUndefined();
    });

    it("lights flat ground to the middle, so plains keep their own colour and only slopes change", () => {
      const altitude = terrainShade()["hillshade-illumination-altitude"] as number;

      expect(Math.sin((altitude * Math.PI) / 180)).toBeCloseTo(0.5, 6);
    });

    it("shades in the hillshade tokens of the light theme", () => {
      const paint = terrainShade();
      const rgb = (name: "map-hillshade-shadow" | "map-hillshade-highlight") =>
        hexToRgb(colorValue(name, "light")).join(",");

      expect(paint["hillshade-shadow-color"]).toMatch(
        new RegExp(`^rgba\\(${rgb("map-hillshade-shadow")},0?\\.\\d+\\)$`),
      );
      expect(paint["hillshade-highlight-color"]).toMatch(
        new RegExp(`^rgba\\(${rgb("map-hillshade-highlight")},0?\\.\\d+\\)$`),
      );
    });

    it("keeps the relief strong close in, where a hill fills the view and hides a train", () => {
      const ramp = terrainShade()["hillshade-exaggeration"] as unknown[];
      const stops = ramp.slice(3) as number[];
      const zooms = stops.filter((_, at) => at % 2 === 0);
      const values = stops.filter((_, at) => at % 2 === 1);

      expect(ramp.slice(0, 3)).toEqual(["interpolate", ["linear"], ["zoom"]]);
      expect(values).toEqual([...values].sort((a, b) => a - b));
      expect(zooms.at(-1)).toBeLessThanOrEqual(15);
      expect(values.at(-1)).toBeGreaterThanOrEqual(0.9);
      expect(Math.max(...values)).toBeLessThanOrEqual(1);
    });

    it("passes the style specification with the relief, 3D terrain and buildings on", () => {
      expect(
        validateStyleMin(build("terrain", { relief: true, terrain3d: true, buildings: true })),
      ).toEqual([]);
    });

    it("adds 3D terrain only when it is switched on", () => {
      expect(build("terrain").terrain).toBeUndefined();
      expect(build("terrain", { terrain3d: true }).terrain).toEqual({
        source: TERRAIN_SOURCE_ID,
        exaggeration: 1.5,
      });
      expect(build("dark", { terrain3d: true }).terrain).toBeUndefined();
    });

    it("loads no elevation for 3D terrain in the other styles, and none at all over the imagery", () => {
      for (const style of ["dark", "light", "satellite"] as const) {
        expect(build(style).sources[TERRAIN_SOURCE_ID]).toBeUndefined();
      }
      expect(build("satellite").sources.hillshade).toBeUndefined();
    });
  });

  describe("labels", () => {
    it.each(["en", "pl"])(
      "labels places with name:%s, then the local Latin name, never an English fallback",
      (language) => {
        const style = build("dark", { labelLanguage: language });
        const nameLayers = style.layers.filter(
          (entry) =>
            (entry as { metadata?: Record<string, unknown> }).metadata?.[LABEL_KIND] === "name",
        );

        expect(nameLayers.length).toBeGreaterThan(5);
        const translated = JSON.stringify([
          "coalesce",
          ["get", `name:${language}`],
          ["get", "name:latin"],
          ["get", "name"],
        ]);
        for (const entry of nameLayers) {
          expect(textField(entry)).toBe(JSON.stringify(nameText(language)));
          expect(textField(entry)).toContain(translated);
        }
        const tileLabels = style.layers.filter(
          (entry) => (entry as { source?: string }).source === "openmaptiles",
        );
        expect(JSON.stringify(tileLabels)).not.toMatch(/name_(en|de)/);
      },
    );

    it("labels places in German by their local name, every name layer alike", () => {
      const style = build("dark", { labelLanguage: "de" });
      const nameLayers = style.layers.filter(
        (entry) =>
          (entry as { metadata?: Record<string, unknown> }).metadata?.[LABEL_KIND] === "name",
      );

      expect(new Set(nameLayers.map((entry) => textField(entry))).size).toBe(1);
      expect(textField(nameLayers[0])).toContain("name:de");
      expect(textField(nameLayers[0])).toContain("name:latin");
    });

    it("labels Länder and neighbours from the geo base in the active language", () => {
      const style = build("light", { labelLanguage: "pl" });

      for (const id of ["geo_land_label", "geo_neighbour_label", "geo_neighbour_label_far"]) {
        expect(textField(byId(style, id))).toBe(
          JSON.stringify(["coalesce", ["get", "name_pl"], ["get", "name_en"]]),
        );
      }
      expect(source(style, "neighbours")).toMatchObject({
        data: "http://127.0.0.1:5173/geo/neighbours.geojson",
      });
    });

    it("leaves the state and country labels of the tiles out", () => {
      const list = ids(build("dark"));

      expect(list.some((id) => id.startsWith("place_country") || id === "place_state")).toBe(false);
    });

    it("draws the Land labels below the city labels and the neighbour labels on top", () => {
      const list = ids(build("dark"));

      expect(list.indexOf("geo_land_label")).toBeLessThan(list.indexOf("place_city_large"));
      expect(list.indexOf("geo_neighbour_label")).toBe(list.length - 2);
    });

    it("carries the Land label points it is given", () => {
      const points = {
        type: "FeatureCollection" as const,
        features: [
          {
            type: "Feature" as const,
            geometry: { type: "Point" as const, coordinates: [8.79, 53.11] as const },
            properties: { code: "DE-HB", name_en: "Bremen", name_de: "Bremen", name_pl: "Brema" },
          },
        ],
      };

      expect(source(build("dark", { landLabels: points }), "laender-labels")).toMatchObject({
        data: points,
      });
    });
  });

  it("draws country borders on land only, without the maritime lines", () => {
    for (const id of ["boundary_country_z0-4", "boundary_country_z5-"]) {
      expect(
        JSON.stringify((byId(build("satellite"), id) as { filter?: unknown }).filter),
      ).toContain(JSON.stringify(["!=", ["get", "maritime"], 1]));
    }
  });

  it("reads vector tiles from OpenFreeMap and glyphs from the same host", () => {
    const style = build("dark");

    expect(style.sources.openmaptiles).toMatchObject({
      type: "vector",
      url: "https://tiles.openfreemap.org/planet",
    });
    expect(style.glyphs).toBe("https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf");
  });

  describe("place names a guest view asks to leave out", () => {
    const PLACES = [
      "place_other",
      "place_suburb",
      "place_village",
      "place_town",
      "place_city",
      "place_city_large",
    ];
    const filterOf = (style: StyleSpecification, id: string) =>
      JSON.stringify((byId(style, id) as { filter?: unknown } | undefined)?.filter);

    it("leaves every place name in by default", () => {
      for (const id of PLACES) expect(filterOf(build("dark"), id)).not.toContain("index-of");
    });

    it("leaves out the places whose name begins with one of the names given, in every place layer", () => {
      const style = build("dark", { quietPlaces: ["Magdeburg", "Hannover"] });
      for (const id of PLACES) {
        const filter = filterOf(style, id);
        expect(filter, id).toContain(
          '["==",["index-of","Magdeburg",["coalesce",["get","name"],""]],0]',
        );
        expect(filter, id).toContain('"Hannover"');
        expect(filter, id).toContain('["!",["any"');
        expect(filter, id).toContain(JSON.stringify(["get", "class"]));
      }
      expect(ids(style)).toEqual(ids(build("dark")));
    });
  });

  describe("rails seen close", () => {
    type Spec = {
      minzoom?: number;
      maxzoom?: number;
      filter?: unknown;
      paint: Record<string, unknown>;
    };
    const of = (style: StyleSpecification, id: string) => byId(style, id) as Spec | undefined;
    /** Pixels a length in metres takes at a zoom at 51 degrees north, on 512 px tiles. */
    const px = (metres: number, zoom: number) =>
      metres / ((40_075_016.686 * Math.cos((51 * Math.PI) / 180)) / (512 * 2 ** zoom));
    const at = (ramp: unknown, zoom: number) => {
      const [, kind, , ...stops] = ramp as [string, [string, number?], unknown, ...number[]];
      const base = kind[0] === "exponential" ? (kind[1] as number) : 1;
      for (let i = 0; i < stops.length - 2; i += 2) {
        const [z0, v0, z1, v1] = stops.slice(i, i + 4) as [number, number, number, number];
        if (zoom < z0 || zoom > z1) continue;
        const t =
          base === 1
            ? (zoom - z0) / (z1 - z0)
            : (base ** (zoom - z0) - 1) / (base ** (z1 - z0) - 1);
        return v0 + (v1 - v0) * t;
      }
      return Number.NaN;
    };

    it.each(["dark", "light", "terrain"] as const)(
      "ends the dashes at zoom 17 and draws two rails a gauge apart from there in %s",
      (name) => {
        const style = build(name);
        const dash = of(style, "railway_dashline");
        expect(dash?.maxzoom).toBe(17);
        expect(at(dash?.paint["line-opacity"], 16)).toBe(1);
        expect(at(dash?.paint["line-opacity"], 17)).toBe(0);
        const rails = of(style, "railway_rails");
        expect(rails?.minzoom).toBe(16);
        expect(rails?.paint["line-dasharray"]).toBeUndefined();
        expect(rails?.paint["line-color"]).toBe(mapPalette(name).railClose);
        for (const zoom of [17, 18, 19, 20]) {
          const gap = at(rails?.paint["line-gap-width"], zoom);
          expect(gap / px(1.435, zoom), `zoom ${zoom}`).toBeGreaterThan(0.9);
          expect(gap / px(1.435, zoom), `zoom ${zoom}`).toBeLessThan(1.1);
          const whole = gap + 2 * at(rails?.paint["line-width"], zoom);
          expect(whole, `zoom ${zoom}`).toBeLessThanOrEqual(px(2, zoom) + 2.5);
        }
        expect(at(rails?.paint["line-opacity"], 16)).toBe(0);
        expect(at(rails?.paint["line-opacity"], 17)).toBe(1);
        const single = of(style, "railway");
        expect(at(single?.paint["line-opacity"], 16)).toBe(1);
        expect(at(single?.paint["line-opacity"], 17.5)).toBe(0);
      },
    );

    it("draws the two rails a step lighter than the one line on Dark, where they were faint, and as they are on Light", () => {
      const dark = mapPalette("dark");
      expect(of(build("dark"), "railway_rails")?.paint["line-color"]).toBe(dark.railClose);
      expect(dark.railClose).not.toBe(dark.rail);
      const light = (hex: string) =>
        [1, 3, 5].reduce((sum, at) => sum + Number.parseInt(hex.slice(at, at + 2), 16), 0);
      expect(light(dark.railClose)).toBeGreaterThan(light(dark.rail) + 60);
      expect(light(dark.railClose)).toBeLessThan(light(dark.label));
      expect(mapPalette("light").railClose).toBe(mapPalette("light").rail);
    });

    it("keeps the bed under the rails as wide as the sleepers, about 2.4 m, not as a road", () => {
      const bed = of(build("dark"), "railway_bed");
      for (const zoom of [17, 18, 19, 20]) {
        const width = at(bed?.paint["line-width"], zoom);
        expect(width / px(2.4, zoom), `zoom ${zoom}`).toBeGreaterThan(0.9);
        expect(width / px(2.4, zoom), `zoom ${zoom}`).toBeLessThan(1.1);
      }
    });

    it("leaves the one line of the imagery and of the relief as it is, without dashes close in", () => {
      expect(of(build("satellite"), "railway_rails")).toBeUndefined();
      expect(of(build("satellite"), "railway")?.paint["line-opacity"]).toBeUndefined();
      const relief = build("terrain", { terrain3d: true });
      expect(of(relief, "railway_rails")).toBeUndefined();
      expect(of(relief, "railway")?.paint["line-opacity"]).toBeUndefined();
      expect(of(relief, "railway_dashline")?.maxzoom).toBe(17);
    });
  });

  describe("rails on the relief", () => {
    const rail = (style: StyleSpecification) =>
      byId(style, "railway") as { paint: Record<string, unknown> };

    it("draws the mainline rail darker and wider from zoom 11 while the relief is on", () => {
      const flat = rail(build("terrain")).paint;
      const tilted = rail(build("terrain", { terrain3d: true })).paint;

      expect(flat["line-color"]).toBe(mapPalette("terrain").rail);
      expect(tilted["line-color"]).toBe(mapPalette("terrain").label);
      expect(JSON.stringify(tilted["line-width"])).toContain("11,1.4");
      expect(JSON.stringify(flat["line-width"])).not.toContain("11,1.4");
    });

    it("softens the sleeper dashes over the darker rail", () => {
      const dash = (style: StyleSpecification) =>
        byId(style, "railway_dashline") as { paint: Record<string, unknown> };
      expect(
        JSON.stringify(dash(build("terrain", { terrain3d: true })).paint["line-opacity"]),
      ).toBe(JSON.stringify(["interpolate", ["linear"], ["zoom"], 16, 0.4, 17, 0]));
      expect(JSON.stringify(dash(build("terrain")).paint["line-opacity"])).toBe(
        JSON.stringify(["interpolate", ["linear"], ["zoom"], 16, 1, 17, 0]),
      );
    });

    it("dims the rail on a bridge under the deck line and shows a tunnel faint and dashed", () => {
      const style = build("terrain", { terrain3d: true });
      const layer = (id: string) =>
        byId(style, id) as { filter: unknown; paint: Record<string, unknown> };

      expect(layer("railway_bridge").paint["line-opacity"]).toBe(0.5);
      expect(layer("railway_bridge").paint["line-color"]).toBe(mapPalette("terrain").label);
      expect(JSON.stringify(layer("railway_bridge").filter)).toContain('"bridge"');
      expect(layer("railway_tunnel").paint["line-opacity"]).toBe(0.4);
      expect(layer("railway_tunnel").paint["line-dasharray"]).toEqual([2, 2]);
      expect(JSON.stringify(layer("railway_tunnel").filter)).toContain('"tunnel"');
    });

    it("dims a bridge only from the zoom where the deck line exists, below it the bridge stays full strength", () => {
      const style = build("terrain", { terrain3d: true });
      type Spec = {
        id: string;
        minzoom?: number;
        maxzoom?: number;
        filter?: unknown;
        paint: Record<string, unknown>;
      };
      const layers = (style.layers as unknown as Spec[]).filter((layer) =>
        layer.id.startsWith("railway"),
      );
      const bridgeOpacities = (zoom: number) =>
        layers
          .filter((layer) => (layer.minzoom ?? 0) <= zoom && zoom < (layer.maxzoom ?? 24))
          .filter((layer) => {
            const filter = JSON.stringify(layer.filter);
            return filter.includes('"bridge"') && !filter.includes('"bridge","tunnel"');
          })
          .map((layer) => layer.paint["line-opacity"] ?? 1);

      expect((byId(style, "railway_bridge") as Spec).minzoom).toBe(DECK_MIN_ZOOM);
      for (let zoom = 8; zoom < DECK_MIN_ZOOM; zoom++) expect(bridgeOpacities(zoom)).toEqual([1]);
      for (let zoom = DECK_MIN_ZOOM; zoom <= 20; zoom++)
        expect(bridgeOpacities(zoom)).toEqual([0.5]);
    });

    it("keeps bridges and tunnels out of the full strength rail", () => {
      const filter = JSON.stringify(
        (byId(build("terrain", { terrain3d: true }), "railway") as { filter: unknown }).filter,
      );
      expect(filter).toContain('"brunnel"');
      expect(filter).toContain('"bridge","tunnel"');
    });

    it("draws bridges and tunnels like any rail while the relief is off", () => {
      for (const name of ["dark", "light", "satellite", "terrain"] as const) {
        const style = build(name);
        expect(byId(style, "railway_bridge")).toBeUndefined();
        expect(byId(style, "railway_tunnel")).toBeUndefined();
        expect(
          JSON.stringify((byId(style, "railway") as { filter: unknown }).filter),
        ).not.toContain("brunnel");
      }
    });

    it("puts the bridge and tunnel rails below the train anchor and keeps the style valid", () => {
      const style = build("terrain", { terrain3d: true });
      const list = ids(style);
      expect(list.indexOf("railway_bridge")).toBeLessThan(list.indexOf(TRAIN_ANCHOR_LAYER_ID));
      expect(list.indexOf("railway_tunnel")).toBeLessThan(list.indexOf(TRAIN_ANCHOR_LAYER_ID));
      expect(validateStyleMin(style)).toEqual([]);
    });

    it("keeps the rail of the other styles", () => {
      for (const name of ["dark", "light", "satellite"] as const) {
        expect(rail(build(name, { terrain3d: true })).paint["line-color"]).toBe(
          mapPalette(name).rail,
        );
      }
    });
  });

  describe("3D buildings", () => {
    const extrusion = (style: StyleSpecification) => byId(style, BUILDING_EXTRUSION_LAYER_ID);

    const relief = { buildings: true, terrain3d: true } as const;

    it("extrudes the building layer from zoom 14.5 in Terrain 3D", () => {
      const style = build("terrain", relief);
      expect(extrusion(style)).toMatchObject({
        type: "fill-extrusion",
        source: "openmaptiles",
        "source-layer": "building",
        minzoom: BUILDING_EXTRUSION_ZOOM,
      });
      expect(BUILDING_EXTRUSION_ZOOM).toBe(14.5);
      expect(validateStyleMin(style)).toEqual([]);
    });

    it("has no extrusion in the styles that cannot tilt, whatever the switches say", () => {
      for (const name of ["dark", "light", "satellite"] as const) {
        expect(extrusion(build(name, relief))).toBeUndefined();
      }
    });

    it("has no extrusion when buildings or the relief are off", () => {
      expect(extrusion(build("terrain"))).toBeUndefined();
      expect(extrusion(build("terrain", { buildings: false, terrain3d: true }))).toBeUndefined();
      expect(extrusion(build("terrain", { buildings: true, terrain3d: false }))).toBeUndefined();
    });

    it("leaves out the outline of a building that has parts, so the parts do not fight it", () => {
      const filter = JSON.stringify(
        (extrusion(build("terrain", relief)) as { filter: unknown }).filter,
      );
      expect(filter).toContain(JSON.stringify(["!=", ["get", "hide_3d"], true]));
    });

    it("grows the walls and the opacity in over one zoom level from 14.5", () => {
      const paint = (extrusion(build("terrain", relief)) as { paint: Record<string, unknown> })
        .paint;
      const height = JSON.stringify(paint["fill-extrusion-height"]);
      expect(height).toContain("14.5,0,15.5");
      expect(height).toContain("render_height");
      expect(JSON.stringify(paint["fill-extrusion-opacity"])).toContain("14.5,0,15.5");
    });

    it("draws the extrusion above the roads and below the mask, so abroad stays muted", () => {
      const list = ids(build("terrain", relief));
      const at = list.indexOf(BUILDING_EXTRUSION_LAYER_ID);
      expect(at).toBeGreaterThan(list.indexOf("building"));
      expect(at).toBeGreaterThan(list.indexOf("highway_motorway_inner"));
      expect(at).toBeLessThan(list.indexOf("germany-mask"));
    });

    it("softens the light so the shaded walls stay a light grey", () => {
      expect(build("terrain", relief).light).toEqual({ intensity: BUILDING_LIGHT_INTENSITY });
      expect(BUILDING_LIGHT_INTENSITY).toBeLessThanOrEqual(0.25);
    });

    it("names the same light in every style, so a switch never keeps an old one", () => {
      for (const style of MAP_STYLES) {
        expect(build(style).light).toEqual({ intensity: BUILDING_LIGHT_INTENSITY });
        expect(build(style, relief).light).toEqual({ intensity: BUILDING_LIGHT_INTENSITY });
      }
    });

    it("keeps the extrusion in the colour of the building token", () => {
      const paint = (extrusion(build("terrain", relief)) as { paint: Record<string, unknown> })
        .paint;
      expect(paint["fill-extrusion-color"]).toBe(mapPalette("terrain").building);
    });
  });
});

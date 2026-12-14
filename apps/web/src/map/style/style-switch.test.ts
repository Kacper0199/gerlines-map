import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MapStation, MapWarnings } from "@gerlines/schema/map-data";
import { type DiffCommand, diff } from "@maplibre/maplibre-gl-style-spec";
import type {
  LayerSpecification,
  LightSpecification,
  SourceSpecification,
  StyleSpecification,
  TerrainSpecification,
} from "maplibre-gl";
import { describe, expect, it } from "vitest";
import { composeOverlay, type OverlayInput } from "../../layers/compose-overlay.ts";
import { DEFAULT_LAYERS, type LayerSwitches } from "../../layers/layer-state.ts";
import { keepLoadedSources } from "../map-look.ts";
import { warningFeatures } from "../signals/warning-layers.ts";
import { stationCollection } from "../stations/station-layers.ts";
import { buildStyle, type GeoData, type StyleOptions } from "./build-style.ts";
import { type LandCode, MAP_STYLES, type MapStyleKind } from "./map-styles.ts";

/**
 * A style as MapLibre 6 holds it after `setStyle(next, { diff: true })`: the layers and sources it serialises, the
 * terrain it draws on and the light its extrusions are lit by, which is not always the light of the style sheet.
 */
interface HeldStyle {
  readonly sheet: StyleSpecification;
  readonly layers: readonly LayerSpecification[];
  readonly sources: Readonly<Record<string, SourceSpecification>>;
  readonly terrain: TerrainSpecification | undefined;
  readonly light: LightSpecification | undefined;
}

interface Switched {
  readonly held: HeldStyle;
  readonly commands: readonly DiffCommand[];
  /** MapLibre met a command it does not apply, so it threw the diff away and loaded the whole style again. */
  readonly reloaded: boolean;
  readonly fetched: readonly string[];
}

/** The commands `Style._getOperationsToPerform` of MapLibre 6.16 applies or skips; any other one fails the diff. */
const APPLIED = new Set<DiffCommand["command"]>([
  "setCenter",
  "setZoom",
  "setBearing",
  "setPitch",
  "setRoll",
  "addLayer",
  "removeLayer",
  "setPaintProperty",
  "setLayoutProperty",
  "setFilter",
  "addSource",
  "removeSource",
  "setLayerZoomRange",
  "setLight",
  "setGeoJSONSourceData",
  "setGlyphs",
  "setFontFaces",
  "setSprite",
  "setTerrain",
  "setSky",
  "setProjection",
  "setGlobalState",
  "setTransition",
]);

function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

/** `StyleLayer.serialize`: no undefined field, no undefined paint or layout value, no empty paint or layout. */
function serialiseLayer(entry: LayerSpecification): LayerSpecification {
  const out = defined({ ...entry }) as Record<string, unknown>;
  for (const group of ["paint", "layout"] as const) {
    const values = out[group] as Record<string, unknown> | undefined;
    if (values === undefined) continue;
    const kept = defined({ ...values });
    if (Object.keys(kept).length === 0) delete out[group];
    else out[group] = kept;
  }
  return out as unknown as LayerSpecification;
}

/**
 * A GeoJSON file MapLibre has read serialises as its features, not its address; the marker keeps the address so two
 * loads of one file compare equal.
 */
const LOADED_FROM = "gerlines:loadedFrom";

function loaded(
  sources: Readonly<Record<string, SourceSpecification>>,
): Record<string, SourceSpecification> {
  return Object.fromEntries(
    Object.entries(sources).map(([id, source]) => [
      id,
      source.type === "geojson" && typeof source.data === "string"
        ? ({
            ...source,
            data: { type: "FeatureCollection", features: [], [LOADED_FROM]: source.data },
          } as SourceSpecification)
        : source,
    ]),
  );
}

function fresh(spec: StyleSpecification): HeldStyle {
  return {
    sheet: spec,
    layers: spec.layers.map(serialiseLayer),
    sources: loaded(spec.sources),
    terrain: spec.terrain,
    light: spec.light,
  };
}

function serialise(held: HeldStyle): StyleSpecification {
  const { terrain: _sheetTerrain, ...sheet } = held.sheet;
  return {
    ...sheet,
    sources: { ...held.sources },
    layers: [...held.layers],
    ...(held.terrain === undefined ? {} : { terrain: held.terrain }),
  };
}

function withLayer(
  layers: LayerSpecification[],
  id: string,
  change: (entry: Record<string, unknown>) => void,
): void {
  const at = layers.findIndex((entry) => entry.id === id);
  if (at < 0) throw new Error(`MapLibre would report a missing layer ${id}`);
  const entry = structuredClone(layers[at]) as unknown as Record<string, unknown>;
  change(entry);
  layers[at] = serialiseLayer(entry as unknown as LayerSpecification);
}

function setValue(group: "paint" | "layout", name: string, value: unknown) {
  return (entry: Record<string, unknown>) => {
    entry[group] = { ...(entry[group] as object | undefined), [name]: value };
  };
}

/** Each command as MapLibre 6.16 `Style` applies it, the lossy ones included. */
function applyCommand(
  held: HeldStyle,
  layers: LayerSpecification[],
  sources: Record<string, SourceSpecification>,
  command: DiffCommand,
): Pick<HeldStyle, "terrain" | "light"> {
  const { terrain, light } = held;
  switch (command.command) {
    case "addLayer": {
      const [entry, before] = command.args;
      if (layers.some((each) => each.id === entry.id)) {
        throw new Error(`MapLibre would refuse a second layer ${entry.id}`);
      }
      const at =
        before === undefined ? layers.length : layers.findIndex((each) => each.id === before);
      if (at < 0) throw new Error(`MapLibre would not add ${entry.id} before missing ${before}`);
      layers.splice(at, 0, serialiseLayer(entry));
      break;
    }
    case "removeLayer": {
      const at = layers.findIndex((each) => each.id === command.args[0]);
      if (at < 0) throw new Error(`MapLibre would report a missing layer ${command.args[0]}`);
      layers.splice(at, 1);
      break;
    }
    case "setPaintProperty":
      withLayer(layers, command.args[0], setValue("paint", command.args[1], command.args[2]));
      break;
    case "setLayoutProperty":
      withLayer(layers, command.args[0], setValue("layout", command.args[1], command.args[2]));
      break;
    case "setFilter":
      withLayer(layers, command.args[0], (entry) => {
        entry.filter = command.args[1] ?? undefined;
      });
      break;
    case "setLayerZoomRange": {
      const [id, minzoom, maxzoom] = command.args;
      withLayer(layers, id, (entry) => {
        if (minzoom != null) entry.minzoom = minzoom;
        if (maxzoom != null) entry.maxzoom = maxzoom;
      });
      break;
    }
    case "addSource":
      sources[command.args[0]] = command.args[1];
      break;
    case "removeSource":
      delete sources[command.args[0]];
      break;
    case "setGeoJSONSourceData":
      sources[command.args[0]] = {
        ...(sources[command.args[0]] as SourceSpecification & { type: "geojson" }),
        data: command.args[1],
      };
      break;
    case "setTerrain":
      return { terrain: command.args[0] ?? undefined, light };
    case "setLight":
      return {
        terrain,
        light: command.args[0] === undefined ? light : { ...light, ...command.args[0] },
      };
    case "setCenter":
    case "setZoom":
    case "setBearing":
    case "setPitch":
    case "setRoll":
    case "setTransition":
      break;
    default:
      throw new Error(`${command.command} is not modelled: add how MapLibre applies it first`);
  }
  return { terrain, light };
}

/** The GeoJSON files the switch reads again although their address and options did not change. */
function fetchedAgain(held: HeldStyle, next: StyleSpecification, commands: readonly DiffCommand[]) {
  const reread = commands.flatMap((command) => {
    if (command.command === "setGeoJSONSourceData" && typeof command.args[1] === "string") {
      return [command.args[0]];
    }
    if (command.command === "addSource" && command.args[1].type === "geojson") {
      return typeof command.args[1].data === "string" ? [command.args[0]] : [];
    }
    return [];
  });
  return reread.filter((id) => canonical(held.sheet.sources[id]) === canonical(next.sources[id]));
}

/** `MapLook.apply`: `setStyle(next, { diff: true, transformStyle })` with `keepLoadedSources`. */
function switchStyle(held: HeldStyle, next: StyleSpecification): Switched {
  const before = serialise(held);
  const commands = diff(before, keepLoadedSources(before, next, held.sheet));
  if (commands.some((command) => !APPLIED.has(command.command))) {
    return { held: fresh(next), commands, reloaded: true, fetched: [] };
  }
  const layers = [...held.layers];
  const sources = { ...held.sources };
  let lit: Pick<HeldStyle, "terrain" | "light"> = held;
  for (const command of commands) {
    lit = applyCommand({ ...held, ...lit }, layers, sources, command);
  }
  return {
    held: { sheet: next, layers, sources: loaded(sources), ...lit },
    commands,
    reloaded: false,
    fetched: fetchedAgain(held, next, commands),
  };
}

function drawn(held: HeldStyle) {
  return {
    layers: held.layers,
    sources: held.sources,
    terrain: held.terrain,
    light: held.light,
  };
}

const BASE = { assetBaseUrl: "http://127.0.0.1:5173/", labelLanguage: "en" } as const;

interface Look {
  readonly style: MapStyleKind;
  readonly terrain3d: boolean;
  readonly relief: boolean;
  readonly buildings: boolean;
  readonly focus?: LandCode | null;
  readonly layers?: LayerSwitches | null;
  /** A named overlay with data in every switchable layer, in place of \`layers\`. */
  readonly filled?: keyof typeof FILLED;
  readonly language?: string;
  /** Beginnings of place names a guest view writes itself. */
  readonly quiet?: readonly string[];
  /** The geo files are held in memory, so the sources carry them as data, not as addresses. */
  readonly held?: boolean;
}

const STATION: MapStation = ["4eda9b92-2ddf-5610-b59b-ed665a8b2610", "Köln Hbf", 7, 51, 4, 9];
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
const NOTHING: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
const HELD_GEO: GeoData = {
  mask: { ...NOTHING, features: [] },
  outline: { ...NOTHING, features: [] },
  neighbours: { ...NOTHING, features: [] },
  laender: { ...NOTHING, features: [] },
  landMasks: { "DE-BY": { ...NOTHING, features: [] } },
};
const ALL_ON = { rail: true, stations: true, warnings: true, weather: true, works: true };
const WITH_DATA: Omit<OverlayInput, "origin" | "on"> = {
  stations: {
    1: stationCollection([STATION]),
    2: stationCollection([]),
    3: stationCollection([]),
    4: stationCollection([]),
  },
  warnings: warningFeatures(WARNED, "en"),
  weather: NOTHING,
  works: NOTHING,
};
const FILLED = {
  "every layer": { ...WITH_DATA, on: ALL_ON },
  "a station picked, gusts": {
    ...WITH_DATA,
    on: ALL_ON,
    selectedStation: STATION[0],
    weatherValue: "gust",
  },
  "reach of a station": {
    ...WITH_DATA,
    on: ALL_ON,
    selectedStation: STATION[0],
    reach: { features: NOTHING, minutes: 30 },
  },
  "only the stations": {
    ...WITH_DATA,
    on: { rail: false, stations: true, warnings: false, weather: false, works: false },
  },
} satisfies Record<string, Omit<OverlayInput, "origin">>;

function name(look: Look): string {
  const parts = [
    look.style,
    look.terrain3d ? "3D" : "flat",
    look.relief ? "relief" : "no relief",
    ...(look.buildings ? ["buildings"] : []),
    ...(look.focus ? [look.focus] : []),
    ...(look.filled ? [look.filled] : []),
    ...(look.language ? [look.language] : []),
    ...(look.quiet?.length ? [`quiet ${look.quiet.join("+")}`] : []),
    ...(look.held ? ["geo held"] : []),
    ...(look.layers
      ? [
          `layers ${
            Object.keys(look.layers)
              .filter((id) => look.layers?.[id as keyof LayerSwitches])
              .join("+") || "none"
          }`,
        ]
      : []),
  ];
  return parts.join(" ");
}

const built = new Map<string, StyleSpecification>();

/** Each look is built once: the sweeps diff every look against every other. */
function styleOf(look: Look): StyleSpecification {
  const key = name(look);
  const known = built.get(key);
  if (known) return known;
  const spec = buildLook(look);
  built.set(key, spec);
  return spec;
}

function buildLook(look: Look): StyleSpecification {
  const options: StyleOptions = {
    ...BASE,
    style: look.style,
    terrain3d: look.terrain3d,
    relief: look.relief,
    buildings: look.buildings,
    focus: look.focus ?? null,
    labelLanguage: look.language ?? BASE.labelLanguage,
    quietPlaces: look.quiet ?? [],
    ...(look.held ? { geo: HELD_GEO } : {}),
    ...(look.layers
      ? { overlay: composeOverlay({ origin: "http://127.0.0.1:5173", on: look.layers })(look) }
      : {}),
    ...(look.filled
      ? {
          overlay: composeOverlay({ origin: "http://127.0.0.1:5173", ...FILLED[look.filled] })(
            look,
          ),
        }
      : {}),
  };
  return buildStyle(options);
}

/** What differs between a style reached by a switch and the same style loaded fresh, by layer and part. */
function staleParts(from: Look, to: Look): string[] {
  const reached = switchStyle(fresh(styleOf(from)), styleOf(to));
  const expected = drawn(fresh(styleOf(to)));
  const got = drawn(reached.held);
  const found: string[] = [];
  if (reached.reloaded) {
    const failing = reached.commands.filter((command) => !APPLIED.has(command.command));
    found.push(`full reload for ${failing.map((command) => command.command).join(", ")}`);
  }
  for (const id of reached.fetched) found.push(`${id} fetched again`);
  const wanted = new Map(expected.layers.map((entry) => [entry.id, entry]));
  for (const entry of got.layers) {
    const fresher = wanted.get(entry.id);
    if (fresher === undefined) {
      found.push(`${entry.id} kept`);
      continue;
    }
    for (const key of new Set([...Object.keys(entry), ...Object.keys(fresher)])) {
      const left = (entry as unknown as Record<string, unknown>)[key];
      const right = (fresher as unknown as Record<string, unknown>)[key];
      if (canonical(left) !== canonical(right)) {
        found.push(
          `${entry.id}.${key}: ${JSON.stringify(left)} instead of ${JSON.stringify(right)}`,
        );
      }
    }
  }
  const order = (layers: readonly LayerSpecification[]) => layers.map((entry) => entry.id).join();
  if (order(got.layers) !== order(expected.layers)) found.push("layer order");
  for (const part of ["sources", "terrain", "light"] as const) {
    if (canonical(got[part]) !== canonical(expected[part])) {
      found.push(
        `${part}: ${JSON.stringify(got[part])} instead of ${JSON.stringify(expected[part])}`,
      );
    }
  }
  return found;
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
      : entry,
  );
}

function pairs<T>(list: readonly T[]): [T, T][] {
  return list.flatMap((from) => list.filter((to) => to !== from).map((to): [T, T] => [from, to]));
}

const MAIN_LOOKS: Look[] = MAP_STYLES.flatMap((style) =>
  [false, true].map((terrain3d) => ({ style, terrain3d, relief: true, buildings: false })),
);

/** A sweep diffs hundreds of pairs, about a second on an idle M1 Pro and several under a full test run. */
const SWEEP_MS = 30_000;

function versionOf(name: string): string {
  const file = join(process.cwd(), "node_modules", name, "package.json");
  return (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version;
}

describe("the model of a MapLibre style switch", () => {
  it("is written for the MapLibre and style-spec versions installed", () => {
    const recheck =
      "the model copies MapLibre 6.16.0: on a bump read src/style/style.ts again (setState and " +
      "_getOperationsToPerform at 925 to 1030, setLayerZoomRange at 1341, setLight at 1754) and style-spec diff.ts, " +
      "then change the model and these versions";
    expect(versionOf("maplibre-gl"), recheck).toBe("6.16.0");
    expect(versionOf("@maplibre/maplibre-gl-style-spec"), recheck).toMatch(/^26\.5\./);
  });

  it("fails on a command MapLibre would refuse or one it does not model", () => {
    const held = fresh(styleOf(MAIN_LOOKS[0] as Look));
    const run = (command: DiffCommand) => () =>
      applyCommand(held, [...held.layers], { ...held.sources }, command);
    const entry = held.layers[0] as LayerSpecification;

    expect(run({ command: "removeLayer", args: ["no-such-layer"] })).toThrow(/missing layer/);
    expect(
      run({ command: "addLayer", args: [{ ...entry, id: "new-layer" }, "no-such-layer"] }),
    ).toThrow(/before missing/);
    expect(run({ command: "addLayer", args: [entry, undefined] })).toThrow(/second layer/);
    for (const command of [
      { command: "setSky", args: [{}] },
      { command: "setProjection", args: [{ type: "globe" }] },
      { command: "setSprite", args: ["https://example.test/sprite"] },
      { command: "setGlyphs", args: ["https://example.test/{fontstack}/{range}.pbf"] },
      { command: "setGlobalState", args: [{}] },
    ] as DiffCommand[]) {
      expect(run(command), command.command).toThrow(/not modelled/);
    }
  });
});

describe("a style switch", () => {
  it.each(pairs(MAIN_LOOKS).map(([from, to]) => [name(from), name(to), from, to] as const))(
    "from %s to %s draws what a fresh load of the second draws",
    (_from, _to, from, to) => {
      expect(staleParts(from, to)).toEqual([]);
    },
  );

  it("keeps Terrain's shading past zoom 12 after the faint relief of Dark or Light", () => {
    for (const style of ["dark", "light"] as const) {
      const reached = switchStyle(
        fresh(styleOf({ style, terrain3d: false, relief: true, buildings: false })),
        styleOf({ style: "terrain", terrain3d: false, relief: true, buildings: false }),
      );
      const shading = reached.held.layers.filter((entry) => entry.type === "hillshade");

      expect(shading).toHaveLength(1);
      expect(shading[0]?.maxzoom ?? 24).toBeGreaterThanOrEqual(22);
    }
  });

  it(
    "from any switch setting to any other draws what a fresh load draws",
    () => {
      const looks: Look[] = MAP_STYLES.flatMap((style) =>
        [false, true].flatMap((terrain3d) =>
          [false, true].flatMap((relief) =>
            [false, true].map((buildings) => ({ style, terrain3d, relief, buildings })),
          ),
        ),
      );
      const stale = pairs(looks).flatMap(([from, to]) =>
        staleParts(from, to).map((part) => `${name(from)} to ${name(to)}: ${part}`),
      );

      expect(stale).toEqual([]);
    },
    SWEEP_MS,
  );

  it(
    "with the map layers or a Land focus switched draws what a fresh load draws",
    () => {
      const none = Object.fromEntries(Object.keys(DEFAULT_LAYERS).map((id) => [id, false]));
      const looks: Look[] = MAP_STYLES.flatMap((style) =>
        [null, DEFAULT_LAYERS, none as LayerSwitches].flatMap((layers) =>
          [null, "DE-BY" as const].map((focus) => ({
            style,
            terrain3d: true,
            relief: true,
            buildings: true,
            focus,
            layers,
          })),
        ),
      );
      const stale = pairs(looks).flatMap(([from, to]) =>
        staleParts(from, to).map((part) => `${name(from)} to ${name(to)}: ${part}`),
      );

      expect(stale).toEqual([]);
    },
    SWEEP_MS,
  );

  it(
    "with data in the map layers draws what a fresh load draws",
    () => {
      const looks: Look[] = MAP_STYLES.flatMap((style) =>
        (Object.keys(FILLED) as (keyof typeof FILLED)[]).map((filled) => ({
          style,
          terrain3d: true,
          relief: true,
          buildings: true,
          filled,
        })),
      );
      const stale = pairs(looks).flatMap(([from, to]) =>
        staleParts(from, to).map((part) => `${name(from)} to ${name(to)}: ${part}`),
      );

      const drawnIds = looks.flatMap((look) => styleOf(look).layers.map((entry) => entry.id));
      for (const id of ["stations-1-mark", "warning-fill", "weather-dry", "rail-network"]) {
        expect(drawnIds, id).toContain(id);
      }
      expect(stale).toEqual([]);
    },
    SWEEP_MS,
  );

  it(
    "with the label language, quiet places and held geo files switched draws what a fresh load draws",
    () => {
      const looks: Look[] = (["dark", "terrain"] as const).flatMap((style) =>
        ["en", "de", "pl"].flatMap((language) =>
          [[], ["Frankfurt"]].flatMap((quiet) =>
            [false, true].map((held) => ({
              style,
              terrain3d: true,
              relief: true,
              buildings: true,
              focus: "DE-BY" as const,
              layers: DEFAULT_LAYERS,
              language,
              quiet,
              held,
            })),
          ),
        ),
      );
      const stale = pairs(looks).flatMap(([from, to]) =>
        staleParts(from, to).map((part) => `${name(from)} to ${name(to)}: ${part}`),
      );

      expect(stale).toEqual([]);
    },
    SWEEP_MS,
  );
});

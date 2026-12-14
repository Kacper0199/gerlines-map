import type { LayerSpecification } from "maplibre-gl";
import { DECK_MIN_ZOOM } from "../terrain/deck-windows.ts";
import {
  classIs,
  fillLayer,
  isLine,
  isPoint,
  isPolygon,
  type Json,
  layer,
  linearRamp,
  lineLayer,
  nameText,
  routeRefText,
  symbolLayer,
  THIN_LINE_JOIN,
  zoomRamp,
} from "./layer-kit.ts";
import type { MapPalette } from "./palette.ts";

const OMT = { source: "openmaptiles" } as const;

export const BUILDING_EXTRUSION_LAYER_ID = "building_3d";
/** Zoom from which buildings are extruded; walls and opacity grow in over the next zoom level. */
export const BUILDING_EXTRUSION_ZOOM = 14.5;
const BUILDING_EXTRUSION_FULL_ZOOM = BUILDING_EXTRUSION_ZOOM + 1;
const BUILDING_EXTRUSION_OPACITY = 0.9;
const BUILDING_FALLBACK_HEIGHT_M = 6;

function growingWith(attribute: string, fallback: number): Json {
  return linearRamp(BUILDING_EXTRUSION_ZOOM, 0, BUILDING_EXTRUSION_FULL_ZOOM, [
    "coalesce",
    ["get", attribute],
    fallback,
  ] as unknown as number);
}

export function buildingExtrusionLayer(p: MapPalette): LayerSpecification {
  return layer({
    id: BUILDING_EXTRUSION_LAYER_ID,
    type: "fill-extrusion",
    ...OMT,
    "source-layer": "building",
    minzoom: BUILDING_EXTRUSION_ZOOM,
    filter: ["all", isPolygon, ["!=", ["get", "hide_3d"], true]],
    paint: {
      "fill-extrusion-color": p.building,
      "fill-extrusion-height": growingWith("render_height", BUILDING_FALLBACK_HEIGHT_M),
      "fill-extrusion-base": growingWith("render_min_height", 0),
      "fill-extrusion-opacity": linearRamp(
        BUILDING_EXTRUSION_ZOOM,
        0,
        BUILDING_EXTRUSION_FULL_ZOOM,
        BUILDING_EXTRUSION_OPACITY,
      ),
      "fill-extrusion-vertical-gradient": true,
    },
  });
}

/**
 * Greens (land cover, parks, woods) appear only once about a whole city fills the view (decision B11, the user's
 * own rule): at zoom 10 a 1440 px wide window spans about 69 km at German latitudes and a 390 px phone about 19 km,
 * so Köln (about 28 km across) fits with some country around it on the desktop and fills the phone. They fade in
 * over the zoom level before; at zoom 9 the desktop spans about 140 km, a whole region, and shows no green yet.
 */
export const GREEN_FROM_ZOOM = 9;
export const GREEN_FULL_ZOOM = 10;
const GREEN_FADE = linearRamp(GREEN_FROM_ZOOM, 0, GREEN_FULL_ZOOM, 1);
const URBAN_FROM_ZOOM = 10;
const URBAN_FADE = linearRamp(URBAN_FROM_ZOOM, 0, URBAN_FROM_ZOOM + 1, 1);
const RESIDENTIAL_FADE = linearRamp(6, 0, 7, 1, 13, 0.6, 15, 0);
/** Buildings are in the tiles from zoom 13; they fade in to 14. */
export const BUILDING_FROM_ZOOM = 13;
const BUILDING_FADE = linearRamp(BUILDING_FROM_ZOOM, 0, BUILDING_FROM_ZOOM + 1, 1);
const PARK_SUBCLASSES = ["park", "golf_course", "recreation_ground"];

function solid(fade?: Json): Record<string, unknown> {
  return { "fill-antialias": false, ...(fade === undefined ? {} : { "fill-opacity": fade }) };
}

function cover(id: string, color: string, filter: Json): LayerSpecification {
  return fillLayer(
    id,
    "landcover",
    color,
    { minzoom: GREEN_FROM_ZOOM, filter: ["all", isPolygon, filter] },
    solid(GREEN_FADE),
  );
}

function use(
  id: string,
  color: string,
  classes: string[],
  minzoom: number,
  fade?: Json,
): LayerSpecification {
  return fillLayer(
    id,
    "landuse",
    color,
    { minzoom, filter: ["all", isPolygon, classIs(...classes)] },
    solid(fade),
  );
}

/**
 * The ground under the roads: residential areas from zoom 6, the land cover classes and parks under the green rule,
 * urban and railway areas from 10, then the water on top so lakes stay whole. Place areas (suburb, quarter) and the
 * protected areas of the `park` layer are never filled: they cover whole regions.
 */
export function landLayers(p: MapPalette): LayerSpecification[] {
  const g = p.ground;
  const parks: Json = ["match", ["get", "subclass"], PARK_SUBCLASSES, true, false];
  const scrub: Json = ["match", ["get", "subclass"], ["scrub", "heath"], true, false];
  return [
    ...(g.farmland === null ? [] : [cover("landcover_farmland", g.farmland, classIs("farmland"))]),
    fillLayer(
      "landuse_residential",
      "landuse",
      p.landTint,
      { maxzoom: 15, filter: ["all", isPolygon, classIs("residential")] },
      solid(RESIDENTIAL_FADE),
    ),
    cover("landcover_grass", g.grass, ["all", classIs("grass"), ["!", parks], ["!", scrub]]),
    cover("landcover_park", g.park, parks),
    cover("landcover_scrub", g.scrub, scrub),
    cover("landcover_wetland", g.wetland, classIs("wetland")),
    cover("landcover_sand", g.sand, classIs("sand")),
    cover("landcover_rock", g.rock, classIs("rock")),
    cover("landcover_wood", g.wood, classIs("wood")),
    use(
      "landuse_industrial",
      g.urban,
      ["industrial", "commercial", "retail", "garages", "quarry"],
      URBAN_FROM_ZOOM,
      URBAN_FADE,
    ),
    use("landuse_railway", g.railwayArea, ["railway"], URBAN_FROM_ZOOM, URBAN_FADE),
    use("landuse_cemetery", g.cemetery, ["cemetery"], 11, linearRamp(11, 0, 12, 1)),
    use("landuse_pitch", g.grass, ["pitch", "stadium", "playground"], 13, linearRamp(13, 0, 14, 1)),
    fillLayer(
      "water",
      "water",
      p.seaGround === null ? p.water : ["match", ["get", "class"], "ocean", p.seaGround, p.water],
      { filter: ["all", isPolygon, ["!=", ["get", "brunnel"], "tunnel"]] },
      { "fill-antialias": false },
    ),
  ];
}

function waterway(
  id: string,
  color: string,
  classes: string[],
  width: Json,
  minzoom?: number,
): LayerSpecification {
  return layer({
    id,
    type: "line",
    ...OMT,
    "source-layer": "waterway",
    ...(minzoom === undefined ? {} : { minzoom }),
    filter: ["all", isLine, classIs(...classes)],
    layout: { "line-cap": "round", "line-join": THIN_LINE_JOIN },
    paint: { "line-color": color, "line-width": width },
  });
}

export function detailLayers(p: MapPalette): LayerSpecification[] {
  return [
    waterway(
      "waterway_river",
      p.water,
      ["river", "canal"],
      zoomRamp(1.3, 8, 0.8, 12, 1.6, 16, 6, 20, 14),
    ),
    waterway(
      "waterway_stream",
      p.water,
      ["stream", "ditch", "drain"],
      zoomRamp(1.3, 13, 0.6, 16, 1.5, 20, 4),
      13,
    ),
    fillLayer(
      "building",
      "building",
      p.building,
      { minzoom: BUILDING_FROM_ZOOM, filter: isPolygon },
      {
        "fill-antialias": true,
        "fill-outline-color": p.buildingOutline,
        "fill-opacity": BUILDING_FADE,
      },
    ),
  ];
}

/**
 * Light roads are white inside a darker casing, Dark roads a step lighter than the land. Motorways and major roads
 * are thin cased lines from zoom 5 and 7; minor roads from 11 with their casing from 13; paths and tracks from 14.
 * Never yellow or orange: amber is the selection.
 */
export function roadLayers(p: MapPalette): LayerSpecification[] {
  const major = ["all", isLine, classIs("primary", "secondary", "tertiary", "trunk")];
  const motorway = ["all", isLine, ["==", ["get", "class"], "motorway"]];
  const minor = ["all", isLine, classIs("minor", "service")];
  const butt = { "line-cap": "butt", "line-join": "miter" };
  return [
    lineLayer(
      "highway_minor_casing",
      p.roadMinorCasing,
      zoomRamp(1.55, 13, 2.2, 16, 6, 20, 22),
      { minzoom: 13, filter: minor },
      butt,
    ),
    lineLayer(
      "highway_path",
      p.roadPath,
      zoomRamp(1.2, 14, 0.6, 20, 4),
      { minzoom: 14, filter: ["all", isLine, classIs("path", "track")] },
      undefined,
      { "line-dasharray": [2, 1.5] },
    ),
    lineLayer("highway_minor", p.roadMinor, zoomRamp(1.55, 11, 0.4, 13, 1.2, 16, 4.5, 20, 19), {
      minzoom: 11,
      filter: minor,
    }),
    lineLayer(
      "highway_major_casing",
      p.roadMajorCasing,
      zoomRamp(1.3, 7, 0.6, 10, 1.6, 13, 4.2, 16, 9, 20, 26),
      { minzoom: 7, filter: major },
      butt,
    ),
    lineLayer(
      "highway_major_inner",
      p.roadMajor,
      zoomRamp(1.3, 7, 0.3, 10, 1, 13, 3, 16, 7, 20, 22),
      { minzoom: 7, filter: major },
    ),
    lineLayer(
      "highway_motorway_casing",
      p.roadMotorwayCasing,
      zoomRamp(1.3, 5, 0.8, 8, 1.8, 12, 4.4, 16, 11, 20, 40),
      { minzoom: 5, filter: motorway },
      butt,
    ),
    lineLayer(
      "highway_motorway_inner",
      p.roadMotorway,
      zoomRamp(1.3, 5, 0.4, 8, 1.1, 12, 3.2, 16, 9, 20, 34),
      { minzoom: 5, filter: motorway },
    ),
  ];
}

const RELIEF_DASH_OPACITY = 0.4;
const RELIEF_BRIDGE_OPACITY = 0.5;
const RELIEF_TUNNEL_OPACITY = 0.4;
const RELIEF_TUNNEL_DASH = [2, 2];

/**
 * The bed under a track, as wide as its sleepers (about 2.4 m on the ground at 51 degrees north), from the zoom where
 * a track is wider than its drawn rail. Wider, it read as a road.
 */
const BED_MIN_ZOOM = 15.5;
const BED_WIDTH = zoomRamp(2, 15.5, 2.26, 20.5, 72.3);
const BED_OPACITY = linearRamp(15.5, 0, 16.5, 1);
/**
 * Seen close, a track is two rails a gauge apart (1.435 m: 1.9 px at zoom 16, 30.5 px at zoom 20), not one line
 * with dashes over it: the dashes of the map sign end at zoom 17, where the rails have taken over from the line.
 */
const RAILS_MIN_ZOOM = 16;
const DASH_MAX_ZOOM = 17;
const RAILS_GAP = zoomRamp(2, 16, 1.91, 21, 61.1);
const RAILS_WIDTH = linearRamp(16, 0.8, 20, 2);
const RAILS_OPACITY = linearRamp(16, 0, 17, 1);
const LINE_OPACITY = linearRamp(16, 1, 17.5, 0);

/**
 * Rails on the relief are darker and wider from zoom 11: the light rail token almost vanishes on
 * hillshade at pitch 50 and more, where a line is foreshortened. From the zoom where the deck line
 * exists a rail on a bridge is dimmed to half (the line under the trains runs above it, and a full
 * strength rail draped into the gorge reads as a second track; a short overpass has no deck line, and
 * at 30 % its rail read as a break); below it the bridge stays at full strength,
 * since nothing runs above it and a dim gap would show. A rail in a tunnel is faint and dashed (drawn over the ridge it would read as
 * a track climbing the mountain).
 */
export function railwayLayers(
  p: MapPalette,
  dashed: boolean,
  relief = false,
): LayerSpecification[] {
  const color = relief ? p.label : p.rail;
  const width = relief
    ? zoomRamp(1.3, 8, 0.8, 11, 1.4, 12, 1.8, 16, 3.2, 20, 7)
    : zoomRamp(1.3, 8, 0.6, 12, 1, 16, 3, 20, 7);
  const rail = ["all", isLine, ["==", ["get", "class"], "rail"]];
  const mainline = [...rail, ["!", ["has", "service"]]];
  const openTrack = [...mainline, ["match", ["get", "brunnel"], ["bridge", "tunnel"], false, true]];
  const onBridge = [...mainline, ["==", ["get", "brunnel"], "bridge"]];
  const inTunnel = [...mainline, ["==", ["get", "brunnel"], "tunnel"]];
  const service = ["all", isLine, ["all", ["==", ["get", "class"], "rail"], ["has", "service"]]];
  const transit = [
    "all",
    isLine,
    [
      "all",
      ["==", ["get", "class"], "transit"],
      ["match", ["get", "brunnel"], ["tunnel"], false, true],
    ],
  ];
  const joinOnly = { "line-join": THIN_LINE_JOIN };
  const bed = dashed && !relief;
  const layers = [
    ...(bed
      ? [
          lineLayer(
            "railway_bed",
            p.railBed,
            BED_WIDTH,
            {
              minzoom: BED_MIN_ZOOM,
              filter: ["all", isLine, classIs("rail"), ["!=", ["get", "brunnel"], "tunnel"]],
            },
            joinOnly,
            { "line-opacity": BED_OPACITY },
          ),
        ]
      : []),
    lineLayer("railway_transit", p.rail, 3, { minzoom: 16, filter: transit }, joinOnly),
    lineLayer("railway_minor", p.rail, 3, { minzoom: 16, filter: service }, joinOnly),
    lineLayer(
      "railway",
      color,
      width,
      { minzoom: 8, filter: relief ? openTrack : mainline },
      joinOnly,
      bed ? { "line-opacity": LINE_OPACITY } : {},
    ),
    ...(bed
      ? [
          lineLayer(
            "railway_rails",
            p.railClose,
            RAILS_WIDTH,
            { minzoom: RAILS_MIN_ZOOM, filter: mainline },
            { "line-join": THIN_LINE_JOIN, "line-cap": "butt" },
            { "line-gap-width": RAILS_GAP, "line-opacity": RAILS_OPACITY },
          ),
        ]
      : []),
  ];
  if (relief) {
    layers.push(
      lineLayer(
        "railway_bridge_overview",
        color,
        width,
        { minzoom: 8, maxzoom: DECK_MIN_ZOOM, filter: onBridge },
        joinOnly,
      ),
      lineLayer(
        "railway_bridge",
        color,
        width,
        { minzoom: DECK_MIN_ZOOM, filter: onBridge },
        joinOnly,
        { "line-opacity": RELIEF_BRIDGE_OPACITY },
      ),
      lineLayer("railway_tunnel", color, width, { minzoom: 8, filter: inTunnel }, joinOnly, {
        "line-opacity": RELIEF_TUNNEL_OPACITY,
        "line-dasharray": RELIEF_TUNNEL_DASH,
      }),
    );
  }
  if (dashed) {
    layers.push(
      lineLayer(
        "railway_dashline",
        p.land,
        1,
        { minzoom: 14, maxzoom: DASH_MAX_ZOOM, filter: relief ? openTrack : mainline },
        joinOnly,
        {
          "line-dasharray": [3, 3],
          "line-width": zoomRamp(1.3, 16, 2, 20, 6),
          "line-opacity": linearRamp(16, relief ? RELIEF_DASH_OPACITY : 1, DASH_MAX_ZOOM, 0),
        },
      ),
    );
  }
  return layers;
}

const NEIGHBOUR_LINE_WIDTH = linearRamp(3, 0.7, 8, 1, 12, 1.4);

export function boundaryLayers(p: MapPalette): LayerSpecification[] {
  const onLand: Json = ["!=", ["get", "maritime"], 1];
  const boundary = (
    id: string,
    color: string,
    filter: Json,
    width: Json,
    extra: Record<string, unknown>,
    dashed = false,
    opacity = 1,
  ) =>
    layer({
      id,
      type: "line",
      source: "openmaptiles",
      "source-layer": "boundary",
      filter,
      layout: { "line-cap": "round", "line-join": THIN_LINE_JOIN },
      paint: {
        "line-color": color,
        "line-width": width,
        "line-opacity": opacity,
        ...(dashed ? { "line-dasharray": [2, 2] } : {}),
      },
      ...extra,
    });
  return [
    boundary(
      "boundary_state",
      p.boundaryState,
      ["==", ["get", "admin_level"], 4],
      zoomRamp(1.3, 3, 1, 22, 15),
      {},
      true,
    ),
    boundary(
      "boundary_country_z0-4",
      p.boundaryCountry,
      ["all", ["==", ["get", "admin_level"], 2], ["!", ["has", "claimed_by"]], onLand],
      NEIGHBOUR_LINE_WIDTH,
      { maxzoom: 5 },
      false,
      p.neighbourLineOpacity,
    ),
    boundary(
      "boundary_country_z5-",
      p.boundaryCountry,
      ["all", ["==", ["get", "admin_level"], 2], onLand],
      NEIGHBOUR_LINE_WIDTH,
      { minzoom: 5 },
      false,
      p.neighbourLineOpacity,
    ),
  ];
}

export function lineLabelLayers(p: MapPalette, language: string): LayerSpecification[] {
  const halo = { "text-halo-color": p.halo, "text-halo-width": 1.2, "text-halo-blur": 0 };
  return [
    symbolLayer(
      "water_name",
      { ...OMT, sourceLayer: "water_name" },
      "name",
      isLine,
      {
        "symbol-placement": "line",
        "symbol-spacing": 500,
        "text-field": nameText(language),
        "text-rotation-alignment": "map",
        "text-size": 12,
      },
      { "text-color": p.labelWater, ...halo },
    ),
    symbolLayer(
      "highway_name_other",
      { ...OMT, sourceLayer: "transportation_name" },
      "name",
      ["all", ["!=", ["get", "class"], "motorway"], isLine],
      {
        "symbol-placement": "line",
        "symbol-spacing": 350,
        "text-field": nameText(language),
        "text-max-angle": 30,
        "text-pitch-alignment": "viewport",
        "text-rotation-alignment": "map",
        "text-size": 10,
      },
      { "text-color": p.label, ...halo },
    ),
    symbolLayer(
      "highway_name_motorway",
      { ...OMT, sourceLayer: "transportation_name" },
      undefined,
      ["all", isLine, ["==", ["get", "class"], "motorway"]],
      {
        "symbol-placement": "line",
        "symbol-spacing": 350,
        "text-field": routeRefText(),
        "text-pitch-alignment": "viewport",
        "text-rotation-alignment": "viewport",
        "text-size": 10,
      },
      { "text-color": p.label, "text-translate": [0, 2], ...halo },
    ),
  ];
}

/** Not a place whose name begins with one of `names`; nothing for no names. */
function notNamed(names: readonly string[]): Json[] {
  if (names.length === 0) return [];
  const name: Json = ["coalesce", ["get", "name"], ""];
  return [["!", ["any", ...names.map((begins): Json => ["==", ["index-of", begins, name], 0])]]];
}

/**
 * The names of places. `quiet` leaves out those that begin with one of the names given: a view that writes the
 * names of its own stops (the line view) asks for it, so no place is named twice on top of itself. `named` picks the
 * places a station label names already, which are left out for the same reason.
 */
export function placeLayers(
  p: MapPalette,
  language: string,
  quiet: readonly string[] = [],
  named: Json | null = null,
): LayerSpecification[] {
  const halo = { "text-halo-color": p.halo, "text-halo-width": 1.6, "text-halo-blur": 0 };
  const isClass = (name: string): Json => ["==", ["get", "class"], name];
  const unnamed = [...notNamed(quiet), ...(named === null ? [] : [["!", named]])];
  const place = (
    id: string,
    classes: Json,
    size: number,
    maxzoom: number,
    color: string,
    extraFilter: Json[] = [],
  ) =>
    symbolLayer(
      id,
      { ...OMT, sourceLayer: "place" },
      "name",
      ["all", isPoint, classes, ...extraFilter, ...unnamed],
      { "text-field": nameText(language), "text-size": size, "text-anchor": "center" },
      { "text-color": color, ...halo },
      { maxzoom },
    );
  return [
    place("place_other", classIs("hamlet", "isolated_dwelling", "neighbourhood"), 11, 14, p.label),
    place("place_suburb", isClass("suburb"), 11, 15, p.label),
    place("place_village", isClass("village"), 11, 14, p.label),
    place("place_town", isClass("town"), 11.5, 15, p.label),
    place("place_city", isClass("city"), 13, 14, p.labelCity, [[">", ["get", "rank"], 3]]),
    place("place_city_large", isClass("city"), 15, 12, p.labelCity, [["<=", ["get", "rank"], 3]]),
  ];
}

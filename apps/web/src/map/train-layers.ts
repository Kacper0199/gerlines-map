import type { Layer } from "@deck.gl/core";
import { IconLayer, PathLayer, ScatterplotLayer } from "@deck.gl/layers";
import { type FrameGroup, POSITION_STRIDE, type SelectedFrame } from "../motion/frame.ts";
import { colorValue, hexToRgb, type ThemeName } from "../theme/tokens.ts";
import { CHEVRON_ICONS } from "./chevron-atlas.ts";
import { SCREEN_SIZED, TRACK_ALIGNED } from "./mark-shape.ts";
import type { SplitRoute } from "./route-split.ts";
import { pointAhead } from "./selection-ground.ts";
import { TRAIN_ANCHOR_LAYER_ID } from "./style/build-style.ts";
import type { DeckPath } from "./terrain/bridge-deck.ts";

const CROSSFADE_FROM_ZOOM = 9.5;
const CROSSFADE_SPAN = 1;
const SEPARATION_STROKE_PX = 0.8;
const HOLLOW_STROKE_PX = 2;
/**
 * On the light map every train mark sits in a white ring (decision B14): over the mint woods and cyan water of L1
 * the RE blue and the delay colours fall to 2.4 to 2.9:1, against white they keep 3.9:1 or more.
 */
export const LIGHT_RING_PX = 1.5;
export const LIGHT_RING_RGB: readonly [number, number, number] = [255, 255, 255];
/**
 * A white chevron this many pixels larger than the train's own, under it, whatever the train's size: the chevron's
 * edges lie 10.7 to 12.4 of its 64 atlas units from the anchor, so 8 px more size gives a ring of about 1.4 to 1.6 px.
 */
export const LIGHT_RING_CHEVRON_EXTRA_PX = 8;
const ringCopies = new WeakMap<Uint8Array, Uint8Array>();

/** The ring colour with each train's own alpha, so a fading or foreign train fades with its ring. */
export function ringColors(source: Uint8Array): Uint8Array {
  const held = ringCopies.get(source);
  if (held) {
    return held;
  }
  const ring = new Uint8Array(source.length);
  for (let at = 0; at < source.length; at += 4) {
    ring[at] = LIGHT_RING_RGB[0];
    ring[at + 1] = LIGHT_RING_RGB[1];
    ring[at + 2] = LIGHT_RING_RGB[2];
    ring[at + 3] = source[at + 3] as number;
  }
  ringCopies.set(source, ring);
  return ring;
}

const ringSizeCopies = new WeakMap<Float32Array, { scale: number; sizes: Float32Array }>();

/**
 * Sizes of the white chevrons for a chevron scale: each train's own size plus the ring's extra pixels, so the ring is
 * the same width whatever the train's size (the sizes multiply the scale).
 */
export function ringSizes(sizes: Float32Array, scale: number): Float32Array {
  const held = ringSizeCopies.get(sizes);
  if (held && held.scale === scale) {
    return held.sizes;
  }
  const extra = LIGHT_RING_CHEVRON_EXTRA_PX / scale;
  const ring = sizes.map((size) => size + extra);
  ringSizeCopies.set(sizes, { scale, sizes: ring });
  return ring;
}

export interface TrainLayerInput {
  readonly groups: readonly FrameGroup[];
  /**
   * The ids of the trains of each group, as last sent for it. Each pickable layer keeps the list it was built with,
   * so a click is read against the trains that layer draws, not against a list that arrived after it.
   */
  readonly ids?: readonly (readonly string[] | undefined)[];
  readonly selected: SelectedFrame | null;
  readonly route: SplitRoute | undefined;
  readonly zoom: number;
  readonly theme: ThemeName;
  readonly iconAtlas: HTMLCanvasElement | undefined;
  /**
   * How far the selected train is drawn as cars (0 when it is not): its mark then leaves the place of the cars for
   * the track ahead of the nose.
   */
  readonly carFade?: number;
  /** 3D terrain is on: the selection is drawn over the relief, never hidden by a ridge or a coarse mesh. */
  readonly terrain?: boolean;
  /**
   * The map is tilted: paths and markers drawn at the same height would fight over the depth buffer
   * (the route shows as dashes), so the selection ignores depth and the chevrons write none, as on the relief.
   */
  readonly pitched?: boolean;
  /**
   * Stretches of track that run high above the relief (viaducts), as longitude, latitude and height
   * triples. The same array is passed again while the stretches do not change, so nothing rebuilds.
   */
  readonly deck?: readonly DeckPath[];
  /** The share of their opacity the dots show at while the first frame fades in; 1 when left out. */
  readonly fade?: number;
  /** Layers drawn under the selected route, such as the followed train's own track. */
  readonly routeUnder?: readonly Layer[];
  /** Layers drawn over the selected route and under the trains, such as the segment profile. */
  readonly routeExtras?: readonly Layer[];
}

/** Share of a chevron's opacity left where a ridge, a tunnel mountain or a building stands in front of it. */
export const GHOST_OPACITY = 0.4;
const BEHIND = { depthCompare: "greater", depthWriteEnabled: false } as const;
/**
 * Chevrons test against the relief and the buildings but leave their own depth out of the buffer,
 * so a ghost is judged against what really stands in front of a train, not against another chevron.
 */
const NO_DEPTH_WRITE = { depthWriteEnabled: false } as const;
const OVER_RELIEF = { depthCompare: "always", depthWriteEnabled: false } as const;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function interpolate(zoom: number, stops: readonly (readonly [number, number])[]): number {
  const first = stops[0] as readonly [number, number];
  const last = stops[stops.length - 1] as readonly [number, number];
  if (zoom <= first[0]) {
    return first[1];
  }
  if (zoom >= last[0]) {
    return last[1];
  }
  for (let i = 1; i < stops.length; i++) {
    const [z1, v1] = stops[i] as readonly [number, number];
    const [z0, v0] = stops[i - 1] as readonly [number, number];
    if (zoom <= z1) {
      return v0 + ((zoom - z0) / (z1 - z0)) * (v1 - v0);
    }
  }
  return last[1];
}

export function chevronOpacity(zoom: number): number {
  return clamp01((zoom - CROSSFADE_FROM_ZOOM) / CROSSFADE_SPAN);
}

export function dotOpacity(zoom: number): number {
  return 1 - chevronOpacity(zoom);
}

export function dotRadiusPixels(zoom: number): number {
  return interpolate(zoom, [
    [4, 2.5],
    [8, 3.6],
    [11, 5],
  ]);
}

export function chevronPixels(zoom: number): number {
  return interpolate(zoom, [
    [9.5, 13],
    [13, 24],
    [17, 34],
  ]);
}

function rgba(hex: string, alpha = 255): [number, number, number, number] {
  const [r, g, b] = hexToRgb(hex);
  return [r, g, b, alpha];
}

/** The ids of the trains a pickable layer draws, in the order it draws them, as its data holds them. */
export function drawnIds(layer: { readonly props?: unknown } | null | undefined): Ids {
  return ((layer?.props as { data?: { ids?: Ids } } | undefined)?.data?.ids ?? undefined) as Ids;
}

type Ids = readonly string[] | undefined;

/**
 * The opacity (0 to 255) a pickable train layer draws its `index`th train with, from the colours it was built with:
 * a train drawn at 0 is still in the picking buffer, so a pick on it must not count. Undefined for another layer.
 */
export function drawnAlpha(
  layer: { readonly id?: string; readonly props?: unknown } | null | undefined,
  index: number,
): number | undefined {
  if (!/^trains-(dots|chevrons)(-night)?$/.test(layer?.id ?? "")) return undefined;
  const attributes = (
    layer?.props as
      | { data?: { attributes?: Record<string, { value?: ArrayLike<number> } | undefined> } }
      | undefined
  )?.data?.attributes;
  const colours = attributes?.getFillColor?.value ?? attributes?.getColor?.value;
  return colours === undefined || index < 0 ? undefined : colours[4 * index + 3];
}

function binary(
  group: FrameGroup,
  extra: Record<string, unknown>,
  ids?: Ids,
): Record<string, unknown> {
  return {
    length: group.count,
    ...(ids ? { ids } : {}),
    attributes: {
      getPosition: { value: group.positions, size: POSITION_STRIDE },
      ...extra,
    },
  };
}

/**
 * A dot is the train colour in a thin land-coloured separation stroke, a night train a hollow ring in its colour.
 * On the light map the dot's stroke becomes the white ring and the hollow ring is filled white.
 *
 * A dot faces the screen at a bounded size and neither reads nor writes depth. Lying on the ground it was squeezed
 * under a pixel by a tilt and flickered with every step of a train; written into the depth buffer it cut into the
 * chevrons beside it, and tested against the relief it came and went as the mesh changed its detail.
 */
function dotLayer(group: FrameGroup, zoom: number, ringed: boolean, fade: number, ids: Ids): Layer {
  const opacity = dotOpacity(zoom) * fade;
  const fill = ringed && group.hollow ? ringColors(group.fillColors) : group.fillColors;
  const line = ringed && !group.hollow ? ringColors(group.lineColors) : group.lineColors;
  const width = group.hollow ? HOLLOW_STROKE_PX : ringed ? LIGHT_RING_PX : SEPARATION_STROKE_PX;
  return new ScatterplotLayer({
    id: group.hollow ? "trains-dots-night" : "trains-dots",
    data: binary(
      group,
      {
        getRadius: { value: group.sizes, size: 1 },
        getFillColor: { value: fill, size: 4, normalized: true },
        getLineColor: { value: line, size: 4, normalized: true },
      },
      ids,
    ) as never,
    radiusUnits: "pixels",
    radiusScale: dotRadiusPixels(zoom),
    stroked: true,
    lineWidthUnits: "pixels",
    getLineWidth: width,
    billboard: true,
    extensions: SCREEN_SIZED,
    parameters: OVER_RELIEF,
    opacity,
    visible: opacity > 0 && group.count > 0,
    pickable: true,
    beforeId: TRAIN_ANCHOR_LAYER_ID,
  });
}

function chevronData(group: FrameGroup, ids: Ids): never {
  return binary(
    group,
    {
      getTrackAngle: { value: group.iconAngles, size: 1 },
      getSize: { value: group.sizes, size: 1 },
      getColor: {
        value: group.hollow ? group.lineColors : group.fillColors,
        size: 4,
        normalized: true,
      },
    },
    ids,
  ) as never;
}

interface ChevronOptions {
  readonly ghost?: boolean;
  readonly terrain?: boolean;
}

function chevronLayer(
  group: FrameGroup,
  data: never,
  zoom: number,
  atlas: HTMLCanvasElement | undefined,
  { ghost = false, terrain = false }: ChevronOptions = {},
): Layer {
  const opacity = chevronOpacity(zoom) * (ghost ? GHOST_OPACITY : 1);
  const base = group.hollow ? "trains-chevrons-night" : "trains-chevrons";
  const parameters = ghost ? BEHIND : terrain ? NO_DEPTH_WRITE : undefined;
  return new IconLayer({
    id: ghost ? `${base}-ghost` : base,
    data,
    iconAtlas: atlas as never,
    iconMapping: CHEVRON_ICONS,
    getIcon: (group.hollow ? "chevron-hollow" : "chevron") as never,
    sizeUnits: "pixels",
    sizeScale: chevronPixels(zoom),
    extensions: TRACK_ALIGNED,
    opacity,
    visible: opacity > 0 && group.count > 0,
    pickable: !ghost,
    ...(parameters ? { parameters } : {}),
    beforeId: TRAIN_ANCHOR_LAYER_ID,
  });
}

/** The white chevron under each train's chevron on the light map; it has the train's alpha and is not pickable. */
function chevronRingLayer(
  group: FrameGroup,
  zoom: number,
  atlas: HTMLCanvasElement | undefined,
  terrain: boolean,
): Layer {
  const opacity = chevronOpacity(zoom);
  const colors = group.hollow ? group.lineColors : group.fillColors;
  const scale = chevronPixels(zoom);
  return new IconLayer({
    id: group.hollow ? "trains-chevrons-night-ring" : "trains-chevrons-ring",
    data: binary(group, {
      getTrackAngle: { value: group.iconAngles, size: 1 },
      getSize: { value: ringSizes(group.sizes, scale), size: 1 },
      getColor: { value: ringColors(colors), size: 4, normalized: true },
    }) as never,
    iconAtlas: atlas as never,
    iconMapping: CHEVRON_ICONS,
    getIcon: "chevron" as never,
    sizeUnits: "pixels",
    sizeScale: scale,
    extensions: TRACK_ALIGNED,
    opacity,
    visible: opacity > 0 && group.count > 0,
    pickable: false,
    ...(terrain ? { parameters: NO_DEPTH_WRITE } : {}),
    beforeId: TRAIN_ANCHOR_LAYER_ID,
  });
}

function routeLayers(route: SplitRoute, theme: ThemeName, depthFree: boolean): Layer[] {
  const path = (
    id: string,
    points: Float32Array,
    color: [number, number, number, number],
    width: number,
  ) =>
    new PathLayer({
      id,
      data: [{ path: points }],
      positionFormat: "XYZ",
      getPath: (d: { path: Float32Array }) => d.path as never,
      getColor: color,
      getWidth: width,
      widthUnits: "pixels",
      capRounded: true,
      jointRounded: true,
      ...(depthFree ? { parameters: OVER_RELIEF } : {}),
      beforeId: TRAIN_ANCHOR_LAYER_ID,
    });
  return [
    path("selected-route-casing", route.ahead, rgba(colorValue("on-primary", theme), 217), 8),
    path("selected-route-past", route.passed, rgba(colorValue("ink", theme), 115), 3),
    path("selected-route-ahead", route.ahead, rgba(colorValue("primary", theme)), 4),
  ];
}

const DECK_WIDTH_STOPS = [
  [12, 1.8],
  [16, 3.2],
] as const;
const DECK_CASING_EXTRA_PX = 2.5;

function deckLayers(data: readonly DeckPath[], zoom: number, theme: ThemeName): Layer[] {
  const width = interpolate(zoom, DECK_WIDTH_STOPS);
  const path = (id: string, color: [number, number, number, number], pixels: number) =>
    new PathLayer({
      id,
      data,
      positionFormat: "XYZ",
      getPath: (d: { path: Float32Array }) => d.path as never,
      getColor: color,
      getWidth: pixels,
      widthUnits: "pixels",
      capRounded: true,
      jointRounded: true,
      pickable: false,
      parameters: { depthWriteEnabled: false },
      beforeId: TRAIN_ANCHOR_LAYER_ID,
    });
  return [
    path("deck-casing", rgba(colorValue("map-land", theme), 217), width + DECK_CASING_EXTRA_PX),
    path("deck-line", rgba(colorValue("map-label", theme)), width),
  ];
}

/** The size of the selected train's mark while its cars are drawn. */
export const AHEAD_MARK_PX = 26;
/**
 * From the place a train is drawn at, its head, to clear of its nose, also from a camera behind the train that looks
 * down over a roof of about 4.3 m at the steepest tilt.
 */
export const NOSE_AHEAD_M = 8;
const EARTH_CIRCUMFERENCE_M = 40_075_016.686;

/**
 * Where the selected train's mark is drawn and how large. A train drawn as its chevron carries the mark on itself.
 * Once its cars are drawn the mark would cover them and used to fade away, which left a selected train without any
 * sign of the selection; now it lies on the track ahead, half its own length clear of the nose, where the route
 * ahead begins, so nothing in the selection colour lies on, under or behind the train.
 */
function selectedMark(
  selected: SelectedFrame,
  route: SplitRoute | undefined,
  zoom: number,
  carFade: number,
): { position: [number, number, number]; pixels: number } {
  const chevron = chevronPixels(zoom) * 1.3;
  if (carFade <= 0) return { position: [selected.lon, selected.lat, selected.z], pixels: chevron };
  const pixels = chevron + (AHEAD_MARK_PX - chevron) * carFade;
  const metresPerPixel =
    (EARTH_CIRCUMFERENCE_M * Math.cos((selected.lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  const ahead = (NOSE_AHEAD_M + (pixels / 2) * metresPerPixel) * carFade;
  const at = pointAhead(route?.ahead, ahead, selected);
  return { position: [at.lon, at.lat, selected.z], pixels };
}

/**
 * The marker of the selected train has no `beforeId`, so it draws on top of the map's own layers,
 * place labels included: a label never hides the one train the user chose. Every other train layer
 * stays under the labels.
 */
function selectedMarkers(
  selected: SelectedFrame,
  route: SplitRoute | undefined,
  zoom: number,
  theme: ThemeName,
  atlas: HTMLCanvasElement | undefined,
  carFade: number,
  depthFree: boolean,
): Layer[] {
  const mark = selectedMark(selected, route, zoom, carFade);
  const overRelief = depthFree || carFade > 0 ? { parameters: OVER_RELIEF } : {};
  const facing = { billboard: true, extensions: SCREEN_SIZED, parameters: OVER_RELIEF };
  const ring = rgba(colorValue("on-primary", theme));
  const amber = rgba(colorValue("primary", theme));
  const datum = [{ position: [selected.lon, selected.lat, selected.z], angle: -selected.bearing }];
  const markDatum = [{ position: mark.position, angle: -selected.bearing }];
  const dotVisible = dotOpacity(zoom) > 0;
  const chevronVisible = chevronOpacity(zoom) > 0;
  const marker = (id: string, color: [number, number, number, number], pixels: number) =>
    new IconLayer({
      id,
      data: markDatum,
      iconAtlas: atlas as never,
      iconMapping: CHEVRON_ICONS,
      getIcon: "chevron" as never,
      getPosition: (d: (typeof datum)[number]) => d.position as [number, number, number],
      getTrackAngle: (d: (typeof datum)[number]) => d.angle,
      getColor: color,
      sizeUnits: "pixels",
      sizeScale: pixels,
      extensions: TRACK_ALIGNED,
      visible: chevronVisible,
      updateTriggers: { getPosition: mark.position, getTrackAngle: selected.bearing },
      ...overRelief,
    });
  const chevron = mark.pixels;
  return [
    new ScatterplotLayer({
      id: "selected-halo",
      data: datum,
      getPosition: (d: (typeof datum)[number]) => d.position as [number, number, number],
      stroked: true,
      filled: false,
      getLineColor: amber,
      lineWidthUnits: "pixels",
      getLineWidth: 2.5,
      radiusUnits: "pixels",
      getRadius: interpolate(zoom, [
        [4, 9],
        [13, 17],
      ]),
      visible: dotVisible,
      ...facing,
    }),
    new ScatterplotLayer({
      id: "selected-dot",
      data: datum,
      getPosition: (d: (typeof datum)[number]) => d.position as [number, number, number],
      getFillColor: amber,
      getLineColor: ring,
      stroked: true,
      lineWidthUnits: "pixels",
      getLineWidth: 1.5,
      radiusUnits: "pixels",
      getRadius: interpolate(zoom, [
        [4, 4.5],
        [11, 7],
      ]),
      visible: dotVisible,
      ...facing,
    }),
    marker("selected-chevron-ring", ring, chevron + 6),
    marker("selected-chevron", amber, chevron),
  ];
}

export function buildTrainLayers(input: TrainLayerInput): Layer[] {
  const { groups, selected, route, zoom, theme, iconAtlas, carFade = 0, terrain = false } = input;
  const depthFree = terrain || input.pitched === true;
  const layers: Layer[] = [];
  if (terrain && input.deck && input.deck.length > 0) {
    layers.push(...deckLayers(input.deck, zoom, theme));
  }
  if (selected && route) {
    if (input.routeUnder) layers.push(...input.routeUnder);
    layers.push(...routeLayers(route, theme, depthFree));
    if (input.routeExtras) layers.push(...input.routeExtras);
  }
  const ringed = theme === "light";
  for (const [at, group] of groups.entries()) {
    layers.push(dotLayer(group, zoom, ringed, input.fade ?? 1, input.ids?.[at]));
  }
  const data = groups.map((group, at) => chevronData(group, input.ids?.[at]));
  groups.forEach((group, i) => {
    if (ringed) {
      layers.push(chevronRingLayer(group, zoom, iconAtlas, depthFree));
    }
    layers.push(chevronLayer(group, data[i] as never, zoom, iconAtlas, { terrain: depthFree }));
  });
  if (terrain) {
    groups.forEach((group, i) => {
      layers.push(chevronLayer(group, data[i] as never, zoom, iconAtlas, { ghost: true }));
    });
  }
  if (selected) {
    layers.push(...selectedMarkers(selected, route, zoom, theme, iconAtlas, carFade, depthFree));
  }
  return layers;
}

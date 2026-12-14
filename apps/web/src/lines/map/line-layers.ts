import type { Layer, PickingInfo } from "@deck.gl/core";
import { PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from "@deck.gl/layers";
import type { GuestLayers } from "../../map/train-map.ts";
import { wholeDelayMinutes } from "../../modes/delay.ts";
import { dashPieces } from "../../profile/geometry.ts";
import { MISSING_COLOUR, profileColour } from "../../profile/scale.ts";
import { colorValue, hexToRgb, type ThemeName } from "../../theme/tokens.ts";
import type { RunTone } from "../marey.ts";
import type { LineHover } from "../store.ts";
import {
  type LineScene,
  NAME_DROP_PX,
  type NamedStop,
  type PlacedTrain,
  RUN_CHIP_LIFT_PX,
  type SceneGap,
  type SceneStop,
  type SceneWall,
  type Xyz,
} from "./line-scene.ts";
import { WallLiftExtension, type WallLiftProps } from "./wall-lift.ts";

/** How tall a full wall stands on screen, whatever the zoom. */
export const WALL_PX = 120;
/** On a screen taller than 900 px the walls grow with it, up to 1.6 times, so they keep their weight in the view. */
export function wallPxFor(viewportHeight: number): number {
  return Math.round(WALL_PX * Math.max(1, Math.min(1.6, viewportHeight / 900)));
}

const WALL_SHARE_OF_LINE = 0.15;
const WALL_MIN_PX = 10;
/** The walls are an accent over the ribbon of the track, never a block: a full wall stands at most this high. */
export const WALL_MAX_PX = 48;
/** A section shorter than this on screen keeps its ribbon and leaves its wall out. */
export const WALL_MIN_SECTION_PX = 24;

/** A full wall at about 15 % of the line's length on screen, from 10 to 48 px and never over the cap. */
export function lineWallPx(lineLengthPx: number, capPx: number): number {
  const most = Math.min(capPx, WALL_MAX_PX);
  return Math.round(
    Math.max(Math.min(WALL_MIN_PX, most), Math.min(most, lineLengthPx * WALL_SHARE_OF_LINE)),
  );
}

/** The length of a line on screen along its stops. */
export function screenLength(
  positions: readonly (readonly [number, number])[],
  project: (position: readonly [number, number]) => { readonly x: number; readonly y: number },
): number {
  let total = 0;
  let last: { x: number; y: number } | null = null;
  for (const position of positions) {
    const at = project(position);
    if (last) total += Math.hypot(at.x - last.x, at.y - last.y);
    last = at;
  }
  return total;
}

/** Screen room the camera keeps free above the line: the full wall and the label of a run on top of it. */
export function bandRoomPx(viewportHeight: number): number {
  return Math.min(wallPxFor(viewportHeight), WALL_MAX_PX) + 36;
}

const SKELETON_TRACK_PX = 6;
/**
 * The alpha of one face of a wall so that the faces seen one through the other add up to `share`: a fill set to the share
 * itself reads far denser
 */
/** Measured on the map: a wall shows its two long faces and its lit top over the ground, three layers of fill. */
const SEEN_LAYERS = 3;

export function faceAlpha(share: number): number {
  return Math.round(255 * (1 - (1 - share) ** (1 / SEEN_LAYERS)));
}

/** Wall fills stay faint, the top line carries the value: 22 % in light, 28 % in dark. */
const WALL_ALPHA: Readonly<Record<ThemeName, number>> = {
  light: faceAlpha(0.22),
  dark: faceAlpha(0.28),
};
const WALL_HOVER_ALPHA: Readonly<Record<ThemeName, number>> = {
  light: faceAlpha(0.4),
  dark: faceAlpha(0.45),
};
/** The track as a ribbon in the tone of its section, on a casing one pixel wider each side. */
const RIBBON_PX = 6;
const RIBBON_LIT_PX = 8;
const CASING_PX = RIBBON_PX + 2;
/** The map around the line steps back under a veil of the land colour, so the bands carry the view. */
const VEIL_ALPHA: Readonly<Record<ThemeName, number>> = { dark: 120, light: 110 };
/** The ring of a run: large on a line with few runs under way, smaller where many share the track. */
export function ringPx(runs: number): number {
  if (runs > 24) return 6;
  return runs > 12 ? 7.5 : 9.5;
}

const DASH_PX = 10;
const GAP_PX = 8;
const NO_DEPTH_WRITE = { depthWriteEnabled: false } as const;
const ON_TOP = { depthCompare: "always", depthWriteEnabled: false } as const;
const WALL_LIFT = [new WallLiftExtension()];
const WALL_MATERIAL: {
  ambient: number;
  diffuse: number;
  shininess: number;
  specularColor: [number, number, number];
} = { ambient: 0.8, diffuse: 0.4, shininess: 1, specularColor: [0, 0, 0] };
const RING_TOKENS = {
  ok: "delay-ok",
  minor: "delay-minor",
  major: "delay-major",
  severe: "delay-severe",
} as const satisfies Record<RunTone, string>;

type Rgba = [number, number, number, number];

export interface LineLayerInput {
  readonly scene: LineScene;
  readonly trains: readonly PlacedTrain[];
  /** The stops whose names fit on screen now, each with the sideways shift that keeps its chip on the free map. */
  readonly named: readonly NamedStop[];
  /** The figures are still on their way: the track stands as a broad skeleton where the walls will rise. */
  readonly loading?: boolean;
  /** The sections long enough on screen to stand a wall; every wall when left out. */
  readonly shownWalls?: ReadonlySet<number>;
  /** The runs whose delay chip is clear on screen now; every run when left out. */
  readonly chips?: readonly string[];
  readonly theme: ThemeName;
  readonly hover: LineHover;
  /** Metres a full wall is tall at the camera's zoom and pitch. */
  readonly wallM: number;
  /** Ground metres one screen pixel covers, for the dashes of sections without figures. */
  readonly metresPerPx: number;
  readonly onHover: (hover: LineHover) => void;
  readonly onPickRun: (id: string) => void;
}

function rgba(hex: string, alpha: number): Rgba {
  const [r, g, b] = hexToRgb(hex);
  return [r, g, b, alpha];
}

/** Scales the heights, which the scene keeps as shares of a full wall, to metres. */
function heightMatrix(wallM: number): Float64Array {
  return Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, wallM, 0, 0, 0, 0, 1);
}

function flatOf(path: readonly Xyz[]): Float32Array {
  const xyz = new Float32Array(path.length * 3);
  path.forEach(([lon, lat, z], i) => {
    xyz[3 * i] = lon;
    xyz[3 * i + 1] = lat;
    xyz[3 * i + 2] = z;
  });
  return xyz;
}

/** The dashed track of every section without figures; rebuilt only when the zoom moves to another quarter step. */
class GapDashes {
  private scene: LineScene | undefined;
  private bucket = Number.NaN;
  private pieces: { index: number; path: Float32Array }[] = [];

  of(scene: LineScene, metresPerPx: number): { index: number; path: Float32Array }[] {
    const bucket = Math.round(Math.log2(metresPerPx) * 4);
    if (scene === this.scene && bucket === this.bucket) return this.pieces;
    const perPx = 2 ** (bucket / 4);
    this.scene = scene;
    this.bucket = bucket;
    this.pieces = scene.gaps.flatMap((gap: SceneGap) =>
      dashPieces(flatOf(gap.foot), DASH_PX * perPx, GAP_PX * perPx).map((path) => ({
        index: gap.index,
        path,
      })),
    );
    return this.pieces;
  }
}

/** What stands beside the mark of a run: its delay when it is late, its name and delay while it is pointed at. */
export function runLabel(train: PlacedTrain, hovered: boolean): string {
  const minutes = train.delayS === null ? null : wholeDelayMinutes(train.delayS);
  const delay = minutes === null ? "" : minutes > 0 ? `+${minutes}` : `${minutes}`;
  if (hovered) return delay === "" ? train.title : `${train.title} ${delay}`;
  return train.tone === null || train.tone === "ok" ? "" : delay;
}

/** A layer without data is left out: an extruded polygon layer with nothing in it draws with a negative count. */
function hasData(layer: Layer): boolean {
  const { data } = layer.props as { data?: unknown };
  return !Array.isArray(data) || data.length > 0;
}

/**
 * What the layers draw of a scene, as the arrays deck.gl is handed. They are built once per scene: deck compares its
 * data by identity, and a new array on every camera frame would have every wall and path of a long line tessellated
 * again sixty times a second.
 */
interface SceneData {
  readonly veil: { ring: Xyz[] }[];
  readonly track: { path: Xyz[] }[];
  readonly bareTrack: { path: Xyz[] }[];
  readonly raised: SceneWall[];
  readonly feet: SceneWall[];
  readonly stops: SceneStop[];
}

function sceneDataOf(scene: LineScene): SceneData {
  const track = [{ path: scene.line }];
  const raised = scene.walls.filter((wall) => wall.height > 0);
  return {
    veil: [{ ring: scene.veil as Xyz[] }],
    track,
    bareTrack: scene.walls.length + scene.gaps.length === 0 ? track : [],
    raised,
    feet: scene.walls as SceneWall[],
    stops: scene.stops as SceneStop[],
  };
}

export class LineLayers {
  private readonly dashes = new GapDashes();
  private held: { scene: LineScene; data: SceneData } | undefined;
  private labels: {
    trains: readonly PlacedTrain[];
    run: string | null;
    chips: readonly string[] | undefined;
    list: PlacedTrain[];
  } = { trains: [], run: null, chips: undefined, list: [] };

  build(input: LineLayerInput): GuestLayers {
    return { under: this.under(input).filter(hasData), over: this.over(input).filter(hasData) };
  }

  private walls: {
    source: readonly SceneWall[];
    shown: ReadonlySet<number> | undefined;
    list: SceneWall[];
  } = { source: [], shown: undefined, list: [] };

  /** The walls long enough on screen to stand: the same array until the walls or the set change. */
  private shown(walls: SceneWall[], shown: ReadonlySet<number> | undefined): SceneWall[] {
    if (shown === undefined) return walls;
    if (this.walls.source !== walls || this.walls.shown !== shown) {
      this.walls = { source: walls, shown, list: walls.filter((wall) => shown.has(wall.index)) };
    }
    return this.walls.list;
  }

  private dataOf(scene: LineScene): SceneData {
    if (this.held?.scene !== scene) this.held = { scene, data: sceneDataOf(scene) };
    return this.held.data;
  }

  /** The runs that carry a label: the same array until the runs or the run pointed at change. */
  private labelled(
    trains: readonly PlacedTrain[],
    run: string | null,
    chips: readonly string[] | undefined,
  ): PlacedTrain[] {
    if (this.labels.trains !== trains || this.labels.run !== run || this.labels.chips !== chips) {
      const clear = chips === undefined ? null : new Set(chips);
      const list = trains.filter(
        (train) =>
          runLabel(train, train.id === run) !== "" && (clear === null || clear.has(train.id)),
      );
      this.labels = { trains, run, chips, list };
    }
    return this.labels.list;
  }

  private under(input: LineLayerInput): Layer[] {
    const { scene, theme, hover, wallM } = input;
    const tone = (wall: SceneWall, alpha: number) => rgba(profileColour(wall.tone, theme), alpha);
    const fill = (wall: SceneWall, alpha: number) => rgba(profileColour(wall.tone, "light"), alpha);
    const lit = (wall: SceneWall) => wall.index === hover.section;
    const hoverKey = [hover.section, theme];
    const matrix = heightMatrix(wallM);
    const parameters = scene.relief ? ON_TOP : NO_DEPTH_WRITE;
    const raisedBy = (getWallShare: (wall: SceneWall) => number): object => {
      const lift: WallLiftProps<SceneWall> = { getWallShare, wallM };
      return scene.relief ? { extensions: WALL_LIFT, ...lift } : { modelMatrix: matrix };
    };
    const data = this.dataOf(scene);
    const sectionHover = (info: PickingInfo<SceneWall>): boolean => {
      input.onHover({ section: info.object?.index ?? null, run: null });
      return false;
    };
    return [
      new SolidPolygonLayer<{ ring: Xyz[] }>({
        id: "line-veil",
        data: data.veil,
        getPolygon: (d) => d.ring,
        getFillColor: rgba(colorValue("map-land", theme), VEIL_ALPHA[theme]),
        parameters,
        updateTriggers: { getFillColor: theme },
      }),
      new PathLayer<{ path: Xyz[] }>({
        id: "line-casing",
        data: data.track,
        getPath: (d) => d.path,
        getColor: rgba(colorValue("surface", theme), 230),
        getWidth: CASING_PX,
        widthUnits: "pixels",
        capRounded: true,
        jointRounded: true,
        parameters,
        updateTriggers: { getColor: theme },
      }),
      new PathLayer<{ path: Xyz[] }>({
        id: "line-track",
        data: data.bareTrack,
        getPath: (d) => d.path,
        getColor: rgba(colorValue("ink-muted", theme), input.loading ? 110 : 255),
        getWidth: input.loading ? SKELETON_TRACK_PX : 1.5,
        widthUnits: "pixels",
        capRounded: true,
        parameters,
        updateTriggers: { getColor: [theme, input.loading] },
      }),
      new SolidPolygonLayer<SceneWall>({
        id: "line-wall",
        data: this.shown(data.raised, input.shownWalls),
        getPolygon: (wall) => wall.ring,
        extruded: true,
        getElevation: (wall) => wall.height,
        elevationScale: wallM,
        getFillColor: (wall) => fill(wall, lit(wall) ? WALL_HOVER_ALPHA[theme] : WALL_ALPHA[theme]),
        material: WALL_MATERIAL,
        pickable: true,
        onHover: sectionHover,
        onClick: () => true,
        parameters,
        updateTriggers: { getFillColor: hoverKey },
      }),
      new PathLayer<{ index: number; path: Float32Array }>({
        id: "line-gap",
        data: this.dashes.of(scene, input.metresPerPx),
        getPath: (d) => d.path,
        positionFormat: "XYZ",
        getColor: rgba(MISSING_COLOUR[theme], 255),
        getWidth: 3,
        widthUnits: "pixels",
        parameters,
        updateTriggers: { getColor: theme },
      }),
      new PathLayer<SceneWall>({
        id: "line-foot",
        data: data.feet,
        getPath: (wall) => wall.foot,
        getColor: (wall) => tone(wall, 255),
        getWidth: (wall) => (lit(wall) ? RIBBON_LIT_PX : RIBBON_PX),
        widthUnits: "pixels",
        capRounded: true,
        jointRounded: true,
        pickable: true,
        onHover: sectionHover,
        onClick: () => true,
        parameters,
        updateTriggers: { getColor: theme, getWidth: hoverKey },
      }),
      new PathLayer<SceneWall>({
        id: "line-top",
        data: this.shown(data.raised, input.shownWalls),
        getPath: (wall) => wall.top,
        getColor: (wall) => (lit(wall) ? rgba(colorValue("ink", theme), 255) : tone(wall, 255)),
        getWidth: (wall) => (lit(wall) ? 2.5 : 1.5),
        widthUnits: "pixels",
        billboard: true,
        capRounded: true,
        jointRounded: true,
        ...raisedBy((wall) => wall.height),
        parameters,
        updateTriggers: { getColor: hoverKey, getWidth: hoverKey },
      }),
      new ScatterplotLayer<SceneStop>({
        id: "line-stops",
        data: data.stops,
        getPosition: (stop) => [stop.position[0], stop.position[1], stop.z],
        getRadius: (stop) => (stop.end ? 4.5 : 3),
        radiusUnits: "pixels",
        getFillColor: rgba(colorValue("surface", theme), 255),
        getLineColor: rgba(colorValue("ink", theme), 255),
        getLineWidth: 1.5,
        lineWidthUnits: "pixels",
        stroked: true,
        billboard: true,
        parameters,
        updateTriggers: { getFillColor: theme, getLineColor: theme },
      }),
    ];
  }

  private over(input: LineLayerInput): Layer[] {
    const { trains, theme, hover } = input;
    const ink = colorValue("ink", theme);
    const surface = colorValue("surface", theme);
    const lit = (train: PlacedTrain) => train.id === hover.run;
    const tint = (train: PlacedTrain): Rgba =>
      train.tone === null
        ? rgba(colorValue("ink-muted", theme), 255)
        : rgba(colorValue(RING_TOKENS[train.tone], theme), 255);
    const ring = ringPx(trains.length);
    const runKey = [hover.run, theme, ring];
    const at = (train: PlacedTrain): Xyz => [train.position[0], train.position[1], train.z];
    const labelled = this.labelled(trains, hover.run, input.chips);
    return [
      new ScatterplotLayer<PlacedTrain>({
        id: "line-run-casing",
        data: trains as PlacedTrain[],
        getPosition: at,
        getRadius: (train) => (lit(train) ? ring + 2.5 : ring),
        radiusUnits: "pixels",
        filled: false,
        stroked: true,
        getLineColor: rgba(surface, 235),
        getLineWidth: (train) => (lit(train) ? 6 : 5),
        lineWidthUnits: "pixels",
        billboard: true,
        parameters: ON_TOP,
        updateTriggers: { getRadius: runKey, getLineColor: theme, getLineWidth: runKey },
      }),
      new ScatterplotLayer<PlacedTrain>({
        id: "line-runs",
        data: trains as PlacedTrain[],
        getPosition: at,
        getRadius: (train) => (lit(train) ? ring + 2.5 : ring),
        radiusUnits: "pixels",
        getFillColor: (train) => rgba(surface, lit(train) ? 90 : 1),
        stroked: true,
        getLineColor: (train) => (lit(train) ? rgba(ink, 255) : tint(train)),
        getLineWidth: (train) => (lit(train) ? 3 : 2.5),
        lineWidthUnits: "pixels",
        billboard: true,
        pickable: true,
        onHover: (info: PickingInfo<PlacedTrain>) => {
          input.onHover({ section: null, run: info.object?.id ?? null });
          return false;
        },
        onClick: (info: PickingInfo<PlacedTrain>) => {
          if (info.object) input.onPickRun(info.object.id);
          return true;
        },
        parameters: ON_TOP,
        updateTriggers: {
          getFillColor: runKey,
          getRadius: runKey,
          getLineColor: runKey,
          getLineWidth: runKey,
        },
      }),
      new TextLayer<NamedStop>({
        id: "line-stop-names",
        data: input.named as NamedStop[],
        getPosition: ({ stop }) => [stop.position[0], stop.position[1], stop.z],
        getText: ({ stop }) => stop.name,
        getSize: 12,
        getColor: rgba(ink, 255),
        getPixelOffset: (named) => [named.shiftPx, NAME_DROP_PX],
        fontFamily: "Overpass, system-ui, sans-serif",
        fontWeight: 600,
        characterSet: "auto",
        background: true,
        getBackgroundColor: rgba(surface, 230),
        backgroundPadding: [6, 3, 6, 3],
        backgroundBorderRadius: 6,
        parameters: ON_TOP,
        updateTriggers: { getColor: theme, getBackgroundColor: theme },
      }),
      new TextLayer<PlacedTrain>({
        id: "line-run-text",
        data: labelled,
        getPosition: at,
        getText: (train) => runLabel(train, lit(train)),
        getSize: 12,
        getColor: rgba(ink, 255),
        getPixelOffset: [0, -RUN_CHIP_LIFT_PX],
        fontFamily: "Overpass Mono, ui-monospace, monospace",
        fontWeight: 600,
        characterSet: "auto",
        background: true,
        getBackgroundColor: rgba(surface, 240),
        backgroundPadding: [6, 3, 6, 3],
        backgroundBorderRadius: 6,
        parameters: ON_TOP,
        updateTriggers: { getText: runKey, getColor: theme, getBackgroundColor: theme },
      }),
    ];
  }
}

import type { LineDirection } from "@gerlines/schema/lines";
import { ribbonRing } from "../../profile/geometry.ts";
import type { GainClass } from "../../profile/scale.ts";
import type { BandSet } from "../bands.ts";
import type { RunningTrain } from "../marey.ts";
import { type LonLat, pointAt, scaledTo, sliceOf, type Track, trackOf } from "../track.ts";

/** Half the thickness of a wall on the ground: far under a pixel at the zoom a whole line is seen from. */
export const WALL_HALF_WIDTH_M = 4;
/** How far the veil reaches beyond the line, in extents of the line. */
const VEIL_REACH = 3;

export type Xyz = [number, number, number];

/** A section with figures: a wall whose heights are shares of the full wall height, scaled when it is drawn. */
export interface SceneWall {
  readonly index: number;
  readonly tone: GainClass;
  readonly height: number;
  /** The ground strip the wall is extruded from. */
  readonly ring: Xyz[];
  /** The track of the section at the wall's top. */
  readonly top: Xyz[];
  readonly foot: Xyz[];
}

/** A section without figures: its track only, to be dashed. */
export interface SceneGap {
  readonly index: number;
  readonly foot: Xyz[];
}

export interface SceneStop {
  readonly name: string;
  readonly position: LonLat;
  /** Metres the map draws the ground at there: 0 on a flat map. */
  readonly z: number;
  readonly end: boolean;
  /** Metres along the track; null for a stop without a measured distance. */
  readonly alongM: number | null;
}

export interface LineScene {
  readonly track: Track;
  /**
   * Whether the paths stand on the 3D relief. Their heights are then metres, and the tops of the walls run on the
   * ground path and are raised when they are drawn.
   */
  readonly relief: boolean;
  /** The whole track as it is drawn. */
  readonly line: Xyz[];
  readonly walls: readonly SceneWall[];
  readonly gaps: readonly SceneGap[];
  readonly stops: readonly SceneStop[];
  /** A sheet over the map around the line, several times its extent, that the view dims the map with. */
  readonly veil: readonly Xyz[];
}

function lifted(path: readonly LonLat[], z: number): Xyz[] {
  return path.map(([lon, lat]) => [lon, lat, z]);
}

function flat(path: readonly LonLat[]): Float32Array {
  const xyz = new Float32Array(path.length * 3);
  path.forEach(([lon, lat], i) => {
    xyz[3 * i] = lon;
    xyz[3 * i + 1] = lat;
  });
  return xyz;
}

function veilOf(track: Track): Xyz[] {
  let west = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  for (const [lon, lat] of track.coordinates) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  const reach = Math.max(east - west, (north - south) * 1.6, 0.2) * VEIL_REACH;
  return [
    [west - reach, south - reach / 1.6, 0],
    [east + reach, south - reach / 1.6, 0],
    [east + reach, north + reach / 1.6, 0],
    [west - reach, north + reach / 1.6, 0],
  ];
}

function stopsOf(direction: LineDirection, track: Track): SceneStop[] {
  const last = direction.stops.length - 1;
  return direction.stops.map((stop, index) => {
    const alongM =
      stop.distanceM === null ? null : scaledTo(track, stop.distanceM, direction.lengthM);
    return {
      name: stop.name,
      position: alongM === null ? [stop.lon, stop.lat] : pointAt(track, alongM),
      z: 0,
      end: index === 0 || index === last,
      alongM,
    };
  });
}

/** Roughly how wide a stop's name chip is on screen: 12 px semibold with its padding. */
function chipWidth(name: string): number {
  return name.length * 6.8 + 14;
}

const CHIP_HEIGHT_PX = 24;
/** A stop name stands this far below its stop, as the text layer draws it. */
export const NAME_DROP_PX = 20;
const CHIP_GAP_PX = 6;
/** Air between a name chip and the edge of the free map. */
const CHIP_EDGE_PX = 6;

/** A stop whose name is drawn, and how far its chip is moved sideways so it stays on the free map. */
/** First words that name no place by themselves: a second word belongs to the name. */
const PLACE_PREFIX_WORDS: ReadonlySet<string> = new Set([
  "Bad",
  "Neu",
  "Alt",
  "Sankt",
  "St.",
  "Groß",
  "Klein",
  "Ober",
  "Unter",
  "Hohen",
  "Am",
  "Im",
]);
const PLACE_MIN_LETTERS = 4;

/**
 * The places the stops of a line stand in, as the beginnings of their names: Magdeburg of Magdeburg Hbf, Berlin of
 * Berlin-Spandau, Bad Hersfeld whole. The base map leaves out its own names that begin so while the line is shown,
 * since the line writes its stops itself and the two lay on top of each other.
 */
export function placeNamesOf(stopNames: readonly string[]): string[] {
  const places = new Set<string>();
  for (const name of stopNames) {
    const words = name
      .trim()
      .split(/\s+/)
      .filter((word) => word !== "" && !word.startsWith("("));
    const [first, second] = words;
    if (first === undefined) continue;
    const short = PLACE_PREFIX_WORDS.has(first) || first.length < PLACE_MIN_LETTERS;
    const place = short && second !== undefined ? `${first} ${second}` : first;
    const [head] = place.split("-");
    places.add(head !== undefined && head.length >= PLACE_MIN_LETTERS ? head : place);
  }
  return [...places];
}

export interface NamedStop {
  readonly stop: SceneStop;
  readonly shiftPx: number;
}

/** The part of the screen the map has to itself: between the side panel and the map buttons. */
export interface FreeSpan {
  readonly left: number;
  readonly right: number;
}

/**
 * How far a chip centred on `x` moves so that it lies inside the free map: a name at the line's end would otherwise
 * run under the panel. A stop that is itself outside the free map keeps its chip with it.
 */
export function chipShift(x: number, width: number, free: FreeSpan | undefined): number {
  if (!free || x < free.left || x > free.right) return 0;
  const half = width / 2 + CHIP_EDGE_PX;
  if (free.right - free.left < 2 * half) return 0;
  return Math.round(Math.max(free.left + half, Math.min(free.right - half, x)) - x);
}

/**
 * The stops whose names fit on screen: both ends always, then the others in running order when their chip is clear of
 * every chip already kept. `project` gives a stop's place on screen, so a line that winds back on itself drops the
 * names that would lie on each other. A chip that would leave the free map is moved back into it.
 */
export function namedOnScreen(
  stops: readonly SceneStop[],
  project: (position: LonLat) => { readonly x: number; readonly y: number },
  free?: FreeSpan,
): NamedStop[] {
  const kept: { stop: SceneStop; x: number; y: number; width: number; shiftPx: number }[] = [];
  const place = (stop: SceneStop) => {
    const at = project(stop.position);
    const width = chipWidth(stop.name);
    const shiftPx = chipShift(at.x, width, free);
    return { stop, x: at.x + shiftPx, y: at.y, width, shiftPx };
  };
  const clear = (chip: { x: number; y: number; width: number }) =>
    kept.every(
      (other) =>
        Math.abs(other.x - chip.x) >= (other.width + chip.width) / 2 + CHIP_GAP_PX ||
        Math.abs(other.y - chip.y) >= CHIP_HEIGHT_PX,
    );
  for (const stop of stops) if (stop.end) kept.push(place(stop));
  for (const stop of stops) {
    if (stop.end) continue;
    const chip = place(stop);
    if (clear(chip)) kept.push(chip);
  }
  const shifts = new Map(kept.map((chip) => [chip.stop, chip.shiftPx]));
  return stops.flatMap((stop) => {
    const shiftPx = shifts.get(stop);
    return shiftPx === undefined ? [] : [{ stop, shiftPx }];
  });
}

const RUN_CHIP_CHAR_PX = 7.4;
const RUN_CHIP_PAD_PX = 12;
const RUN_CHIP_HEIGHT_PX = 22;
const RUN_CHIP_GAP_PX = 4;

interface ChipRun {
  readonly id: string;
  readonly position: LonLat;
  readonly delayS: number | null;
}

/** A box on screen by its centre, as chips and names are laid out. */
export interface ScreenBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A run's chip stands this far above its ring, as the text layer draws it. */
export const RUN_CHIP_LIFT_PX = 24;

function overlaps(a: ScreenBox, b: ScreenBox, gap: number): boolean {
  return (
    Math.abs(a.x - b.x) < (a.width + b.width) / 2 + gap &&
    Math.abs(a.y - b.y) < (a.height + b.height) / 2
  );
}

export interface ChipRules<Run> {
  /** The section a run is on; a section keeps one chip, the one that says the most. */
  readonly sectionOf?: (train: Run) => number | null;
  /** Boxes a chip must stay off, such as the names of the stops. */
  readonly blocked?: readonly ScreenBox[];
}

/**
 * The runs whose delay chip is drawn: the run pointed at first, then the runs with the most delay, each only when its
 * chip is clear of every chip kept and of every stop name, and at most one a section. The rings still show every run.
 */
export function clearRunChips<Run extends ChipRun>(
  trains: readonly Run[],
  project: (position: LonLat) => { readonly x: number; readonly y: number },
  label: (train: Run) => string,
  hovered: string | null,
  rules: ChipRules<Run> = {},
): string[] {
  const order = trains
    .map((train) => ({ train, text: label(train) }))
    .filter((entry) => entry.text !== "")
    .sort((a, b) => {
      if (a.train.id === hovered) return -1;
      if (b.train.id === hovered) return 1;
      return (b.train.delayS ?? 0) - (a.train.delayS ?? 0);
    });
  const kept: (ScreenBox & { readonly id: string })[] = [];
  const sections = new Set<number>();
  const blocked = rules.blocked ?? [];
  for (const { train, text } of order) {
    const at = project(train.position);
    const box = {
      x: at.x,
      y: at.y - RUN_CHIP_LIFT_PX,
      width: text.length * RUN_CHIP_CHAR_PX + RUN_CHIP_PAD_PX,
      height: RUN_CHIP_HEIGHT_PX,
    };
    const pointed = train.id === hovered;
    const section = rules.sectionOf?.(train) ?? null;
    if (!pointed && section !== null && sections.has(section)) continue;
    if (!pointed && blocked.some((other) => overlaps(box, other, RUN_CHIP_GAP_PX))) continue;
    if (kept.some((other) => overlaps(box, other, RUN_CHIP_GAP_PX))) continue;
    kept.push({ id: train.id, ...box });
    if (section !== null) sections.add(section);
  }
  return kept.map((chip) => chip.id);
}

/** The section a distance along the axis falls in: the stop before it, from 0; null before the first stop. */
export function sectionAt(stopsAt: readonly number[], distanceM: number): number | null {
  let section: number | null = null;
  stopsAt.forEach((at, index) => {
    if (distanceM >= at && index < stopsAt.length - 1) section = index;
  });
  return section;
}

/** The boxes of the stop names on screen, where they are drawn under their stops. */
export function nameBoxes(
  named: readonly NamedStop[],
  project: (position: LonLat) => { readonly x: number; readonly y: number },
): ScreenBox[] {
  return named.map(({ stop, shiftPx }) => {
    const at = project(stop.position);
    return {
      x: at.x + shiftPx,
      y: at.y + NAME_DROP_PX,
      width: chipWidth(stop.name),
      height: CHIP_HEIGHT_PX,
    };
  });
}

/**
 * What the map draws of one direction of a line: a wall on every section with figures, the bare track where there are
 * none, and the stops. Null when the direction has no measured track: nothing is placed on a line that only joins its
 * stops.
 */
export function lineScene(direction: LineDirection, bands: BandSet): LineScene | null {
  if (direction.geometry.kind !== "measured") return null;
  const track = trackOf(direction.geometry.coordinates);
  if (!track) return null;
  const walls: SceneWall[] = [];
  const gaps: SceneGap[] = [];
  for (const band of bands.bands) {
    if (band.fromM === null || band.toM === null) continue;
    const path = sliceOf(
      track,
      scaledTo(track, band.fromM, direction.lengthM),
      scaledTo(track, band.toM, direction.lengthM),
    );
    if (band.wall === null || band.wallTone === null) {
      gaps.push({ index: band.index, foot: lifted(path, 0) });
      continue;
    }
    walls.push({
      index: band.index,
      tone: band.wallTone,
      height: band.wall,
      ring: ribbonRing(flat(path), WALL_HALF_WIDTH_M) as Xyz[],
      top: lifted(path, band.wall),
      foot: lifted(path, 0),
    });
  }
  return {
    track,
    relief: false,
    line: lifted(track.coordinates, 0),
    walls,
    gaps,
    stops: stopsOf(direction, track),
    veil: veilOf(track),
  };
}

export interface PlacedTrain extends RunningTrain {
  readonly position: LonLat;
  /** Metres the map draws the ground at there: 0 on a flat map. */
  readonly z: number;
}

/**
 * The runs under way on the measured track of the axis, each at its distance along it. `axisLengthM` is the length the
 * distances were measured on.
 */
export function placeTrains(
  track: Track,
  axisLengthM: number,
  running: readonly RunningTrain[],
  ground: ((lon: number, lat: number) => number | undefined) | null = null,
): PlacedTrain[] {
  return running.map((train) => {
    const position = pointAt(track, scaledTo(track, train.distanceM, axisLengthM));
    return { ...train, position, z: ground?.(position[0], position[1]) ?? 0 };
  });
}

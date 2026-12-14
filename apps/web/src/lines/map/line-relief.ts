import { groundMetres, ribbonRing } from "../../profile/geometry.ts";
import type { LonLat } from "../track.ts";
import { type LineScene, WALL_HALF_WIDTH_M, type Xyz } from "./line-scene.ts";

/** Height of the relief as the map draws it, in metres with its exaggeration; undefined where no height is loaded. */
export type DrawnGround = (lon: number, lat: number) => number | undefined;

/** MapLibre's terrain mesh has a corner every 8 px or so: two samples to each of its cells follow it. */
const STEP_PX = 4;
/** The height model has about one value every 25 m of ground at its finest. */
const MIN_STEP_M = 25;
/** The most steps one line is cut into, so a resampling stays a few milliseconds. */
export const MAX_STEPS = 2048;
/** Heights that moved less than this on screen are kept, so nothing is tessellated again for them. */
const TOLERANCE_PX = 0.5;

interface Profile {
  readonly path: Xyz[];
  readonly along: number[];
}

/** Ground metres between two samples at a zoom stage, coarser on a line longer than `MAX_STEPS` such steps. */
export function reliefStep(metresPerPx: number, lengthM: number): number {
  const stage = 2 ** Math.round(Math.log2(metresPerPx));
  return Math.max(MIN_STEP_M, STEP_PX * stage, lengthM / MAX_STEPS);
}

/** The path with every own vertex and, between them, points at most `stepM` apart. */
export function densified(path: readonly (LonLat | Xyz)[], stepM: number): Xyz[] {
  const out: Xyz[] = [];
  path.forEach(([lon, lat], i) => {
    const before = path[i - 1];
    if (before) {
      const parts = Math.ceil(groundMetres(before[0], before[1], lon, lat) / stepM);
      for (let part = 1; part < parts; part++) {
        const t = part / parts;
        out.push([before[0] + (lon - before[0]) * t, before[1] + (lat - before[1]) * t, 0]);
      }
    }
    out.push([lon, lat, 0]);
  });
  return out;
}

function heightOn({ along, path }: Profile, metres: number): number {
  let low = 0;
  let high = along.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if ((along[middle] as number) <= metres) low = middle;
    else high = middle;
  }
  const from = along[low] as number;
  const span = (along[high] as number) - from;
  const z0 = path[low]?.[2] ?? 0;
  const z1 = path[high]?.[2] ?? z0;
  return span > 0 ? z0 + (z1 - z0) * Math.max(0, Math.min(1, (metres - from) / span)) : z0;
}

/**
 * The path on the relief. A point without a loaded height (mostly off screen) keeps the height it had in `held`, and
 * without one takes the nearest height known on the path. Null while no height of the path is known at all.
 */
export function profiled(
  path: readonly (LonLat | Xyz)[],
  stepM: number,
  ground: DrawnGround,
  held: Profile | null = null,
): Profile | null {
  const points = densified(path, stepM);
  const along: number[] = [];
  const known: number[] = [];
  points.forEach((point, i) => {
    const before = points[i - 1];
    along.push(
      before
        ? (along[i - 1] as number) + groundMetres(before[0], before[1], point[0], point[1])
        : 0,
    );
    const z = ground(point[0], point[1]);
    if (z === undefined || !Number.isFinite(z)) return;
    point[2] = z;
    known.push(i);
  });
  if (known.length === 0 && !held) return null;
  const distance = (i: number, to: number | undefined) =>
    to === undefined
      ? Number.POSITIVE_INFINITY
      : Math.abs((along[i] as number) - (along[to] as number));
  let next = 0;
  points.forEach((point, i) => {
    if (known[next] === i) {
      next++;
      return;
    }
    if (held) {
      point[2] = heightOn(held, along[i] as number);
      return;
    }
    const before = known[next - 1];
    const after = known[next];
    const nearest = distance(i, before) <= distance(i, after) ? before : after;
    point[2] = points[nearest as number]?.[2] ?? 0;
  });
  return { path: points, along };
}

function sameOnScreen(
  a: readonly (Profile | null)[],
  b: readonly (Profile | null)[],
  toleranceM: number,
): boolean {
  return a.every((one, at) => {
    const other = b[at] ?? null;
    if (!one || !other) return one === other;
    return (
      one.path.length === other.path.length &&
      one.path.every((point, i) => Math.abs(point[2] - (other.path[i]?.[2] ?? 0)) <= toleranceM)
    );
  });
}

interface Held {
  readonly source: LineScene;
  readonly stepM: number;
  readonly profiles: readonly (Profile | null)[];
  readonly stops: readonly number[];
  readonly scene: LineScene;
}

function liftScene(scene: LineScene, ground: DrawnGround, stepM: number, held: Held | null): Held {
  const sources = [
    scene.line,
    ...scene.walls.map((wall) => wall.foot),
    ...scene.gaps.map((gap) => gap.foot),
  ];
  const profiles = sources.map((path, i) =>
    profiled(path, stepM, ground, held?.profiles[i] ?? null),
  );
  const stops = scene.stops.map(
    ({ position }, i) => ground(position[0], position[1]) ?? held?.stops[i] ?? 0,
  );
  const whole = profiles[0];
  if (!whole) return { source: scene, stepM, profiles, stops, scene };
  const footOf = (at: number): Xyz[] => profiles[at]?.path ?? (sources[at] as Xyz[]);
  const lifted: LineScene = {
    ...scene,
    relief: true,
    line: whole.path,
    walls: scene.walls.map((wall, i) => {
      const foot = footOf(1 + i);
      return {
        ...wall,
        foot,
        top: foot,
        ring: ribbonRing(Float32Array.from(foot.flat()), WALL_HALF_WIDTH_M) as Xyz[],
      };
    }),
    gaps: scene.gaps.map((gap, i) => ({ ...gap, foot: footOf(1 + scene.walls.length + i) })),
    stops: scene.stops.map((stop, i) => ({ ...stop, z: stops[i] ?? 0 })),
  };
  return { source: scene, stepM, profiles, stops, scene: lifted };
}

/**
 * Stands a line's scene on the 3D relief. The heights are read again only for another scene, zoom stage or `version`
 * (the map's terrain changed); while they stay the same on screen the same scene is returned, so deck.gl rebuilds
 * nothing. Without a relief, or before its heights arrive, the flat scene itself is returned.
 */
export class LineRelief {
  private held: Held | null = null;
  private version = Number.NaN;

  of(
    scene: LineScene,
    ground: DrawnGround | null,
    metresPerPx: number,
    version: number,
  ): LineScene {
    if (!ground) {
      this.held = null;
      return scene;
    }
    const stepM = reliefStep(metresPerPx, scene.track.lengthM);
    const held = this.held?.source === scene ? this.held : null;
    if (held && held.stepM === stepM && this.version === version) return held.scene;
    this.version = version;
    const next = liftScene(scene, ground, stepM, held);
    const toleranceM = TOLERANCE_PX * metresPerPx;
    if (
      held &&
      held.stepM === stepM &&
      next.stops.every((z, i) => Math.abs(z - (held.stops[i] ?? 0)) <= toleranceM) &&
      sameOnScreen(next.profiles, held.profiles, toleranceM)
    ) {
      return held.scene;
    }
    this.held = next;
    return next.scene;
  }
}

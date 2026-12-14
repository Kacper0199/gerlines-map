import { simplifyPath } from "../journeys/geometry.ts";

/** Longitude and latitude in WGS 84 degrees. */
export type LonLat = readonly [number, number];

/** One matched track shape and the trains that run on it on the reference day. */
export interface CountedShape {
  readonly trips: number;
  readonly points: readonly LonLat[];
}

export interface TrafficGroup {
  /** 0 quiet to 3 busy, by `TRAFFIC_BOUNDS`. */
  readonly traffic: number;
  readonly lines: readonly (readonly LonLat[])[];
}

/** Trains a day, both directions together, from which a line belongs to class 1, 2 and 3. */
export const TRAFFIC_BOUNDS = [30, 100, 240] as const;

const STEP_M = 100;
const SAME_RAILWAY_M = 70;
const CELL_M = 100;
const MAX_ANGLE_SINE = 0.42;
const MIN_NEW_SAMPLES = 5;
const MIN_CLASS_SAMPLES = 30;
const TOLERANCE_M = 22;
const REFERENCE_LAT = 51;
const M_PER_LAT = 111_200;
const M_PER_LON = 111_320 * Math.cos((REFERENCE_LAT * Math.PI) / 180);
const DECIMALS = 4;

export function trafficClass(trips: number): number {
  return TRAFFIC_BOUNDS.filter((bound) => trips >= bound).length;
}

interface Sample {
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
}

interface Accepted extends Sample {
  trips: number;
}

function resample(points: readonly LonLat[]): Sample[] {
  const samples: Sample[] = [];
  let carried = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as LonLat;
    const b = points[i] as LonLat;
    const x = a[0] * M_PER_LON;
    const y = a[1] * M_PER_LAT;
    const length = Math.hypot(b[0] * M_PER_LON - x, b[1] * M_PER_LAT - y);
    if (length === 0) continue;
    const dx = (b[0] * M_PER_LON - x) / length;
    const dy = (b[1] * M_PER_LAT - y) / length;
    for (let along = carried; along < length; along += STEP_M) {
      samples.push({ x: x + dx * along, y: y + dy * along, dx, dy });
      carried = along + STEP_M;
    }
    carried -= length;
    if (i === points.length - 1) {
      samples.push({ x: x + dx * length, y: y + dy * length, dx, dy });
    }
  }
  return samples;
}

class AcceptedTrack {
  private readonly cells = new Map<number, Accepted[]>();

  private static key(column: number, row: number): number {
    return column * 1_000_003 + row;
  }

  add(point: Accepted): void {
    const key = AcceptedTrack.key(Math.floor(point.x / CELL_M), Math.floor(point.y / CELL_M));
    const held = this.cells.get(key);
    if (held) held.push(point);
    else this.cells.set(key, [point]);
  }

  /** The nearest accepted sample of a track that runs the same way, in either direction. */
  nearest(sample: Sample): Accepted | undefined {
    const column = Math.floor(sample.x / CELL_M);
    const row = Math.floor(sample.y / CELL_M);
    let best: Accepted | undefined;
    let bestDistance = SAME_RAILWAY_M;
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const point of this.cells.get(AcceptedTrack.key(column + i, row + j)) ?? []) {
          const distance = Math.hypot(point.x - sample.x, point.y - sample.y);
          const sine = Math.abs(point.dx * sample.dy - point.dy * sample.dx);
          if (distance < bestDistance && sine < MAX_ANGLE_SINE) {
            best = point;
            bestDistance = distance;
          }
        }
      }
    }
    return best;
  }
}

/** The stretches no accepted track covers yet; each starts and ends on the track it leaves and joins. */
function newStretches(
  samples: readonly Sample[],
  covered: readonly (Accepted | undefined)[],
  trips: number,
): Accepted[][] {
  const stretches: Accepted[][] = [];
  const close = (from: number, to: number) => {
    if (to - from < MIN_NEW_SAMPLES) return;
    const ends = [covered[from - 1], covered[to]] as const;
    const own: Sample[] = samples.slice(from, to);
    if (ends[0]) own.unshift(ends[0]);
    if (ends[1]) own.push(ends[1]);
    stretches.push(own.map((sample) => ({ ...sample, trips })));
  };
  let from = 0;
  covered.forEach((point, i) => {
    if (point === undefined) return;
    close(from, i);
    from = i + 1;
  });
  close(from, samples.length);
  return stretches;
}

/** Cuts a stretch where its traffic class changes; a class that holds for less than 3 km joins its neighbour. */
function classRuns(stretch: readonly Accepted[]): { traffic: number; from: number; to: number }[] {
  const runs: { traffic: number; from: number; to: number }[] = [];
  stretch.forEach((point, i) => {
    const traffic = trafficClass(point.trips);
    const last = runs.at(-1);
    if (last && (last.traffic === traffic || i - last.from < MIN_CLASS_SAMPLES)) {
      last.to = i;
      last.traffic = Math.max(last.traffic, traffic);
    } else runs.push({ traffic, from: i, to: i });
  });
  return runs;
}

const rounded = (value: number) => Math.round(value * 10 ** DECIMALS) / 10 ** DECIMALS;

function thinned(points: readonly Sample[]): LonLat[] {
  return simplifyPath(
    points.map((point) => [point.y / M_PER_LAT, point.x / M_PER_LON] as const),
    TOLERANCE_M,
  ).map(([lat, lon]) => [rounded(lon), rounded(lat)]);
}

function groupByTraffic(stretches: readonly Accepted[][]): TrafficGroup[] {
  const groups = new Map<number, LonLat[][]>();
  const runs = stretches.flatMap((stretch) =>
    classRuns(stretch).map(({ traffic, from, to }) => ({
      traffic,
      points: stretch.slice(from, to + 2),
    })),
  );
  for (const { traffic, points } of runs) {
    if (points.length < 2) continue;
    const lines = groups.get(traffic) ?? [];
    lines.push(thinned(points));
    groups.set(traffic, lines);
  }
  return [...groups].sort(([a], [b]) => a - b).map(([traffic, lines]) => ({ traffic, lines }));
}

/**
 * One line per railway from many train shapes: the busiest shapes are laid down first, a shape that runs within 70 m
 * of a laid track in the same direction (the second track, another train's shape) only adds its trains to it, and
 * the rest is added as a new stretch. Lines are cut by traffic class and thinned to about 22 m, less than a pixel
 * up to zoom 11.
 */
export function buildRailNetwork(shapes: readonly CountedShape[]): TrafficGroup[] {
  const track = new AcceptedTrack();
  const stretches: Accepted[][] = [];
  for (const shape of [...shapes].sort((a, b) => b.trips - a.trips)) {
    const samples = resample(shape.points);
    const covered = samples.map((sample) => track.nearest(sample));
    for (const point of new Set(covered)) if (point) point.trips += shape.trips;
    for (const stretch of newStretches(samples, covered, shape.trips)) {
      stretches.push(stretch);
      for (const point of stretch) track.add(point);
    }
  }
  return groupByTraffic(stretches);
}

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RouteSplitter, splitRoute, splitRoute3d } from "./route-split.ts";
import { pointBehind } from "./selection-ground.ts";

const METRES_PER_DEGREE = 111_195;
const ORIGIN = { lon: 8.49, lat: 49.92 };
const COS = Math.cos((ORIGIN.lat * Math.PI) / 180);
const MAX_TURN_DEG = 150;

interface Track {
  readonly path: Float32Array;
  readonly xs: number[];
  readonly ys: number[];
  readonly arcs: number[];
}

/** A track in metres east and north of the origin, as the longitude and latitude pairs a route path holds. */
function trackOf(heading: number, legs: readonly { length: number; turn: number }[]): Track {
  const xs = [0];
  const ys = [0];
  const arcs = [0];
  let direction = heading;
  for (const leg of legs) {
    direction += leg.turn;
    xs.push((xs.at(-1) as number) + leg.length * Math.sin(direction));
    ys.push((ys.at(-1) as number) + leg.length * Math.cos(direction));
    arcs.push((arcs.at(-1) as number) + leg.length);
  }
  const path = new Float32Array(2 * xs.length);
  xs.forEach((x, i) => {
    path[2 * i] = ORIGIN.lon + x / METRES_PER_DEGREE / COS;
    path[2 * i + 1] = ORIGIN.lat + (ys[i] as number) / METRES_PER_DEGREE;
  });
  return { path, xs, ys, arcs };
}

/** The train's place on the track at arc length `s`: its segment, as `segmentAt` gives it, and the point there. */
function placeOn(track: Track, s: number): { vertex: number; x: number; y: number } {
  const last = track.arcs.length - 2;
  let vertex = 0;
  while (vertex < last && s > (track.arcs[vertex + 1] as number)) vertex += 1;
  const from = track.arcs[vertex] as number;
  const share = (s - from) / ((track.arcs[vertex + 1] as number) - from);
  return {
    vertex,
    x:
      (track.xs[vertex] as number) +
      ((track.xs[vertex + 1] as number) - (track.xs[vertex] as number)) * share,
    y:
      (track.ys[vertex] as number) +
      ((track.ys[vertex + 1] as number) - (track.ys[vertex] as number)) * share,
  };
}

function lonOf(x: number): number {
  return Math.fround(ORIGIN.lon + x / METRES_PER_DEGREE / COS);
}

function latOf(y: number): number {
  return Math.fround(ORIGIN.lat + y / METRES_PER_DEGREE);
}

/** The largest turn in degrees at any joint of a path of `stride` numbers per point; 0 for a path without joints. */
function largestTurn(path: Float32Array, stride: number): number {
  let largest = 0;
  for (let i = stride; i + stride < path.length; i += stride) {
    const ax = ((path[i] as number) - (path[i - stride] as number)) * COS;
    const ay = (path[i + 1] as number) - (path[i + 1 - stride] as number);
    const bx = ((path[i + stride] as number) - (path[i] as number)) * COS;
    const by = (path[i + 1 + stride] as number) - (path[i + 1] as number);
    const a = Math.hypot(ax, ay);
    const b = Math.hypot(bx, by);
    if (a === 0 || b === 0) continue;
    const cosine = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (a * b)));
    largest = Math.max(largest, (Math.acos(cosine) * 180) / Math.PI);
  }
  return largest;
}

const legArbitrary = fc.record({
  length: fc.double({ min: 3, max: 400, noNaN: true }),
  turn: fc.double({ min: -1, max: 1, noNaN: true }),
});

/** A drawn point gliding onto its place: up to 60 m from it in any direction, as a refined shape leaves it. */
const glideArbitrary = fc.record({
  along: fc.double({ min: -60, max: 60, noNaN: true }),
  across: fc.double({ min: -60, max: 60, noNaN: true }),
});

const caseArbitrary = fc.record({
  heading: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
  legs: fc.array(legArbitrary, { minLength: 2, maxLength: 24 }),
  share: fc.double({ min: 0, max: 1, noNaN: true }),
  glide: glideArbitrary,
});

function headOf(track: Track, share: number, glide: { along: number; across: number }) {
  const s = share * (track.arcs.at(-1) as number);
  const place = placeOn(track, s);
  const v = place.vertex;
  const dx = (track.xs[v + 1] as number) - (track.xs[v] as number);
  const dy = (track.ys[v + 1] as number) - (track.ys[v] as number);
  const length = Math.hypot(dx, dy);
  const ux = dx / length;
  const uy = dy / length;
  return {
    vertex: v,
    lon: lonOf(place.x + glide.along * ux - glide.across * uy),
    lat: latOf(place.y + glide.along * uy + glide.across * ux),
  };
}

describe("the route split never turns back at the train", () => {
  it("has no joint over 150 degrees in the passed or the ahead path for a train gliding onto its track", () => {
    fc.assert(
      fc.property(caseArbitrary, ({ heading, legs, share, glide }) => {
        const track = trackOf(heading, legs);
        const head = headOf(track, share, glide);
        const flat = splitRoute(track.path, head.vertex, head.lon, head.lat);
        const solid = splitRoute3d(track.path, undefined, head.vertex, head.lon, head.lat, 0);
        expect(largestTurn(flat.passed, 2)).toBeLessThanOrEqual(MAX_TURN_DEG);
        expect(largestTurn(flat.ahead, 2)).toBeLessThanOrEqual(MAX_TURN_DEG);
        expect(largestTurn(solid.passed, 3)).toBeLessThanOrEqual(MAX_TURN_DEG);
        expect(largestTurn(solid.ahead, 3)).toBeLessThanOrEqual(MAX_TURN_DEG);
      }),
      { seed: 411, numRuns: 3000 },
    );
  });

  it("keeps the cached split free of a turn back while the glide shrinks over many frames", () => {
    fc.assert(
      fc.property(caseArbitrary, ({ heading, legs, share, glide }) => {
        const track = trackOf(heading, legs);
        const splitter = new RouteSplitter();
        for (let frame = 0; frame <= 20; frame += 1) {
          const rest = 1 - frame / 20;
          const head = headOf(track, share, {
            along: glide.along * rest,
            across: glide.across * rest,
          });
          const { passed, ahead } = splitter.split(
            track.path,
            undefined,
            head.vertex,
            head.lon,
            head.lat,
            0,
          );
          const fresh = splitRoute3d(track.path, undefined, head.vertex, head.lon, head.lat, 0);
          expect(Array.from(passed)).toEqual(Array.from(fresh.passed));
          expect(Array.from(ahead)).toEqual(Array.from(fresh.ahead));
          expect(largestTurn(passed, 3)).toBeLessThanOrEqual(MAX_TURN_DEG);
          expect(largestTurn(ahead, 3)).toBeLessThanOrEqual(MAX_TURN_DEG);
        }
      }),
      { seed: 412, numRuns: 600 },
    );
  });

  it("keeps the join at the train and every vertex of the track on one of the two paths or close to the train", () => {
    fc.assert(
      fc.property(caseArbitrary, ({ heading, legs, share, glide }) => {
        const track = trackOf(heading, legs);
        const head = headOf(track, share, glide);
        const { passed, ahead } = splitRoute(track.path, head.vertex, head.lon, head.lat);
        expect(passed.at(-2)).toBe(head.lon);
        expect(passed.at(-1)).toBe(head.lat);
        expect(ahead[0]).toBe(head.lon);
        expect(ahead[1]).toBe(head.lat);
        expect(Array.from(passed.subarray(0, 2))).toEqual(Array.from(track.path.subarray(0, 2)));
        expect(Array.from(ahead.subarray(-2))).toEqual(Array.from(track.path.subarray(-2)));
        const kept = (passed.length + ahead.length) / 2 - 2;
        const vertices = track.path.length / 2;
        for (let i = 0; i < vertices; i += 1) {
          const lon = track.path[2 * i] as number;
          const lat = track.path[2 * i + 1] as number;
          const onPath = (path: Float32Array) =>
            Array.from({ length: path.length / 2 }, (_, k) => k).some(
              (k) => path[2 * k] === lon && path[2 * k + 1] === lat,
            );
          if (onPath(passed) || onPath(ahead)) continue;
          const metres = Math.hypot((lon - head.lon) * COS, lat - head.lat) * METRES_PER_DEGREE;
          expect(metres).toBeLessThan(Math.hypot(glide.along, glide.across) + 1);
        }
        expect(kept).toBeLessThanOrEqual(vertices);
      }),
      { seed: 413, numRuns: 2000 },
    );
  });
});

describe("splitRoute with the train drawn behind the vertex its place on the track has passed", () => {
  const PATH = Float32Array.from([0, 0, 0, 1, 0, 2, 0, 3]);

  it("ends the passed path before that vertex and starts the route ahead with it", () => {
    const { passed, ahead } = splitRoute(PATH, 1, 0, 0.9);

    expect(Array.from(passed)).toEqual([0, 0, 0, Math.fround(0.9)]);
    expect(Array.from(ahead)).toEqual([0, Math.fround(0.9), 0, 1, 0, 2, 0, 3]);
  });

  it("moves a vertex the drawn train has already passed from the route ahead to the passed path", () => {
    const { passed, ahead } = splitRoute(PATH, 0, 0, 1.2);

    expect(Array.from(passed)).toEqual([0, 0, 0, 1, 0, Math.fround(1.2)]);
    expect(Array.from(ahead)).toEqual([0, Math.fround(1.2), 0, 2, 0, 3]);
  });

  it("walks back from the vertex the train really stands behind", () => {
    const behind = pointBehind(PATH, 2, 0, 1.9, 0.5 * METRES_PER_DEGREE);

    expect(behind.lon).toBe(0);
    expect(behind.lat).toBeCloseTo(1.4, 6);
  });
});

describe("splitRoute on a route that reverses at a terminus, A to B and back to A", () => {
  const east = [0, 1, 2, 3, 4, 5].flatMap((i) => [8 + 0.002 * i, 50]);
  const west = [4, 3, 2, 1, 0].flatMap((i) => [8 + 0.002 * i, 50.00001]);
  const PATH = Float32Array.from([...east, ...west]);
  const B = { lon: Math.fround(8.01), lat: 50 };
  const lons = (path: Float32Array) => Array.from(path).filter((_, k) => k % 2 === 0);

  it("keeps the stub to the buffer stop on the route ahead of a train running into it", () => {
    for (const lon of [8.0085, 8.0095, 8.00999]) {
      const { passed, ahead } = splitRoute(PATH, 4, lon, 50);

      expect(lons(passed)).toEqual([...lons(PATH).slice(0, 5), Math.fround(lon)]);
      expect(lons(ahead)).toEqual([Math.fround(lon), ...lons(PATH).slice(5)]);
    }
  });

  it("keeps the stub on the passed route of a train that has turned and left it", () => {
    for (const lon of [8.00999, 8.0095, 8.0085]) {
      const lat = 50 + 0.00001 * ((8.01 - lon) / 0.002);
      const { passed, ahead } = splitRoute(PATH, 5, lon, lat);

      expect(lons(passed)).toEqual([...lons(PATH).slice(0, 6), Math.fround(lon)]);
      expect(lons(ahead)).toEqual([Math.fround(lon), ...lons(PATH).slice(6)]);
    }
  });

  it("puts Follow's point behind a train that has turned on the stub, not ahead of it", () => {
    const head = { lon: 8.0095, lat: 50.0000025 };
    const toB =
      Math.hypot((B.lon - Math.fround(head.lon)) * COS, B.lat - head.lat) * METRES_PER_DEGREE;
    const behind = pointBehind(PATH, 5, head.lon, head.lat, toB + 50);

    expect(behind.lon).toBeCloseTo(B.lon - 50 / METRES_PER_DEGREE / COS, 5);
    expect(behind.lat).toBeCloseTo(50, 6);
  });
});

describe("splitRoute at the edges of a route", () => {
  it("splits a route of two vertices at the train wherever the train is drawn", () => {
    const PATH = Float32Array.from([0, 0, 0, 1]);
    for (const lat of [-0.1, 0, 0.5, 1, 1.1]) {
      const { passed, ahead } = splitRoute(PATH, 0, 0, lat);

      expect(Array.from(passed)).toEqual([0, 0, 0, Math.fround(lat)]);
      expect(Array.from(ahead)).toEqual([0, Math.fround(lat), 0, 1]);
    }
  });

  it("leaves repeated vertices at the train out of both paths", () => {
    const PATH = Float32Array.from([0, 0, 0, 1, 0, 1, 0, 1, 0, 2]);
    const { passed, ahead } = splitRoute(PATH, 1, 0, 1);

    expect(Array.from(passed)).toEqual([0, 0, 0, 1]);
    expect(Array.from(ahead)).toEqual([0, 1, 0, 2]);
  });

  it("joins a train on the first or the last vertex without a segment of no length inside a path", () => {
    const PATH = Float32Array.from([0, 0, 0, 1, 0, 2]);

    expect(Array.from(splitRoute(PATH, 0, 0, 0).passed)).toEqual([0, 0, 0, 0]);
    expect(Array.from(splitRoute(PATH, 0, 0, 0).ahead)).toEqual([0, 0, 0, 1, 0, 2]);
    expect(Array.from(splitRoute(PATH, 1, 0, 2).passed)).toEqual([0, 0, 0, 1, 0, 2]);
    expect(Array.from(splitRoute(PATH, 7, 0, 2).ahead)).toEqual([0, 2, 0, 2]);
  });
});

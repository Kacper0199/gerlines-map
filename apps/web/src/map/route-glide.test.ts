import {
  buildMotionPlan,
  createShape,
  groundDistance,
  lonLatToMercator,
  MotionFleet,
  type Shape,
  segmentAt,
} from "@gerlines/geo";
import { describe, expect, it } from "vitest";
import { latOf, lonOf, shapeLonLat } from "../live/geometry.ts";
import { RouteSplitter } from "./route-split.ts";

const ORIGIN = lonLatToMercator(8.49, 49.92);
const MERCATOR_PER_GROUND = 1 / groundDistance(ORIGIN.x, ORIGIN.y, ORIGIN.x + 1, ORIGIN.y);
const DYNAMICS = { maxSpeed: 44, acceleration: 0.7, deceleration: 0.8 };

/** An arc of `radius` metres with a vertex every `spacing` metres, and the same track from every `every`th vertex. */
function arc(radius: number, spacing: number, every: number): { full: Shape; lite: Shape } {
  const sweep = 2.2;
  const steps = Math.ceil((radius * sweep) / spacing / every) * every;
  const x: number[] = [];
  const y: number[] = [];
  const s: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const angle = (sweep * i) / steps;
    x.push(ORIGIN.x + radius * Math.sin(angle) * MERCATOR_PER_GROUND);
    y.push(ORIGIN.y + radius * (1 - Math.cos(angle)) * MERCATOR_PER_GROUND);
    s.push(
      i === 0
        ? 0
        : (s[i - 1] as number) +
            groundDistance(x[i - 1] as number, y[i - 1] as number, x[i] as number, y[i] as number),
    );
  }
  const kept = Array.from({ length: steps / every + 1 }, (_, k) => k * every);
  const pick = (values: number[]) => kept.map((i) => values[i] as number);
  return {
    full: createShape({ x, y, s }),
    lite: createShape({ x: pick(x), y: pick(y), s: pick(s) }),
  };
}

/** A train standing `rest` seconds at the share `at` of the track, then running to its end. */
function standingAt(shape: Shape, at: number, rest: number) {
  return buildMotionPlan({
    stops: [
      { s: shape.length * at, departure: rest },
      { s: shape.length, arrival: rest + 200 },
    ],
    dynamics: DYNAMICS,
    shapeLength: shape.length,
  });
}

function turnAt(path: Float32Array, i: number): number {
  const cos = Math.cos(((path[i + 1] as number) * Math.PI) / 180);
  const ax = ((path[i] as number) - (path[i - 3] as number)) * cos;
  const ay = (path[i + 1] as number) - (path[i - 2] as number);
  const bx = ((path[i + 3] as number) - (path[i] as number)) * cos;
  const by = (path[i + 4] as number) - (path[i + 1] as number);
  const a = Math.hypot(ax, ay);
  const b = Math.hypot(bx, by);
  if (a === 0 || b === 0) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (a * b)))) * 180) / Math.PI;
}

function largestTurn(path: Float32Array): number {
  let largest = 0;
  for (let i = 3; i + 3 < path.length; i += 3) largest = Math.max(largest, turnAt(path, i));
  return largest;
}

describe("the route of a train gliding onto its full shape", () => {
  const TRACKS = [arc(300, 10, 12), arc(900, 20, 8), arc(2000, 40, 5), arc(2000, 40, 20)];
  const PLACES = [0.08, 0.17, 0.26, 0.31, 0.33, 0.36, 0.44, 0.52, 0.55, 0.63, 0.71, 0.86];

  it("never turns back at the train in any frame of the glide", () => {
    let frames = 0;
    for (const track of TRACKS) {
      const route = shapeLonLat(track.full);
      for (const at of PLACES) {
        for (const rest of [0.5, 20]) {
          const fleet = new MotionFleet();
          const slot = fleet.add(track.lite, standingAt(track.lite, at, rest), 0);
          let now = 0.25;
          fleet.advance(now);
          expect(["glide", "swapped", "same"]).toContain(fleet.refine(slot, track.full));
          const splitter = new RouteSplitter();
          let hint = 0;
          for (let frame = 0; frame < 60 * 4; frame++) {
            now += 1 / 60;
            fleet.advance(now);
            hint = segmentAt(track.full, fleet.s[slot] as number, hint);
            const lon = lonOf(fleet.x[slot] as number);
            const lat = latOf(fleet.y[slot] as number);
            const { passed, ahead } = splitter.split(route, undefined, hint, lon, lat, 0);
            frames += 1;
            expect(largestTurn(passed)).toBeLessThanOrEqual(150);
            expect(largestTurn(ahead)).toBeLessThanOrEqual(150);
          }
        }
      }
    }
    expect(frames).toBe(TRACKS.length * PLACES.length * 2 * 240);
  });
});

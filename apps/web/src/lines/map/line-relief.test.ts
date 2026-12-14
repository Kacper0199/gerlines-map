import { describe, expect, it } from "vitest";
import { bandsOf } from "../bands.ts";
import { LINE_FIXTURE } from "../test-fixtures.ts";
import { densified, LineRelief, MAX_STEPS, profiled, reliefStep } from "./line-relief.ts";
import { lineScene } from "./line-scene.ts";

const { detail, profile } = LINE_FIXTURE;
const KM_OF_LAT = 1 / 111.32;

function scene() {
  const direction = detail.directions[0];
  const figures = profile.directions[0];
  const built = direction && figures && lineScene(direction, bandsOf(figures, "shares"));
  if (!built) throw new Error("the fixture has a measured track");
  return built;
}

describe("reliefStep", () => {
  it("holds within a zoom stage and never cuts a line into more than the most steps", () => {
    expect(reliefStep(120, 50_000)).toBe(reliefStep(130, 50_000));
    expect(reliefStep(128, 50_000)).toBe(512);
    expect(reliefStep(1, 10_000)).toBe(25);
    expect(reliefStep(5, 530_000)).toBe(530_000 / MAX_STEPS);
  });
});

describe("densified", () => {
  it("keeps every vertex and leaves no piece longer than the step", () => {
    const path = densified(
      [
        [10, 50],
        [10, 50 + KM_OF_LAT],
        [10, 50 + 1.1 * KM_OF_LAT],
      ],
      300,
    );
    expect(path).toHaveLength(6);
    expect(path[4]?.[1]).toBeCloseTo(50 + KM_OF_LAT, 12);
    expect(path[2]?.[1]).toBeCloseTo(50 + KM_OF_LAT / 2, 12);
  });
});

describe("profiled", () => {
  const path = [
    [10, 50],
    [10, 50 + 4 * KM_OF_LAT],
  ] as const;
  const heights = (profile: ReturnType<typeof profiled>) =>
    profile?.path.map((point) => Math.round(point[2]));

  it("goes down into a valley between two vertices instead of bridging it", () => {
    const valley = (_lon: number, lat: number) => Math.abs(lat - 50 - 2 * KM_OF_LAT) * 1e4;
    expect(heights(profiled(path, 1001, valley))).toEqual([180, 90, 0, 90, 180]);
  });

  it("takes the nearest known height where none is loaded, a held one before that", () => {
    const south = (_lon: number, lat: number) =>
      lat < 50 + 1.5 * KM_OF_LAT ? (lat - 50) * 1e4 : undefined;
    expect(heights(profiled(path, 1001, south))).toEqual([0, 90, 90, 90, 90]);
    const all = profiled(path, 1001, () => 700);
    expect(heights(profiled(path, 2001, () => undefined, all))).toEqual([700, 700, 700]);
  });

  it("is null while no height is known", () => {
    expect(profiled(path, 1000, () => undefined)).toBeNull();
  });
});

describe("LineRelief", () => {
  it("returns the flat scene itself without a relief or before its heights arrive", () => {
    const flat = scene();
    const relief = new LineRelief();
    expect(relief.of(flat, null, 100, 0)).toBe(flat);
    expect(relief.of(flat, () => undefined, 100, 0)).toBe(flat);
    expect(relief.of(flat, () => 5, 100, 1).relief).toBe(true);
    expect(relief.of(flat, null, 100, 1)).toBe(flat);
  });

  it("stands every foot, ring, gap and stop on the ground", () => {
    const lifted = new LineRelief().of(scene(), (lon) => lon * 10, 100, 0);
    for (const piece of [...lifted.walls, ...lifted.gaps]) {
      for (const [lon, , z] of piece.foot) expect(z).toBeCloseTo(lon * 10, 6);
    }
    for (const wall of lifted.walls) {
      for (const [lon, , z] of wall.ring) expect(Math.abs(z - lon * 10)).toBeLessThan(0.01);
    }
    for (const stop of lifted.stops) expect(stop.z).toBeCloseTo(stop.position[0] * 10, 9);
  });

  it("asks for heights only on another version, stage or scene, and keeps what did not move on screen", () => {
    const flat = scene();
    const relief = new LineRelief();
    let asked = 0;
    let height = 200;
    const ground = () => {
      asked++;
      return height;
    };
    const first = relief.of(flat, ground, 100, 0);
    const once = asked;
    expect(relief.of(flat, ground, 108, 0)).toBe(first);
    expect(asked).toBe(once);
    height = 220;
    expect(relief.of(flat, ground, 100, 1)).toBe(first);
    expect(asked).toBe(2 * once);
    height = 300;
    const moved = relief.of(flat, ground, 100, 2);
    expect(moved).not.toBe(first);
    expect(moved.line[0]?.[2]).toBe(300);
  });
});

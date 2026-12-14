import { describe, expect, it } from "vitest";
import { buildRailNetwork, type CountedShape, type LonLat, trafficClass } from "./rail-network.ts";

const LAT = 51;
const LON_PER_M = 1 / (111_320 * Math.cos((LAT * Math.PI) / 180));
const LAT_PER_M = 1 / 110_574;
const at = (x: number, y: number): LonLat => [10 + x * LON_PER_M, LAT + y * LAT_PER_M];
const straight = (y: number, from: number, to: number): LonLat[] => [at(from, y), at(to, y)];

function lengthKm(line: readonly LonLat[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1] as LonLat;
    const b = line[i] as LonLat;
    total += Math.hypot((b[0] - a[0]) / LON_PER_M, (b[1] - a[1]) / LAT_PER_M);
  }
  return total / 1000;
}

const linesOf = (shapes: CountedShape[]) =>
  buildRailNetwork(shapes).flatMap((group) => group.lines);
const totalKm = (shapes: CountedShape[]) =>
  linesOf(shapes).reduce((sum, line) => sum + lengthKm(line), 0);

describe("buildRailNetwork", () => {
  it("draws two tracks of one railway once and adds their trains", () => {
    const shapes = [
      { trips: 60, points: straight(0, 0, 20_000) },
      { trips: 55, points: straight(12, 20_000, 0) },
    ];
    expect(buildRailNetwork(shapes).map((group) => group.traffic)).toEqual([trafficClass(115)]);
    expect(linesOf(shapes)).toHaveLength(1);
    expect(totalKm(shapes)).toBeCloseTo(20, 0);
  });

  it("keeps a branch and joins it to the main line", () => {
    const lines = linesOf([
      { trips: 200, points: straight(0, 0, 20_000) },
      { trips: 10, points: [at(0, 0), at(10_000, 0), at(16_000, 6_000)] },
    ]);
    const side = lines.find((line) => line.some((point) => point[1] > LAT + 5_000 * LAT_PER_M));
    expect(side).toBeDefined();
    const start = (side as readonly LonLat[])[0] as LonLat;
    expect(Math.abs((start[1] - LAT) / LAT_PER_M)).toBeLessThan(60);
  });

  it("keeps lines that cross at an angle apart", () => {
    expect(
      totalKm([
        { trips: 20, points: straight(0, 0, 10_000) },
        { trips: 20, points: [at(5_000, -5_000), at(5_000, 5_000)] },
      ]),
    ).toBeGreaterThan(19.5);
  });

  it("thins a curve without shortening it", () => {
    const curve = Array.from({ length: 101 }, (_, i) => at(i * 100, 800 * Math.sin(i / 16)));
    const line = linesOf([{ trips: 5, points: curve }])[0] as readonly LonLat[];
    expect(line.length).toBeLessThan(40);
    expect(lengthKm(line)).toBeGreaterThan(0.99 * lengthKm(curve));
  });

  it("returns the classes from the quietest to the busiest", () => {
    expect(
      buildRailNetwork([
        { trips: 400, points: straight(0, 0, 10_000) },
        { trips: 5, points: straight(5_000, 0, 10_000) },
      ]).map((group) => group.traffic),
    ).toEqual([0, 3]);
  });
});

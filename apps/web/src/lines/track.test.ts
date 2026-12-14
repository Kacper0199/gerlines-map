import { describe, expect, it } from "vitest";
import { pointAt, scaledTo, sliceOf, type Track, trackOf } from "./track.ts";

const BEND = [
  [10, 50],
  [10.1, 50],
  [10.1, 50.1],
] as const;

function bend(): Track {
  const track = trackOf(BEND);
  if (!track) throw new Error("no track");
  return track;
}

describe("trackOf", () => {
  it("measures the ground metres at every vertex", () => {
    const track = bend();
    expect(track.along[0]).toBe(0);
    expect(track.along[1]).toBeCloseTo(7155, -1);
    expect(track.lengthM).toBeCloseTo(7155 + 11132, -1);
  });

  it("has no track for fewer than two points or no length", () => {
    expect(trackOf([[10, 50]])).toBeNull();
    expect(
      trackOf([
        [10, 50],
        [10, 50],
      ]),
    ).toBeNull();
  });
});

describe("pointAt", () => {
  it("stays on the pieces of the track, never on the chord across the bend", () => {
    const track = bend();
    for (let metres = 0; metres <= track.lengthM; metres += 250) {
      const [lon, lat] = pointAt(track, metres);
      const onFirst = Math.abs(lat - 50) < 1e-9 && lon >= 10 && lon <= 10.1;
      const onSecond = Math.abs(lon - 10.1) < 1e-9 && lat >= 50 && lat <= 50.1;
      expect(onFirst || onSecond).toBe(true);
    }
  });

  it("moves forward as the distance grows", () => {
    const track = bend();
    let before = -1;
    for (let metres = 0; metres <= track.lengthM; metres += 500) {
      const [lon, lat] = pointAt(track, metres);
      const progress = lon - 10 + (lat - 50);
      expect(progress).toBeGreaterThan(before);
      before = progress;
    }
  });

  it("clamps to the two ends", () => {
    const track = bend();
    expect(pointAt(track, -5)).toEqual([10, 50]);
    expect(pointAt(track, track.lengthM + 5)).toEqual([10.1, 50.1]);
  });
});

describe("sliceOf", () => {
  it("keeps the vertices between the two cuts", () => {
    const track = bend();
    const piece = sliceOf(track, 1000, track.lengthM - 1000);
    expect(piece).toHaveLength(3);
    expect(piece[1]).toEqual([10.1, 50]);
    expect(piece[0]?.[1]).toBe(50);
    expect(piece[2]?.[0]).toBe(10.1);
  });

  it("takes the cuts in either order", () => {
    const track = bend();
    expect(sliceOf(track, 5000, 1000)).toEqual(sliceOf(track, 1000, 5000));
  });
});

describe("scaledTo", () => {
  it("keeps the share of the length", () => {
    const track = bend();
    expect(scaledTo(track, 10_000, 20_000)).toBeCloseTo(track.lengthM / 2, 6);
    expect(scaledTo(track, 123, null)).toBe(123);
  });
});

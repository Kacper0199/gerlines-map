import { describe, expect, it } from "vitest";
import { MapBearing, needleTurn } from "./map-bearing.ts";

describe("MapBearing", () => {
  it("tells a watcher the bearing at once and each change after, and nothing once it stopped watching", () => {
    const bearing = new MapBearing();
    bearing.publish(30);
    const seen: number[] = [];
    const stop = bearing.watch((value) => seen.push(value));
    bearing.publish(30);
    bearing.publish(-45);
    stop();
    bearing.publish(10);
    expect(seen).toEqual([30, -45]);
    expect(bearing.bearing).toBe(10);
  });

  it("turns the needle against the map, so it points to north", () => {
    expect(needleTurn(0)).toBe("rotate(0deg)");
    expect(needleTurn(90)).toBe("rotate(-90deg)");
    expect(needleTurn(-30)).toBe("rotate(30deg)");
  });
});

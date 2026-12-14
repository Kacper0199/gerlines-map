import { describe, expect, it } from "vitest";
import { trip } from "./test-frames.ts";
import { TripsByShape } from "./trips-by-shape.ts";

describe("TripsByShape", () => {
  it("finds a trip by key and by the shape it needs, and moves it when its shape changes", () => {
    const trips = new TripsByShape();
    trips.add(trip(1, { shapeId: 7 }), 3);
    trips.add(trip(2, { shapeId: 7 }), 3);
    trips.add(trip(1, { shapeId: 8 }), 3);
    expect([trips.size, trips.has(1), trips.get(1)?.trip.shapeId]).toEqual([2, true, 8]);
    expect(trips.take("3/7").map((held) => held.trip.key)).toEqual([2]);
    expect(trips.take("3/7")).toEqual([]);
    expect([trips.size, [...trips.keys()]]).toEqual([1, [1]]);
  });

  it("names a shape on drop only when its last trip goes", () => {
    const trips = new TripsByShape();
    trips.add(trip(1, { shapeId: 7 }), 3);
    trips.add(trip(2, { shapeId: 7 }), 3);
    expect(trips.drop(1)).toBeUndefined();
    expect(trips.drop(9)).toBeUndefined();
    expect(trips.drop(2)).toBe("3/7");
    expect(trips.size).toBe(0);
  });
});

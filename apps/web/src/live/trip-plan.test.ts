import { createShape, planSpeed } from "@gerlines/geo";
import type { StopRecord, TripRecord } from "@gerlines/live-frame";
import { describe, expect, it } from "vitest";
import type { LoadedShape } from "./shape-store.ts";
import { planOfTrip } from "./trip-plan.ts";

const stop = (arrival: number, cancelled = false): StopRecord => ({
  arrival,
  departure: arrival,
  cancelled,
  realtime: true,
  s: null,
});

const trip: TripRecord = {
  key: 1,
  shapeId: 7,
  category: "hsr",
  realtime: true,
  cancelled: false,
  foreign: false,
  delay: 0,
  line: "41",
  trainNumber: 725,
  firstStop: 0,
  stops: [stop(1000), stop(1400, true), stop(1900)],
};

const terminus: LoadedShape = {
  id: "1:7",
  hash: "ab".repeat(8),
  shape: createShape({ x: [0, 12_000, 0], y: [0, 0, 8], s: [0, 12_000, 24_000] }),
  stops: Float64Array.of(0, 12_000, 24_000),
  length: 24_000,
};

describe("planOfTrip", () => {
  it("stops a train at a cancelled stop where its track reverses", () => {
    const plan = planOfTrip(trip, terminus);
    expect(plan?.legs.map((leg) => leg.s1)).toEqual([12_000, 24_000]);
    expect(planSpeed(plan as NonNullable<typeof plan>, 1400)).toBe(0);
  });

  it("runs a train through a cancelled stop where its track goes on", () => {
    const through: LoadedShape = {
      ...terminus,
      shape: createShape({ x: [0, 24_000], y: [0, 0], s: [0, 24_000] }),
    };
    const plan = planOfTrip(trip, through);
    expect(plan?.legs.map((leg) => leg.s1)).toEqual([24_000]);
  });
});

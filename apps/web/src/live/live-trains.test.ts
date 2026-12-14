import type { TripRecord } from "@gerlines/live-frame";
import { describe, expect, it, vi } from "vitest";
import { CAR_TRAIN_CAP, type CarFrame, type CarView } from "../cars/car-instances.ts";
import { modelForTrain, parseCatalog } from "../cars/catalog.ts";
import { liveryManifest, seriesManifest, testManifest } from "../cars/test-catalog.ts";
import type { Palette } from "../motion/frame.ts";
import type { ChainChanges } from "./chain.ts";
import { bearingOf, latOf, lonOf } from "./geometry.ts";
import { LiveTrains } from "./live-trains.ts";
import { glideLimit, REVEAL_MS } from "./shape-detail.ts";
import { ShapeStore, URGENT_PRIORITY } from "./shape-store.ts";
import {
  BOW_M,
  bowedPack,
  packSet,
  SHAPE_X0,
  SHAPE_Y,
  simplifiedSet,
  stop,
  straightPack,
  TIME_BASE,
  trip,
} from "./test-frames.ts";
import { liveKeyOf, liveTrainId } from "./train-ids.ts";
import { productsOf } from "./train-products.ts";
import { stopsOf } from "./trip-plan.ts";

const PALETTE: Palette = {
  fill: {
    hsr: [1, 1, 1],
    ld: [2, 2, 2],
    night: [3, 3, 3],
    rfast: [4, 4, 4],
    reg: [5, 5, 5],
    sbahn: [6, 6, 6],
    foreign: [7, 7, 7],
  },
  land: [9, 9, 9],
  delay: {
    ok: [11, 11, 11],
    minor: [12, 12, 12],
    major: [13, 13, 13],
    severe: [14, 14, 14],
    none: [15, 15, 15],
    foreign: [16, 16, 16],
  },
  operator: {
    db: [21, 21, 21],
    transdev: [22, 22, 22],
    kvvh: [23, 23, 23],
    netinera: [24, 24, 24],
    hlb: [25, 25, 25],
    sweg: [26, 26, 26],
    other: [29, 29, 29],
    unknown: [30, 30, 30],
  },
};

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function world(options: { packs?: number[]; sameGeometry?: boolean } = {}) {
  const loaded: string[] = [];
  const store = new ShapeStore({
    fetchPack: async (_epoch, id) =>
      straightPack(Number(id), 40_000, 3, options.sameGeometry ? 1 : Number(id)),
    onLoaded: (id) => loaded.push(id),
    now: () => 0,
  });
  const trains = new LiveTrains(store, PALETTE);
  for (const number of options.packs ?? []) store.request(3, number);
  return { store, trains, loaded };
}

function changes(
  changed: ReturnType<typeof trip>[],
  removed: number[] = [],
  reloaded = false,
): ChainChanges {
  return {
    time: 0,
    shapeEpoch: 3,
    reloaded,
    keys: reloaded ? new Set(changed.map((entry) => entry.key)) : null,
    changed,
    removed,
  };
}

const T0 = TIME_BASE;
const RUN = {
  stops: [stop(T0, T0 + 60), stop(T0 + 600, T0 + 660), stop(T0 + 1200, T0 + 1260), stop(T0 + 2400)],
};

function advanceTo(trains: LiveTrains, from: number, to: number, step = 1 / 30): void {
  for (let t = from; t <= to; t += step) trains.advance(t);
}

describe("stopsOf", () => {
  it("reads the shape's stops from firstStop and explicit arcs when given", () => {
    const plain = stopsOf(
      trip(1, { firstStop: 1, stops: [stop(10), stop(20, 30)] }),
      [0, 100, 200],
    );
    expect(plain.map((s) => s.s)).toEqual([100, 200]);
    expect(plain[1]).toMatchObject({ arrival: 20, departure: 30, cancelled: false });
    const explicit = stopsOf(
      trip(1, {
        stops: [
          { ...stop(10), s: 5 },
          { ...stop(20), s: 55 },
        ],
      }),
      [0, 100],
    );
    expect(explicit.map((s) => s.s)).toEqual([5, 55]);
  });

  it("fills an unknown arrival with the departure and the reverse", () => {
    const [first, second] = stopsOf(
      trip(1, {
        stops: [
          { arrival: null, departure: 10, cancelled: false, realtime: false, s: null },
          { arrival: 20, departure: null, cancelled: false, realtime: false, s: null },
        ],
      }),
      [0, 100],
    );
    expect(first).toMatchObject({ arrival: 10, departure: 10 });
    expect(second).toMatchObject({ arrival: 20, departure: 20 });
  });

  it("throws for a stop the shape does not have", () => {
    expect(() => stopsOf(trip(1, { firstStop: 3 }), [0, 100])).toThrow(RangeError);
  });
});

describe("ids and angles", () => {
  it("round-trips the live id and rejects foreign ids", () => {
    expect(liveKeyOf(liveTrainId(25714801))).toBe(25714801);
    expect(liveKeyOf("20261024_12:00_de-DELFI_a")).toBeNull();
    expect(liveKeyOf("live:0")).toBeNull();
    expect(liveKeyOf("live:1.5")).toBeNull();
    expect(liveKeyOf(null)).toBeNull();
  });

  it("converts mercator to degrees and tangents to compass bearings", () => {
    expect(lonOf(0)).toBe(0);
    expect(latOf(0)).toBe(0);
    expect(lonOf(20_037_508.342789244)).toBeCloseTo(180, 9);
    expect(latOf(6_800_000)).toBeCloseTo(52.0, 0);
    expect(bearingOf(1, 0)).toBeCloseTo(90, 9);
    expect(bearingOf(0, 1)).toBeCloseTo(0, 9);
    expect(bearingOf(-1, 0)).toBeCloseTo(-90, 9);
    expect(bearingOf(0, -1)).toBeCloseTo(180, 9);
  });
});

describe("LiveTrains", () => {
  it("draws a trip on its shape and moves it east along the track", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, RUN)]), T0 + 100);
    advanceTo(trains, T0 + 100, T0 + 400);
    const [normal] = trains.buildFrame({ includeIds: true }).groups;
    expect(normal?.count).toBe(1);
    expect(normal?.ids).toEqual([liveTrainId(1)]);
    const lon = normal?.positions[0] as number;
    const lat = normal?.positions[1] as number;
    expect(lat).toBeCloseTo(latOf(SHAPE_Y), 9);
    expect(lon).toBeGreaterThan(lonOf(SHAPE_X0));
    expect(lon).toBeLessThan(lonOf(SHAPE_X0 + 10_000 + 1));
    expect(normal?.iconAngles[0]).toBeCloseTo(-90, 3);
    expect(normal?.fillColors[3]).toBe(255);
    expect(normal?.positions).toBeInstanceOf(Float64Array);
  });

  it("never moves backwards and stays on the line while following the plan", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, RUN)]), T0 - 30);
    const lat = latOf(SHAPE_Y);
    const faults: string[] = [];
    let previous = Number.NEGATIVE_INFINITY;
    for (let t = T0 - 30; t <= T0 + 2500; t += 1 / 20) {
      trains.advance(t);
      const [frame] = trains.buildFrame({ includeIds: false }).groups;
      const lon = frame?.positions[0] as number;
      const at = frame?.positions[1] as number;
      if (!(lon >= previous - 1e-9)) faults.push(`t ${t - T0}: lon ${lon} after ${previous}`);
      if (!(Math.abs(at - lat) < 5e-10)) faults.push(`t ${t - T0}: lat ${at} off the line ${lat}`);
      if (faults.length > 20) break;
      previous = lon;
    }
    expect(faults).toEqual([]);
    expect(previous).toBeCloseTo(lonOf(SHAPE_X0 + 40_000), 4);
  });

  it("waits for a shape pack and adds the trip when it arrives", async () => {
    const { trains, store, loaded } = world();
    trains.apply(changes([trip(1, RUN)]), T0 + 100);
    expect(trains.size).toBe(0);
    expect(trains.waitingCount).toBe(1);
    expect(trains.stats().untracked).toBe(1);
    await settle();
    expect(store.get("3/7")).toBeDefined();
    for (const id of loaded) trains.onShapeLoaded(id, T0 + 101);
    expect(trains.size).toBe(1);
    expect(trains.waitingCount).toBe(0);
    expect(trains.stats()).toMatchObject({ trips: 1, untracked: 0 });
  });

  it("uses the newest plan of a waiting trip and forgets a removed one", async () => {
    const { trains, loaded } = world();
    trains.apply(changes([trip(1, RUN), trip(2, RUN)]), T0);
    trains.apply(changes([trip(1, { ...RUN, line: "RE 9" })], [2]), T0);
    await settle();
    for (const id of loaded) trains.onShapeLoaded(id, T0 + 1);
    expect(trains.size).toBe(1);
    expect(trains.entry(1)?.trip.line).toBe("RE 9");
    expect(trains.entry(2)).toBeUndefined();
  });

  it("counts a trip whose shape the server does not have and does not draw it", async () => {
    const store = new ShapeStore({
      fetchPack: async () => null,
      onLoaded: () => undefined,
      now: () => 0,
    });
    const trains = new LiveTrains(store, PALETTE);
    trains.apply(changes([trip(1, RUN)]), T0);
    await settle();
    trains.apply(changes([trip(2, RUN)]), T0 + 1);
    expect(trains.size).toBe(0);
    expect(trains.stats().untracked).toBeGreaterThanOrEqual(1);
    expect(trains.failedCount).toBe(1);
  });

  it("stops waiting for a pack the server turns out not to have and counts the trip as without a shape", async () => {
    let trains: LiveTrains | undefined;
    const store = new ShapeStore({
      fetchPack: async (_epoch, id) => (Number(id) === 7 ? straightPack(7) : null),
      onLoaded: (id) => trains?.onShapeLoaded(id, T0),
      onMissing: (id) => trains?.onShapeMissing(id),
      now: () => 0,
    });
    trains = new LiveTrains(store, PALETTE);
    trains.apply(changes([trip(1, RUN), trip(2, { ...RUN, shapeId: 55 })]), T0);
    expect(trains.waitingCount).toBe(2);
    await settle();
    expect([trains.size, trains.waitingCount, trains.failedCount]).toEqual([1, 0, 1]);
    expect(trains.stats()).toMatchObject({ trips: 1, untracked: 1 });
  });

  it("draws a trip without a track once a later set holds its shape: absent in set N, present in N+1", async () => {
    let trains: LiveTrains | undefined;
    const store = new ShapeStore({
      fetchPack: async () => null,
      onLoaded: (id) => trains?.onShapeLoaded(id, T0),
      onMissing: (id) => trains?.onShapeMissing(id),
      now: () => 0,
    });
    trains = new LiveTrains(store, PALETTE);
    const first = store.loadSets(3, [async () => packSet([8], [7])]);
    trains.apply(changes([trip(1, RUN)]), T0);
    expect(trains.waitingCount).toBe(1);
    await first;
    expect([trains.size, trains.waitingCount, trains.failedCount]).toEqual([0, 0, 1]);
    await store.loadSets(3, [async () => packSet([7])]);
    expect([trains.size, trains.waitingCount, trains.failedCount]).toEqual([1, 0, 0]);
    expect(trains.entry(1)?.shapeId).toBe("3/7");
    expect(trains.stats()).toMatchObject({ trips: 1, untracked: 0 });
  });

  it("knows a trip the frames hold without a track, whenever its pack turned out missing, until it is removed", async () => {
    let trains: LiveTrains | undefined;
    const store = new ShapeStore({
      fetchPack: async () => null,
      onLoaded: () => undefined,
      onMissing: (id) => trains?.onShapeMissing(id),
      now: () => 0,
    });
    trains = new LiveTrains(store, PALETTE);
    trains.apply(changes([trip(1, RUN)]), T0);
    await settle();
    trains.apply(changes([trip(2, RUN)]), T0 + 1);
    expect([trains.size, trains.waitingCount, trains.failedCount]).toEqual([0, 0, 2]);
    expect([trains.holds(1), trains.holds(2)]).toEqual([false, false]);
    expect([trains.knows(1), trains.knows(2)]).toEqual([true, true]);
    trains.apply(changes([], [1, 2]), T0 + 2);
    expect([trains.knows(1), trains.knows(2)]).toEqual([false, false]);
  });

  it("keeps a drawn train on its old shape and counts it as shown when the pack of its new shape turns out missing", async () => {
    let trains: LiveTrains | undefined;
    const store = new ShapeStore({
      fetchPack: async (_epoch, id) => (Number(id) === 7 ? straightPack(7) : null),
      onLoaded: () => undefined,
      onMissing: (id) => trains?.onShapeMissing(id),
      now: () => 0,
    });
    trains = new LiveTrains(store, PALETTE);
    store.request(3, 7);
    await settle();
    trains.apply(changes([trip(1, RUN)]), T0);
    trains.apply(changes([trip(1, { ...RUN, shapeId: 55 })]), T0 + 1);
    expect(trains.waitingCount).toBe(1);
    await settle();
    expect([trains.size, trains.waitingCount, trains.failedCount]).toEqual([1, 0, 0]);
    expect(trains.entry(1)?.shapeId).toBe("3/7");
    expect(trains.stats()).toMatchObject({ trips: 1, untracked: 0 });
    trains.apply(changes([trip(1, { ...RUN, shapeId: 55, realtime: true })]), T0 + 2);
    expect([trains.size, trains.waitingCount, trains.failedCount]).toEqual([1, 0, 0]);
    expect(trains.stats()).toMatchObject({ trips: 1, untracked: 0 });
    trains.apply(changes([trip(2, { ...RUN, shapeId: 55 })]), T0 + 3);
    expect(trains.stats()).toMatchObject({ trips: 1, untracked: 1 });
    expect(trains.failedCount).toBe(1);
  });

  it("does not draw a trip whose stops the shape cannot place", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, { ...RUN, firstStop: 9 })]), T0);
    expect(trains.size).toBe(0);
    expect(trains.failedCount).toBe(1);
  });

  it("does not draw a cancelled trip and removes one that becomes cancelled", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, RUN)]), T0);
    expect(trains.size).toBe(1);
    trains.apply(changes([trip(1, { ...RUN, cancelled: true })]), T0 + 1);
    expect(trains.size).toBe(0);
  });

  it("updates a plan in place and keeps one slot per key", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, RUN)]), T0);
    const slot = trains.entry(1)?.slot;
    advanceTo(trains, T0, T0 + 100);
    trains.apply(changes([trip(1, { ...RUN, realtime: true })]), T0 + 100);
    expect(trains.entry(1)?.slot).toBe(slot);
    expect(trains.size).toBe(1);
    expect(trains.updates).toBe(1);
    expect(trains.stats().realtime).toBe(1);
  });

  it("moves a train to another shape with a crossfade and moves its shape reference", async () => {
    const { trains, store } = world({ packs: [7, 8] });
    await settle();
    trains.apply(changes([trip(1, RUN)]), T0);
    advanceTo(trains, T0, T0 + 50);
    trains.apply(changes([trip(1, { ...RUN, shapeId: 8 })]), T0 + 50);
    expect(trains.entry(1)?.shapeId).toBe("3/8");
    expect(trains.crossfades.shape).toBe(1);
    const references = (store as unknown as { references: Map<string, number> }).references;
    expect([...references.keys()]).toEqual(["3/8"]);
  });

  it("lets a train that has not left its origin appear at the next stop when the origin is cancelled", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, RUN)]), T0 - 300);
    advanceTo(trains, T0 - 300, T0 - 200);
    const slot = trains.entry(1)?.slot ?? 0;
    expect(trains.fleet.s[slot]).toBe(0);
    const cancelledOrigin = { ...stop(T0, T0 + 60), cancelled: true };
    trains.apply(changes([trip(1, { stops: [cancelledOrigin, ...RUN.stops.slice(1)] })]), T0 - 200);
    expect(trains.crossfades.start).toBe(1);
    expect(trains.crossfades.distance).toBe(0);
    const between: number[] = [];
    for (let t = T0 - 200; t <= T0 - 150; t += 1 / 30) {
      trains.advance(t);
      const s = trains.fleet.s[slot] as number;
      if ((trains.fleet.alpha[slot] as number) > 0 && s !== 0 && s !== 10_000) between.push(s);
    }
    expect(between).toEqual([]);
    expect(trains.fleet.s[slot]).toBe(10_000);
    expect(trains.fleet.alpha[slot]).toBe(1);
  });

  it("keeps an old shape's train drawn while the pack of its new shape is loading", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, RUN)]), T0);
    trains.apply(changes([trip(1, { ...RUN, shapeId: 55 })]), T0 + 1);
    expect(trains.size).toBe(1);
    expect(trains.waitingCount).toBe(1);
    expect(trains.entry(1)?.shapeId).toBe("3/7");
  });

  it("does not count a drawn train as untracked while it waits for the pack of a new shape", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, RUN), trip(2, RUN)]), T0);
    trains.apply(changes([trip(1, { ...RUN, shapeId: 55 })]), T0 + 1);
    expect(trains.waitingCount).toBe(1);
    expect(trains.stats().untracked).toBe(0);
    trains.apply(changes([trip(3, { ...RUN, shapeId: 99 })]), T0 + 2);
    expect(trains.stats().untracked).toBe(1);
  });

  it("keeps the slot without a crossfade when the new shape has the same geometry", async () => {
    const { trains, store } = world({ packs: [7, 8], sameGeometry: true });
    await settle();
    trains.apply(changes([trip(1, RUN)]), T0);
    advanceTo(trains, T0, T0 + 50);
    const before = trains.fleet.s[trains.entry(1)?.slot ?? 0];
    trains.apply(changes([trip(1, { ...RUN, shapeId: 8 })]), T0 + 50);
    expect(trains.entry(1)?.shapeId).toBe("3/8");
    expect(trains.crossfades.shape).toBe(0);
    expect(trains.fleet.s[trains.entry(1)?.slot ?? 0]).toBe(before);
    const references = (store as unknown as { references: Map<string, number> }).references;
    expect([...references.keys()]).toEqual(["3/8"]);
  });

  it("does not draw a bus or a trip without a category and counts it as not shown", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(
      changes([
        trip(1, RUN),
        trip(2, { ...RUN, category: "bus" }),
        trip(3, { ...RUN, category: "unknown" }),
      ]),
      T0,
    );
    expect(trains.size).toBe(1);
    expect(trains.stats().counts.reg).toBe(1);
    expect(trains.stats().untracked).toBe(2);
    trains.apply(changes([trip(1, { ...RUN, category: "bus" })]), T0 + 1);
    expect(trains.size).toBe(0);
    expect(trains.stats().untracked).toBe(3);
  });

  it("removes trips a reload no longer holds, including leftovers of a failed follow", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, RUN), trip(2, RUN), trip(3, RUN)]), T0);
    trains.apply(changes([trip(2, RUN)], [], true), T0 + 1);
    expect([trains.entry(1), trains.entry(2), trains.entry(3)].map((e) => e !== undefined)).toEqual(
      [false, true, false],
    );
  });

  it("clears every train, waiting one and failed one, and frees their shapes", async () => {
    const { trains, store } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, RUN), trip(2, { ...RUN, firstStop: 9 })]), T0);
    trains.apply(changes([trip(3, { ...RUN, shapeId: 99 })]), T0);
    expect([trains.size, trains.failedCount, trains.waitingCount]).toEqual([1, 1, 1]);
    trains.clear();
    expect([trains.size, trains.failedCount, trains.waitingCount]).toEqual([0, 0, 0]);
    expect((store as unknown as { references: Map<string, number> }).references.size).toBe(0);
    trains.apply(changes([trip(1, RUN)]), T0 + 1);
    expect(trains.size).toBe(1);
  });

  it("frees a shape reference when a train goes", async () => {
    const { trains, store } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, RUN)]), T0);
    trains.apply(changes([], [1]), T0 + 1);
    const capacityStore = store as unknown as { references: Map<string, number> };
    expect(capacityStore.references.size).toBe(0);
  });

  it("orders groups by draw order, puts night trains in the hollow group and hides categories", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(
      changes([
        trip(1, { ...RUN, category: "hsr" }),
        trip(2, { ...RUN, category: "reg" }),
        trip(3, { ...RUN, category: "night" }),
        trip(4, { ...RUN, category: "ld", foreign: true }),
      ]),
      T0 + 100,
    );
    advanceTo(trains, T0 + 100, T0 + 102);
    const { groups } = trains.buildFrame({ includeIds: true });
    expect(groups[0]?.ids).toEqual(["live:4", "live:2", "live:1"]);
    expect(groups[1]?.ids).toEqual(["live:3"]);
    expect(groups[1]?.hollow).toBe(true);
    expect(groups[0]?.sizes[0]).toBeCloseTo(0.8);
    expect(groups[0]?.sizes[2]).toBeCloseTo(1.25);
    const foreignAlpha = groups[0]?.fillColors[3] as number;
    expect(foreignAlpha).toBeLessThanOrEqual(Math.round(255 * 0.7));
    expect(Array.from(groups[0]?.fillColors.subarray(0, 3) ?? [])).toEqual([7, 7, 7]);
    expect(Array.from(groups[1]?.fillColors.subarray(0, 3) ?? [])).toEqual([9, 9, 9]);
    expect(Array.from(groups[1]?.lineColors.subarray(0, 3) ?? [])).toEqual([3, 3, 3]);
    const version = trains.idsVersion;
    trains.setHiddenCategories(["hsr", "night"]);
    expect(trains.idsVersion).toBeGreaterThan(version);
    const hidden = trains.buildFrame({ includeIds: true }).groups;
    expect(hidden[0]?.ids).toEqual(["live:4", "live:2"]);
    expect(hidden[1]?.count).toBe(0);
  });

  it("describes the selected train and its route", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(5, RUN)]), T0 + 700);
    advanceTo(trains, T0 + 700, T0 + 900);
    expect(trains.buildFrame({ includeIds: false }).selected).toBeNull();
    trains.select(5);
    const { selected } = trains.buildFrame({ includeIds: false });
    expect(selected?.id).toBe("live:5");
    expect(selected?.legKey).toBe("3/7");
    expect(selected?.vertex).toBeGreaterThanOrEqual(10);
    expect(selected?.vertex).toBeLessThanOrEqual(20);
    expect(selected?.bearing).toBeCloseTo(90, 3);
    const route = trains.selectedRoute();
    expect(route?.path.length).toBe(82);
    expect(route?.legKey).toBe("3/7");
    expect(Array.from(route?.stops?.vertices ?? [])).toEqual([0, 10, 20, 40]);
    expect(route?.stops?.firstStop).toBe(0);
    trains.apply(changes([], [5]), T0 + 901);
    expect(trains.buildFrame({ includeIds: false }).selected).toBeNull();
    expect(trains.selectedRoute()).toBeNull();
  });
});

describe("LiveTrains.selectedRoute stops", () => {
  it("places every stop of the shape even when the plan holds only the stops ahead", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    const ahead = {
      stops: [stop(T0, T0 + 60), stop(T0 + 600, T0 + 660), stop(T0 + 1800)],
      firstStop: 1,
    };
    trains.apply(changes([trip(5, ahead)]), T0 + 100);
    advanceTo(trains, T0 + 100, T0 + 200);
    trains.select(5);
    const stops = trains.selectedRoute()?.stops;
    expect(Array.from(stops?.vertices ?? [])).toEqual([0, 10, 20, 40]);
    expect(stops?.firstStop).toBe(1);
    expect(Array.from(stops?.arrivals ?? [])).toEqual([T0, T0 + 600, T0 + 1800]);
    expect(Array.from(stops?.departures ?? [])).toEqual([T0 + 60, T0 + 660, T0 + 1800]);
  });

  it("has no stop positions for a trip with explicit arcs", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    const explicit = {
      stops: [
        { ...stop(T0, T0 + 60), s: 0 },
        { ...stop(T0 + 1800), s: 40_000 },
      ],
    };
    trains.apply(changes([trip(5, explicit)]), T0 + 100);
    advanceTo(trains, T0 + 100, T0 + 200);
    trains.select(5);
    expect(trains.selectedRoute()?.stops).toBeUndefined();
  });
});

describe("LiveTrains.buildCars", () => {
  const catalog = parseCatalog(testManifest());
  const SELECTION: [number, number, number] = [255, 176, 0];
  const view = (overrides: Partial<CarView> = {}): CarView => ({
    zoom: 17,
    centerX: SHAPE_X0 + 5_000,
    centerY: SHAPE_Y,
    radiusM: 20_000,
    fineRadiusM: 20_000,
    ...overrides,
  });
  const colourOf = (frame: ReturnType<LiveTrains["buildCars"]>, key: number) => {
    const instances = frame.meshes.find((entry) => entry.trainKeys.includes(key));
    const index = instances?.trainKeys.indexOf(key) ?? -1;
    return Array.from(instances?.colors.subarray(4 * index, 4 * index + 4) ?? []);
  };

  async function running(
    categories: Record<number, Parameters<typeof trip>[1] & object>,
  ): Promise<LiveTrains> {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(
      changes(
        Object.entries(categories).map(([key, extra]) => trip(Number(key), { ...RUN, ...extra })),
      ),
      T0 + 700,
    );
    advanceTo(trains, T0 + 700, T0 + 760);
    return trains;
  }

  it("places each shown train as the generic model of its frame category and skips categories without one", async () => {
    const trains = await running({
      1: { category: "hsr" },
      2: { category: "sbahn" },
      3: { category: "rfast" },
    });
    const frame = trains.buildCars(catalog, view(), SELECTION);
    expect([...frame.trainKeys].sort()).toEqual([1, 2]);
    expect(frame.meshes.map((entry) => entry.mesh).sort()).toEqual([
      "generic-hsr/bogie-a",
      "generic-hsr/end",
      "generic-sbahn/bogie-a",
      "generic-sbahn/bogie-j",
      "generic-sbahn/end",
    ]);
    expect(colourOf(frame, 1).slice(0, 3)).toEqual([1, 1, 1]);
    expect(colourOf(frame, 2).slice(0, 3)).toEqual([6, 6, 6]);
  });

  it("places a train of a series the forge has as that series' model, coupled by its units", async () => {
    const trains = await running({
      1: { category: "hsr", series: "db-412", operator: "db-fernverkehr-ag", units: null },
      2: { category: "sbahn", series: "db-423", operator: null, units: 2 },
      3: { category: "hsr", series: "db-401", operator: null, units: null },
    });
    const frame = trains.buildCars(parseCatalog(seriesManifest()), view(), SELECTION);
    expect([...frame.trainKeys].sort()).toEqual([1, 2, 3]);
    const meshes = frame.meshes.map((entry) => entry.mesh);
    expect(meshes).toContain("db-412-7/end");
    expect(meshes).not.toContain("db-412-12/end");
    expect(meshes).toContain("generic-hsr/end");
    const sbahn = frame.meshes.find((entry) => entry.mesh === "db-423/end");
    expect(sbahn?.trainKeys.filter((key) => key === 2)).toHaveLength(4);
  });

  it("paints each series train in the livery of its operator, the neutral row for any other", async () => {
    const trains = await running({
      1: { category: "hsr", series: "db-412", operator: "db-fernverkehr-ag", units: null },
      2: { category: "hsr", series: "db-412", operator: "some-bahn", units: null },
      3: { category: "sbahn", series: "db-423", operator: "db-regio-ag-nrw", line: "S1", units: 1 },
      4: { category: "sbahn", series: "db-423", operator: "db-regio-ag-nrw", line: "S6", units: 1 },
      5: { category: "sbahn", series: "db-423", operator: null, units: 1 },
      6: { category: "hsr", series: "db-401", operator: "db-fernverkehr-ag", units: null },
    });
    const frame = trains.buildCars(parseCatalog(liveryManifest()), view(), SELECTION);
    const rowOf = (key: number) => {
      const instances = frame.meshes.find((entry) => entry.trainKeys.includes(key));
      return instances?.liveryRows[instances.trainKeys.indexOf(key)];
    };
    expect([1, 2, 3, 4, 5, 6].map(rowOf)).toEqual([2, 0, 4, 3, 0, 0]);
  });

  it("chooses the livery by the day of the plan clock", async () => {
    const trains = await running({
      1: { category: "hsr", series: "db-412", operator: "db-fernverkehr-ag", units: null },
    });
    const manifest = liveryManifest();
    const dated = {
      ...manifest,
      liveries: {
        ...manifest.liveries,
        rules: manifest.liveries.rules.map((rule) =>
          rule.livery === "ice" ? { ...rule, validFrom: "2026-11-09" } : rule,
        ),
      },
    };
    const rowAt = (isoDay: string) => {
      const frame = trains.buildCars(
        parseCatalog(dated),
        view(),
        SELECTION,
        0,
        Date.parse(`${isoDay}T12:00:00Z`) / 1000,
      );
      return frame.meshes.find((entry) => entry.trainKeys.includes(1))?.liveryRows[0];
    };
    expect([rowAt("2026-11-08"), rowAt("2026-11-09")]).toEqual([0, 2]);
  });

  it("chooses the livery of each of 1,500 trains in view once, then reuses it every frame until the day or the catalogue changes", {
    timeout: 60_000,
  }, async () => {
    const operators = ["db-fernverkehr-ag", "db-regio-ag-nrw", "db-regio-ag-bayern", "some-bahn"];
    const trains = await running(
      Object.fromEntries(
        Array.from({ length: 1_500 }, (_, i) => [
          i + 1,
          {
            category: i % 2 ? ("hsr" as const) : ("sbahn" as const),
            series: i % 2 ? "db-412" : "db-423",
            operator: operators[i % operators.length] as string,
            line: i % 3 ? "S1" : "S6",
            units: 1,
          },
        ]),
      ),
    );
    const liveried = parseCatalog(liveryManifest());
    let choices = 0;
    const counting = (): ReturnType<typeof parseCatalog> => ({
      ...liveried,
      liveries: {
        rowFor: (trip, day) => {
          choices += 1;
          return liveried.liveries.rowFor(trip, day);
        },
      },
    });
    const noon = (isoDay: string) => Date.parse(`${isoDay}T12:00:00Z`) / 1000;
    const choicesOf = (catalog: ReturnType<typeof parseCatalog>, isoDay: string, frames = 1) => {
      choices = 0;
      let frame = trains.buildCars(catalog, view(), SELECTION, 0, noon(isoDay));
      for (let i = 1; i < frames; i += 1) {
        frame = trains.buildCars(catalog, view(), SELECTION, i / 60, noon(isoDay) + i / 60);
      }
      return { choices, frame };
    };
    const rowsOf = (frame: ReturnType<LiveTrains["buildCars"]>) =>
      frame.meshes.flatMap((entry) => [...entry.liveryRows]);
    const catalog = counting();
    const cold = choicesOf(catalog, "2026-11-08");
    expect(cold.frame.trainKeys).toHaveLength(CAR_TRAIN_CAP);
    expect(cold.choices).toBe(1_500);
    const warm = choicesOf(catalog, "2026-11-08", 40);
    expect(warm.choices).toBe(0);
    expect(rowsOf(warm.frame)).toEqual(rowsOf(cold.frame));
    expect(choicesOf(catalog, "2026-11-09").choices).toBe(1_500);
    expect(choicesOf(catalog, "2026-11-09", 40).choices).toBe(0);
    expect(choicesOf(counting(), "2026-11-09").choices).toBe(1_500);
  });

  it("leaves out hidden categories, trains outside the radius and trains at alpha 0", async () => {
    const trains = await running({ 1: { category: "hsr" }, 2: { category: "sbahn" } });
    trains.setHiddenCategories(["hsr"]);
    expect([...trains.buildCars(catalog, view(), SELECTION).trainKeys]).toEqual([2]);
    trains.setHiddenCategories([]);
    expect(
      trains.buildCars(catalog, view({ radiusM: 100, centerX: SHAPE_X0 - 500_000 }), SELECTION)
        .trainKeys,
    ).toHaveLength(0);
    const fresh = world({ packs: [7] });
    await settle();
    fresh.trains.apply(changes([trip(9, { ...RUN, category: "hsr" })]), T0 + 700);
    const zero = fresh.trains.buildCars(catalog, view(), SELECTION);
    expect([...zero.trainKeys]).toEqual([]);
  });

  it("keeps a train dwelling at its first stop a chevron until its whole consist lies on the shape (D-055)", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(changes([trip(1, { ...RUN, category: "hsr" })]), T0 - 20);
    const atOrigin = view({ centerX: SHAPE_X0, radiusM: 5_000, fineRadiusM: 5_000 });
    advanceTo(trains, T0 - 20, T0 + 30);
    const dwelling = trains.entry(1);
    expect(trains.fleet.alive[dwelling?.slot as number]).toBe(1);
    expect(trains.fleet.s[dwelling?.slot as number]).toBe(0);
    expect(trains.fleet.alpha[dwelling?.slot as number]).toBeGreaterThan(0);
    expect(trains.buildCars(catalog, atOrigin, SELECTION).trainKeys).toHaveLength(0);
    const slot = dwelling?.slot as number;
    const length = modelForTrain(catalog, dwelling?.trip as TripRecord)?.consist.length as number;
    advanceTo(trains, T0 + 30, T0 + 200);
    expect(trains.fleet.s[slot] as number).toBeGreaterThan(length);
    expect([...trains.buildCars(catalog, atOrigin, SELECTION).trainKeys]).toEqual([1]);
  });

  it("paints the selected train's mode band in the selection colour", async () => {
    const trains = await running({ 1: { category: "hsr" }, 2: { category: "hsr" } });
    trains.select(2);
    const frame = trains.buildCars(catalog, view(), SELECTION);
    expect(colourOf(frame, 2).slice(0, 3)).toEqual(SELECTION);
    expect(colourOf(frame, 1).slice(0, 3)).toEqual([1, 1, 1]);
  });

  it("returns no cars before the cars fade in", async () => {
    const trains = await running({ 1: { category: "hsr" } });
    const frame = trains.buildCars(catalog, view({ zoom: 13 }), SELECTION);
    expect(frame.meshes).toEqual([]);
    expect(frame.fade).toBe(0);
  });
});

describe("chevron fade of car-drawn trains (writeGroup)", () => {
  const cars = (
    drawn: number[],
    placed: number[],
    fade: number,
    blends = drawn.map(() => 1),
  ): CarFrame => ({
    meshes: [],
    trainKeys: Int32Array.from(placed),
    drawnKeys: Int32Array.from(drawn),
    blends: Float32Array.from(blends),
    wanted: [],
    fade,
  });

  async function fleet(): Promise<LiveTrains> {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(
      changes([trip(1, RUN), trip(2, RUN), trip(3, { ...RUN, category: "ld", foreign: true })]),
      T0 + 700,
    );
    advanceTo(trains, T0 + 700, T0 + 760);
    return trains;
  }

  const alphas = (trains: LiveTrains, frameCars?: CarFrame): Record<string, number> => {
    const group = trains.buildFrame({ includeIds: true, cars: frameCars }).groups[0];
    return Object.fromEntries(
      (group?.ids ?? []).map((id, i) => [id, group?.fillColors[4 * i + 3] as number]),
    );
  };

  it("fades only the chevrons of trains drawn as cars, by one minus the car fade", async () => {
    const trains = await fleet();
    expect(alphas(trains)).toEqual({ "live:1": 255, "live:2": 255, "live:3": 179 });
    expect(alphas(trains, cars([2], [2], 0.25))).toEqual({
      "live:1": 255,
      "live:2": 191,
      "live:3": 179,
    });
    expect(alphas(trains, cars([2], [2], 1))).toEqual({
      "live:1": 255,
      "live:2": 0,
      "live:3": 179,
    });
  });

  it("keeps the chevron of a train placed but not drawn (meshes missing) and at fade 0", async () => {
    const trains = await fleet();
    const plain = { "live:1": 255, "live:2": 255, "live:3": 179 };
    expect(alphas(trains, cars([], [1, 2], 1))).toEqual(plain);
    expect(alphas(trains, cars([2], [1, 2], 0))).toEqual(plain);
  });

  it("hands a train over with its own blend, so a newly complete train does not pop", async () => {
    const trains = await fleet();
    expect(alphas(trains, cars([2], [2], 1, [0.5]))["live:2"]).toBe(128);
    expect(alphas(trains, cars([2], [2], 0.5, [0.5]))["live:2"]).toBe(191);
    expect(alphas(trains, cars([2], [2], 1, [0]))["live:2"]).toBe(255);
  });

  it("scales the foreign opacity with the car fade", async () => {
    const trains = await fleet();
    expect(alphas(trains, cars([3], [3], 0.5))["live:3"]).toBe(89);
  });
});

describe("LiveTrains colour modes", () => {
  const fillOf = (group: { fillColors: Uint8Array } | undefined, index: number) =>
    Array.from(group?.fillColors.subarray(4 * index, 4 * index + 3) ?? []);

  async function mixed() {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(
      changes([
        trip(1, { ...RUN, category: "hsr", realtime: true, delay: 0 }),
        trip(2, { ...RUN, category: "reg", realtime: true, delay: 400 }),
        trip(3, { ...RUN, category: "sbahn", realtime: true, delay: 1000 }),
        trip(4, { ...RUN, category: "rfast", realtime: false }),
        trip(5, { ...RUN, category: "ld", foreign: true, realtime: true, delay: 2000 }),
        trip(6, { ...RUN, category: "night", realtime: true, delay: 200 }),
      ]),
      T0 + 100,
    );
    advanceTo(trains, T0 + 100, T0 + 102);
    return trains;
  }

  it("keeps the category colours until the delay mode is chosen", async () => {
    const trains = await mixed();
    const { groups } = trains.buildFrame({ includeIds: true });
    expect(groups[0]?.ids).toEqual(["live:5", "live:2", "live:4", "live:3", "live:1"]);
    expect(fillOf(groups[0], 1)).toEqual([5, 5, 5]);
  });

  it("colours every train by its delay class and draws the worse ones on top", async () => {
    const trains = await mixed();
    trains.setColourMode("delay");
    const { groups } = trains.buildFrame({ includeIds: true });
    expect(groups[0]?.ids).toEqual(["live:5", "live:4", "live:1", "live:2", "live:3"]);
    expect(groups[0]?.ids?.map((_, index) => fillOf(groups[0], index))).toEqual([
      [16, 16, 16],
      [15, 15, 15],
      [11, 11, 11],
      [13, 13, 13],
      [14, 14, 14],
    ]);
    expect(Array.from(groups[1]?.lineColors.subarray(0, 3) ?? [])).toEqual([12, 12, 12]);
  });

  it("changes the ids version when the mode changes so the page redraws the order", async () => {
    const trains = await mixed();
    const version = trains.idsVersion;
    trains.setColourMode("delay");
    expect(trains.idsVersion).toBeGreaterThan(version);
    trains.setColourMode("delay");
    expect(trains.idsVersion).toBe(version + 1);
  });

  it("counts the domestic trains per delay class and the foreign ones apart", async () => {
    const trains = await mixed();
    expect(trains.stats().delayCounts).toEqual({
      ok: 1,
      minor: 1,
      major: 1,
      severe: 1,
      none: 1,
      foreign: 1,
    });
  });

  it("follows a delay that changes in a later frame without a new order", async () => {
    const trains = await mixed();
    trains.setColourMode("delay");
    trains.apply(
      changes([trip(2, { ...RUN, category: "reg", realtime: true, delay: 1000 })]),
      T0 + 110,
    );
    expect(trains.stats().delayCounts).toMatchObject({ major: 0, severe: 2 });
    const { groups } = trains.buildFrame({ includeIds: true });
    expect(groups[0]?.ids?.slice(-2).sort()).toEqual(["live:2", "live:3"]);
  });
});

describe("LiveTrains operator colour mode", () => {
  const fillOf = (group: { fillColors: Uint8Array } | undefined, index: number) =>
    Array.from(group?.fillColors.subarray(4 * index, 4 * index + 3) ?? []);

  async function operators() {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(
      changes([
        trip(1, { ...RUN, category: "reg", operator: "db-regio-ag-nrw" }),
        trip(2, { ...RUN, category: "reg", operator: "db-fernverkehr-ag" }),
        trip(3, { ...RUN, category: "reg", operator: "nordwestbahn" }),
        trip(4, { ...RUN, category: "reg", operator: "vlexx" }),
        trip(5, { ...RUN, category: "reg", operator: null }),
        trip(6, { ...RUN, category: "reg" }),
        trip(7, { ...RUN, category: "hsr", operator: "oesterreichische-bundesbahnen" }),
        trip(8, { ...RUN, category: "night", operator: "hessische-landesbahn-gmbh" }),
      ]),
      T0 + 100,
    );
    advanceTo(trains, T0 + 100, T0 + 102);
    return trains;
  }

  it("colours every train by the group of its operator and draws the smaller groups on top", async () => {
    const trains = await operators();
    trains.setColourMode("operator");
    const { groups } = trains.buildFrame({ includeIds: true });
    expect(groups[0]?.ids).toEqual([
      "live:5",
      "live:6",
      "live:4",
      "live:7",
      "live:1",
      "live:2",
      "live:3",
    ]);
    expect(groups[0]?.ids?.map((_, index) => fillOf(groups[0], index))).toEqual([
      [30, 30, 30],
      [30, 30, 30],
      [29, 29, 29],
      [29, 29, 29],
      [21, 21, 21],
      [21, 21, 21],
      [22, 22, 22],
    ]);
    expect(Array.from(groups[1]?.lineColors.subarray(0, 3) ?? [])).toEqual([25, 25, 25]);
  });

  it("shows a train without an operator as unknown, never as other", async () => {
    const trains = await operators();
    expect(trains.stats().operatorCounts).toEqual({
      db: 2,
      transdev: 1,
      netinera: 0,
      kvvh: 0,
      hlb: 1,
      sweg: 0,
      other: 2,
      unknown: 2,
    });
  });

  it("draws Other and Unknown as smaller dots, so colour is not their only channel", async () => {
    const trains = await operators();
    trains.setColourMode("operator");
    const { groups } = trains.buildFrame({ includeIds: true });
    const sizes = Array.from(groups[0]?.sizes ?? []);
    expect(groups[0]?.ids).toEqual([
      "live:5",
      "live:6",
      "live:4",
      "live:7",
      "live:1",
      "live:2",
      "live:3",
    ]);
    expect(sizes[0]).toBeCloseTo(0.8);
    expect(sizes[1]).toBeCloseTo(0.8);
    expect(sizes[2]).toBeCloseTo(0.8);
    expect(sizes[3]).toBeCloseTo(1);
    expect(sizes.slice(4)).toEqual([1, 1, 1]);
    trains.setColourMode("category");
    expect(Array.from(trains.buildFrame({ includeIds: true }).groups[0]?.sizes ?? [])).toEqual(
      [1, 1, 1, 1, 1, 1, 1.25].map((size) => expect.closeTo(size)),
    );
  });

  it("keeps the category colours in the other modes", async () => {
    const trains = await operators();
    const { groups } = trains.buildFrame({ includeIds: true });
    expect(fillOf(groups[0], 0)).toEqual([5, 5, 5]);
  });

  it("hides the chosen groups only while the operator mode is on", async () => {
    const trains = await operators();
    trains.setHiddenOperatorGroups(["db", "unknown"]);
    expect(trains.buildFrame({ includeIds: true }).groups[0]?.count).toBe(7);
    trains.setColourMode("operator");
    expect(trains.buildFrame({ includeIds: true }).groups[0]?.ids).toEqual([
      "live:4",
      "live:7",
      "live:3",
    ]);
    trains.setColourMode("category");
    expect(trains.buildFrame({ includeIds: true }).groups[0]?.count).toBe(7);
  });

  it("counts a hidden group and applies the category hide on top of the group hide", async () => {
    const trains = await operators();
    trains.setColourMode("operator");
    trains.setHiddenOperatorGroups(["db"]);
    trains.setHiddenCategories(["reg"]);
    expect(trains.stats().operatorCounts?.db).toBe(2);
    expect(trains.buildFrame({ includeIds: true }).groups[0]?.count).toBe(1);
  });

  it("moves a deck rebuild along with the groups that are hidden", async () => {
    const trains = await operators();
    trains.setColourMode("operator");
    const version = trains.hiddenVersion;
    trains.setHiddenOperatorGroups(["db"]);
    expect(trains.hiddenVersion).toBeGreaterThan(version);
  });

  it("follows an operator that changes in a later frame", async () => {
    const trains = await operators();
    trains.setColourMode("operator");
    const version = trains.idsVersion;
    trains.apply(
      changes([trip(6, { ...RUN, category: "reg", operator: "db-regio-ag-bayern" })]),
      T0 + 110,
    );
    expect(trains.stats().operatorCounts).toMatchObject({ db: 3, unknown: 1 });
    expect(trains.idsVersion).toBeGreaterThan(version);
  });

  it("takes the 3D car colour from the group of the operator", async () => {
    const trains = await operators();
    trains.setColourMode("operator");
    const catalog = parseCatalog(testManifest());
    const frame = trains.buildCars(
      catalog,
      {
        zoom: 17,
        centerX: SHAPE_X0 + 5_000,
        centerY: SHAPE_Y,
        radiusM: 20_000,
        fineRadiusM: 20_000,
      },
      [255, 176, 0],
    );
    const instances = frame.meshes.find((entry) => entry.trainKeys.includes(7));
    const index = instances?.trainKeys.indexOf(7) ?? -1;
    expect(Array.from(instances?.colors.subarray(4 * index, 4 * index + 3) ?? [])).toEqual([
      29, 29, 29,
    ]);
  });
});

describe("LiveTrains label mode", () => {
  async function labelled() {
    const { trains } = world({ packs: [7] });
    await settle();
    trains.apply(
      changes([
        trip(1, { ...RUN, category: "reg", line: "RE 1", realtime: true, delay: 200 }),
        trip(2, { ...RUN, category: "sbahn", line: null, trainNumber: 31, realtime: false }),
      ]),
      T0 + 100,
    );
    advanceTo(trains, T0 + 100, T0 + 102);
    return trains;
  }

  it("sends the line of every train from the start and no labels once they are switched off", async () => {
    const trains = await labelled();
    expect(trains.buildFrame({ includeIds: true }).groups[0]?.labels).toEqual(["RE 1", "31"]);
    trains.setLabelMode("off");
    expect(trains.buildFrame({ includeIds: true }).groups[0]?.labels).toBeUndefined();
  });

  it("sends the label of every drawn train beside its id and bumps the ids version", async () => {
    const trains = await labelled();
    trains.setLabelMode("off");
    const version = trains.idsVersion;
    trains.setLabelMode("line");
    expect(trains.idsVersion).toBeGreaterThan(version);
    const group = trains.buildFrame({ includeIds: true }).groups[0];
    expect(group?.ids).toEqual(["live:1", "live:2"]);
    expect(group?.labels).toEqual(["RE 1", "31"]);
    trains.setLabelMode("delay");
    expect(trains.buildFrame({ includeIds: true }).groups[0]?.labels).toEqual(["+3", ""]);
  });

  it("leaves the labels out of a frame that carries no ids", async () => {
    const trains = await labelled();
    trains.setLabelMode("line");
    expect(trains.buildFrame({ includeIds: false }).groups[0]?.labels).toBeUndefined();
  });

  it("asks for a new id list when a delay label changes", async () => {
    const trains = await labelled();
    trains.setLabelMode("delay");
    const version = trains.idsVersion;
    trains.apply(
      changes([trip(1, { ...RUN, category: "reg", line: "RE 1", realtime: true, delay: 200 })]),
      T0 + 110,
    );
    expect(trains.idsVersion).toBe(version);
    trains.apply(
      changes([trip(1, { ...RUN, category: "reg", line: "RE 1", realtime: true, delay: 500 })]),
      T0 + 120,
    );
    expect(trains.idsVersion).toBeGreaterThan(version);
    expect(trains.buildFrame({ includeIds: true }).groups[0]?.labels?.[0]).toBe("+8");
  });

  it("gives a bare long-distance line the product its data names and keeps the rest bare", async () => {
    const { trains } = world({ packs: [7] });
    await settle();
    const longDistance = (key: number, trainNumber: number, line: string) =>
      trip(key, { ...RUN, category: "ld", line, trainNumber, realtime: true });
    trains.apply(
      changes([
        longDistance(1, 115, "30"),
        longDistance(2, 2013, "30"),
        longDistance(3, 1953, "FLX10"),
      ]),
      T0 + 100,
    );
    advanceTo(trains, T0 + 100, T0 + 102);
    expect(trains.buildFrame({ includeIds: true }).groups[0]?.labels).toEqual([
      "30",
      "30",
      "FLX10",
    ]);
    const version = trains.idsVersion;
    trains.setProducts(
      productsOf([
        { category: "ld", foreign: false, trainNumber: "115", productName: "EC" },
        { category: "ld", foreign: false, trainNumber: "1953", productName: "FLX" },
      ]),
    );
    expect(trains.idsVersion).toBeGreaterThan(version);
    expect(trains.buildFrame({ includeIds: true }).groups[0]?.labels).toEqual([
      "EC 30",
      "30",
      "FLX10",
    ]);
    trains.apply(changes([longDistance(1, 115, "30")]), T0 + 110);
    expect(trains.buildFrame({ includeIds: true }).groups[0]?.labels?.[0]).toBe("EC 30");
    const unchanged = trains.idsVersion;
    trains.setProducts(
      productsOf([{ category: "ld", foreign: false, trainNumber: "115", productName: "EC" }]),
    );
    expect(trains.idsVersion).toBe(unchanged);
  });
});

describe("LiveTrains shape priority", () => {
  it("asks for the selected train's shape ahead of a loading pack set", async () => {
    const { store, trains } = world();
    void store.loadSets(3, [() => new Promise<Uint8Array | null>(() => {})]);
    const request = vi.spyOn(store, "request");
    trains.apply(changes([trip(1, { shapeId: 41 }), trip(2, { shapeId: 42 })]), 0);
    expect(request).toHaveBeenCalledWith(3, 41, 0);
    trains.select(2);
    expect(request).toHaveBeenLastCalledWith(3, 42, URGENT_PRIORITY);
    await settle();
    expect(store.get("3/42")).toBeDefined();
    expect(store.get("3/41")).toBeUndefined();
  });
});

describe("LiveTrains on the simplified shapes of a pack set", () => {
  const PLACES: Record<number, { x: number; y: number }> = {
    7: { x: SHAPE_X0, y: SHAPE_Y },
    8: { x: SHAPE_X0 + 300, y: SHAPE_Y + 900 },
    9: { x: SHAPE_X0 - 30_000, y: SHAPE_Y - 700 },
    10: { x: SHAPE_X0, y: SHAPE_Y + 90_000 },
  };
  const packOf = (number: number) => bowedPack(number, PLACES[number]);

  async function simplifiedWorld(numbers: number[], wired = true) {
    const fetched: string[] = [];
    let trains: LiveTrains | undefined;
    const store = new ShapeStore({
      fetchPack: async (_epoch, id) => {
        fetched.push(String(id));
        return packOf(Number(id));
      },
      onLoaded: () => {},
      onRefined: (id) => (wired ? trains?.onShapeRefined(id) : undefined),
      now: () => 0,
    });
    trains = new LiveTrains(store, PALETTE);
    await store.loadSets(3, [async () => simplifiedSet(numbers, packOf)]);
    await settle();
    return { store, trains, fetched };
  }

  it("draws a train on the simplified shape, within its tolerance of the track, and says so", async () => {
    const { trains, fetched } = await simplifiedWorld([7]);
    trains.apply(changes([trip(5, RUN)]), T0 + 100);
    advanceTo(trains, T0 + 100, T0 + 300);
    const entry = trains.entry(5);
    expect(entry?.exact).toBe(false);
    expect(trains.simplifiedTolerance).toBe(5);
    expect(trains.simplifiedCount).toBe(1);
    expect(trains.fleet.shapeOf(entry?.slot as number).vertexCount).toBe(4);
    expect(trains.fleet.y[entry?.slot as number]).toBe(SHAPE_Y);
    expect(fetched).toEqual([]);
  });

  it("reads the selected train's full shape at once and lets the train glide onto it, at the same arc length", async () => {
    const { trains, fetched } = await simplifiedWorld([7]);
    const twin = await simplifiedWorld([7]);
    for (const each of [trains, twin.trains]) {
      each.apply(changes([trip(5, RUN)]), T0 + 100);
      advanceTo(each, T0 + 100, T0 + 300);
    }
    const slot = trains.entry(5)?.slot as number;
    const before = { x: trains.fleet.x[slot], y: trains.fleet.y[slot], s: trains.fleet.s[slot] };
    const version = trains.deckVersion;
    trains.select(5);
    expect(trains.buildFrame({ includeIds: false }).selected?.legKey).toBe("3/7~");
    expect(trains.selectedRoute()?.path.length).toBe(8);
    await settle();
    expect(fetched).toEqual(["7"]);
    expect(trains.entry(5)?.exact).toBe(true);
    expect(trains.simplifiedCount).toBe(0);
    expect(trains.deckVersion).toBe(version + 1);
    expect(trains.fleet.settling(slot)).toBe(true);
    expect(trains.fleet.x[slot]).toBeCloseTo(before.x as number, 6);
    expect(trains.fleet.y[slot]).toBeCloseTo(before.y as number, 6);
    expect(trains.fleet.s[slot]).toBe(before.s);
    expect(trains.buildFrame({ includeIds: false }).selected?.legKey).toBe("3/7");
    expect(trains.selectedRoute()?.path.length).toBe(82);
    expect(Array.from(trains.selectedRoute()?.stops?.vertices ?? [])).toEqual([0, 10, 20, 40]);
    let previous = trains.fleet.y[slot] as number;
    for (let t = T0 + 300; t <= T0 + 304; t += 1 / 30) {
      trains.advance(t);
      twin.trains.advance(t);
      expect(Math.abs((trains.fleet.y[slot] as number) - previous)).toBeLessThan(0.5);
      previous = trains.fleet.y[slot] as number;
    }
    expect(trains.fleet.settling(slot)).toBe(false);
    expect(trains.fleet.s[slot]).toBe(twin.trains.fleet.s[twin.trains.entry(5)?.slot as number]);
    expect((trains.fleet.y[slot] as number) - SHAPE_Y).toBeGreaterThan(0);
    expect((trains.fleet.y[slot] as number) - SHAPE_Y).toBeLessThanOrEqual(BOW_M);
  });

  it("asks for the full shapes at a view: trains in it at once, those around it after them, tracks that cross it only on the relief, and drops what no look wants any more", async () => {
    const { store, trains } = await simplifiedWorld([7, 8, 9, 10]);
    trains.apply(
      changes([
        trip(1, { ...RUN, shapeId: 7 }),
        trip(2, { ...RUN, shapeId: 8 }),
        trip(3, { ...RUN, shapeId: 9 }),
        trip(4, { ...RUN, shapeId: 10 }),
        trip(6, { ...RUN, shapeId: 8 }),
      ]),
      T0 + 100,
    );
    advanceTo(trains, T0 + 100, T0 + 300);
    const x = trains.fleet.x[trains.entry(1)?.slot as number] as number;
    const view = { minX: x - 200, minY: SHAPE_Y - 200, maxX: x + 200, maxY: SHAPE_Y + 200 };
    const box = { minX: x - 2_000, minY: SHAPE_Y - 1_000, maxX: x + 2_000, maxY: SHAPE_Y + 1_000 };
    const refine = vi.spyOn(store, "refine");
    const withdraw = vi.spyOn(store, "withdraw");
    expect(trains.refineWithin(view, box, true, 0)).toBe(1);
    expect(refine.mock.calls).toEqual([["3/7", URGENT_PRIORITY]]);
    refine.mockClear();
    expect(trains.refineWithin(view, box, true, 2)).toBe(2);
    expect(refine.mock.calls).toEqual([
      ["3/7", URGENT_PRIORITY],
      ["3/8", 1],
    ]);
    refine.mockClear();
    expect(trains.refineWithin(view, box, true)).toBe(3);
    expect(refine.mock.calls).toEqual([
      ["3/7", URGENT_PRIORITY],
      ["3/8", 1],
      ["3/9", 2],
    ]);
    expect(withdraw).not.toHaveBeenCalled();
    refine.mockClear();
    expect(trains.refineWithin(view, box)).toBe(2);
    expect(withdraw.mock.calls).toEqual([["3/9"]]);
    await settle();
    expect(trains.entry(3)?.exact).toBe(true);
    withdraw.mockClear();
    trains.refineNothing();
    expect(withdraw).not.toHaveBeenCalled();
    await settle();
    expect([1, 2, 3, 4, 6].map((key) => trains.entry(key)?.exact)).toEqual([
      true,
      true,
      true,
      false,
      true,
    ]);
    refine.mockClear();
    expect(trains.refineWithin(view, box, true)).toBe(0);
    expect(refine).not.toHaveBeenCalled();
  });

  it("never takes the selected train's pack out of the queue", async () => {
    const { store, trains } = await simplifiedWorld([7, 8]);
    trains.apply(
      changes([trip(1, { ...RUN, shapeId: 7 }), trip(2, { ...RUN, shapeId: 8 })]),
      T0 + 100,
    );
    advanceTo(trains, T0 + 100, T0 + 300);
    const all = { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 };
    const withdraw = vi.spyOn(store, "withdraw");
    trains.refineWithin(all, all);
    trains.select(2);
    trains.refineNothing();
    expect(withdraw.mock.calls).toEqual([["3/7"]]);
  });

  it("takes the full shape while faded out when it would move the train by more than the view lets it glide", async () => {
    const { trains } = await simplifiedWorld([7]);
    trains.apply(changes([trip(5, RUN)]), T0 + 100);
    advanceTo(trains, T0 + 100, T0 + 300);
    const slot = trains.entry(5)?.slot as number;
    const y = trains.fleet.y[slot] as number;
    expect(y).toBe(SHAPE_Y);
    trains.setGlideLimit(0.5);
    trains.select(5);
    await settle();
    expect(trains.entry(5)?.exact).toBe(true);
    expect(trains.fleet.awaitsShape(slot)).toBe(true);
    expect(trains.fleet.settling(slot)).toBe(false);
    expect(trains.fleet.shapeOf(slot).vertexCount).toBe(4);
    expect(trains.buildFrame({ includeIds: false }).selected?.legKey).toBe("3/7+");
    let hidden = 0;
    for (let t = T0 + 300; t <= T0 + 301; t += 1 / 60) {
      trains.advance(t);
      const alpha = trains.fleet.alpha[slot] as number;
      if (alpha === 0) hidden++;
      const onFull = trains.fleet.shapeOf(slot).vertexCount === 41;
      if (alpha > 0 && !onFull) expect(trains.fleet.y[slot]).toBe(SHAPE_Y);
      if (alpha > 0 && onFull) expect(trains.fleet.glideDistance(slot)).toBe(0);
    }
    expect(hidden).toBeGreaterThan(0);
    expect(trains.fleet.awaitsShape(slot)).toBe(false);
    expect(trains.fleet.alpha[slot]).toBe(1);
    expect((trains.fleet.y[slot] as number) - SHAPE_Y).toBeGreaterThan(0.5);
    expect(trains.buildFrame({ includeIds: false }).selected?.legKey).toBe("3/7");
    expect(trains.selectedRoute()?.path.length).toBe(82);
  });

  it("ends a glide faded out when the view comes closer than the rest of the glide may show", async () => {
    const { trains } = await simplifiedWorld([7]);
    trains.apply(changes([trip(5, RUN)]), T0 + 100);
    advanceTo(trains, T0 + 100, T0 + 300);
    const slot = trains.entry(5)?.slot as number;
    const all = { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 };
    trains.refineWithin(all, all);
    await settle();
    trains.advance(T0 + 300.05);
    expect(trains.fleet.glideDistance(slot)).toBeGreaterThan(0.5);
    trains.setGlideLimit(0.1);
    trains.refineWithin(all, all);
    advanceTo(trains, T0 + 300.05, T0 + 301, 1 / 60);
    expect(trains.fleet.glideDistance(slot)).toBe(0);
    expect(trains.fleet.swaps[slot]).toBe(1);
    expect(trains.fleet.alpha[slot]).toBe(1);
  });

  describe("a train that comes into a close view on its simplified shape", () => {
    const ZOOM_19_GLIDE_M = glideLimit(19, 51);
    const FRAME_MS = 1000 / 60;

    async function deferredWorld() {
      let deliver: (() => void) | undefined;
      let trains: LiveTrains | undefined;
      const store = new ShapeStore({
        fetchPack: (_epoch, id) =>
          new Promise<Uint8Array>((resolve) => {
            deliver = () => resolve(packOf(Number(id)));
          }),
        onLoaded: () => {},
        onRefined: (id) => trains?.onShapeRefined(id),
        now: () => 0,
      });
      trains = new LiveTrains(store, PALETTE);
      await store.loadSets(3, [async () => simplifiedSet([7, 8], packOf)]);
      await settle();
      trains.apply(changes([trip(5, RUN), trip(6, { ...RUN, shapeId: 8 })]), T0 + 100);
      advanceTo(trains, T0 + 100, T0 + 300);
      return { trains, deliver: () => deliver?.() };
    }

    function alphaOf(trains: LiveTrains, key: number): number {
      const frame = trains.buildFrame({ includeIds: true });
      for (const group of frame.groups) {
        const index = group.ids?.indexOf(liveTrainId(key)) ?? -1;
        if (index >= 0) return group.fillColors[4 * index + 3] as number;
      }
      return 0;
    }

    /** Metres between where the train is drawn and its place on the bowed full shape at the same x. */
    function offRail(trains: LiveTrains, key: number): number {
      const slot = trains.entry(key)?.slot as number;
      const x = trains.fleet.x[slot] as number;
      const i = (x - SHAPE_X0) / 1000;
      const lo = Math.floor(i);
      const bow = (k: number) => BOW_M * Math.abs(Math.sin((Math.PI * k) / 10));
      const railY = SHAPE_Y + bow(lo) + (bow(lo + 1) - bow(lo)) * (i - lo);
      return Math.abs((trains.fleet.y[slot] as number) - railY);
    }

    function viewAround(trains: LiveTrains, key: number) {
      const slot = trains.entry(key)?.slot as number;
      const x = trains.fleet.x[slot] as number;
      const y = trains.fleet.y[slot] as number;
      return { minX: x - 150, minY: y - 100, maxX: x + 150, maxY: y + 100 };
    }

    it("is never drawn further off its rail than it may glide while its full shape loads", async () => {
      const { trains, deliver } = await deferredWorld();
      const slot = trains.entry(5)?.slot as number;
      trains.setGlideLimit(ZOOM_19_GLIDE_M);
      const view = viewAround(trains, 5);
      expect(offRail(trains, 5)).toBeGreaterThan(3);
      trains.refineWithin(view, view);
      let plan = T0 + 300;
      let shown = 0;
      for (let wall = 0; wall <= 2_500; wall += FRAME_MS) {
        if (wall >= 600 && wall < 600 + FRAME_MS) {
          deliver();
          await settle();
        }
        plan += FRAME_MS / 1000;
        trains.advance(plan);
        trains.holdOffRail(view, wall);
        const alpha = alphaOf(trains, 5);
        if (alpha > 0) {
          shown++;
          expect(offRail(trains, 5)).toBeLessThanOrEqual(ZOOM_19_GLIDE_M + 1e-6);
        }
      }
      expect(trains.entry(5)?.exact).toBe(true);
      expect(trains.fleet.shapeOf(slot).vertexCount).toBe(41);
      expect(shown).toBeGreaterThan(0);
      expect(alphaOf(trains, 5)).toBe(255);
    });

    it("is shown after 1.5 s when its full shape does not come, and fades in", async () => {
      const { trains } = await deferredWorld();
      trains.setGlideLimit(ZOOM_19_GLIDE_M);
      const view = viewAround(trains, 5);
      let plan = T0 + 300;
      const alphas: number[] = [];
      for (let wall = 0; wall <= 2_200; wall += FRAME_MS) {
        plan += FRAME_MS / 1000;
        trains.advance(plan);
        trains.holdOffRail(view, wall);
        alphas.push(alphaOf(trains, 5));
      }
      const firstShown = alphas.findIndex((alpha) => alpha > 0);
      expect(firstShown * FRAME_MS).toBeGreaterThanOrEqual(1_500 - FRAME_MS);
      expect(firstShown * FRAME_MS).toBeLessThanOrEqual(1_500 + 2 * FRAME_MS);
      expect(alphas[firstShown]).toBeLessThan(255);
      expect(alphas.at(-1)).toBe(255);
      expect(trains.entry(5)?.exact).toBe(false);
    });

    const MAX_STEP = Math.ceil((255 * FRAME_MS) / REVEAL_MS) + 1;

    function largestDrop(alphas: readonly number[]): number {
      let drop = 0;
      for (let i = 1; i < alphas.length; i++) {
        drop = Math.max(drop, (alphas[i - 1] as number) - (alphas[i] as number));
      }
      return drop;
    }

    it("fades out a train the view comes close to, and cuts it only in a frame the view jumped", async () => {
      const { trains } = await deferredWorld();
      const view = viewAround(trains, 5);
      trains.setGlideLimit(Number.POSITIVE_INFINITY);
      trains.holdOffRail(view, 0);
      expect(alphaOf(trains, 5)).toBe(255);
      trains.setGlideLimit(ZOOM_19_GLIDE_M);
      const alphas = [255];
      for (let wall = FRAME_MS; wall <= REVEAL_MS + 2 * FRAME_MS; wall += FRAME_MS) {
        trains.holdOffRail(view, wall);
        alphas.push(alphaOf(trains, 5));
      }
      expect(largestDrop(alphas)).toBeLessThanOrEqual(MAX_STEP);
      expect(alphas.at(-1)).toBe(0);
      const jumped = await deferredWorld();
      jumped.trains.setGlideLimit(Number.POSITIVE_INFINITY);
      jumped.trains.holdOffRail(view, 0);
      jumped.trains.setGlideLimit(ZOOM_19_GLIDE_M);
      jumped.trains.holdOffRail(view, FRAME_MS, true);
      expect(alphaOf(jumped.trains, 5)).toBe(0);
    });

    it("lets no train blink out in one frame under a smooth wheel zoom from 14 to 17", async () => {
      const { trains } = await deferredWorld();
      const view = viewAround(trains, 5);
      const alphas: number[] = [];
      let plan = T0 + 300;
      for (let frame = 0; frame <= 90; frame++) {
        const zoom = 14 + (3 * Math.min(frame, 60)) / 60;
        trains.setGlideLimit(glideLimit(zoom, 51));
        plan += FRAME_MS / 1000;
        trains.advance(plan);
        trains.holdOffRail(view, frame * FRAME_MS);
        alphas.push(alphaOf(trains, 5));
      }
      expect(alphas[0]).toBe(255);
      expect(largestDrop(alphas)).toBeLessThanOrEqual(MAX_STEP);
    });

    it("never holds the selected train, and fades it out when it is let go", async () => {
      const { trains } = await deferredWorld();
      trains.select(6);
      const view = viewAround(trains, 6);
      trains.setGlideLimit(ZOOM_19_GLIDE_M);
      trains.holdOffRail(view, 0);
      expect(alphaOf(trains, 6)).toBe(255);
      trains.select(null);
      const alphas = [255];
      for (let wall = FRAME_MS; wall <= REVEAL_MS + 2 * FRAME_MS; wall += FRAME_MS) {
        trains.holdOffRail(view, wall);
        alphas.push(alphaOf(trains, 6));
      }
      expect(largestDrop(alphas)).toBeLessThanOrEqual(MAX_STEP);
      expect(alphas.at(-1)).toBe(0);
    });
  });

  it("takes the full shape on the next plan of a train when it came without the store's word", async () => {
    const { store, trains } = await simplifiedWorld([7], false);
    trains.apply(changes([trip(5, RUN)]), T0 + 100);
    advanceTo(trains, T0 + 100, T0 + 300);
    store.refine("3/7");
    await settle();
    expect(trains.entry(5)?.exact).toBe(false);
    trains.apply(changes([trip(5, { ...RUN, delay: 60 })]), T0 + 300);
    expect(trains.entry(5)?.exact).toBe(true);
    expect(trains.fleet.shapeOf(trains.entry(5)?.slot as number).vertexCount).toBe(41);
    expect(trains.crossfades.shape).toBe(0);
    trains.apply(changes([trip(8, RUN)]), T0 + 300);
    expect(trains.entry(8)?.exact).toBe(true);
    const all = { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 };
    expect(trains.refineWithin(all, all)).toBe(0);
  });

  it("gives a train its cars only on the full shape and once it rests on it", async () => {
    const catalog = parseCatalog(testManifest());
    const { trains } = await simplifiedWorld([7]);
    trains.apply(changes([trip(1, { ...RUN, category: "hsr" })]), T0 + 700);
    advanceTo(trains, T0 + 700, T0 + 760);
    const view: CarView = {
      zoom: 17,
      centerX: SHAPE_X0 + 5_000,
      centerY: SHAPE_Y,
      radiusM: 20_000,
      fineRadiusM: 20_000,
    };
    const cars = () => [...trains.buildCars(catalog, view, [255, 176, 0]).trainKeys];
    expect(cars()).toEqual([]);
    const all = { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 };
    expect(trains.refineWithin(all, all)).toBe(1);
    await settle();
    expect(trains.entry(1)?.exact).toBe(true);
    expect(cars()).toEqual([]);
    advanceTo(trains, T0 + 760, T0 + 764);
    expect(cars()).toEqual([1]);
  });
});

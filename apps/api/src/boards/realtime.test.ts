import { describe, expect, it } from "vitest";
import { type CallHistory, callAt, type FoldedCall, type PredictionChange } from "./realtime.ts";

const T = Date.parse("2026-11-13T16:00:00Z");
const MIN = 60_000;

const change = (overrides: Partial<PredictionChange> = {}): PredictionChange => ({
  sourceId: "delfi-gtfs-rt",
  stopIndex: 3,
  observedAt: T - 10 * MIN,
  arrival: T + 8 * MIN,
  departure: T + 9 * MIN,
  arrivalDelayS: 180,
  departureDelayS: 180,
  cancelled: false,
  explicit: true,
  ...overrides,
});

const folded = (overrides: Partial<FoldedCall> = {}): FoldedCall => ({
  sourceId: "delfi-gtfs-rt",
  observedAt: T + 20 * MIN,
  platformScheduled: "4",
  platformActual: "7",
  additional: false,
  cancelled: false,
  arrival: T + 15 * MIN,
  departure: T + 16 * MIN,
  arrivalDelayS: 600,
  departureDelayS: 600,
  ...overrides,
});

const history = (overrides: Partial<CallHistory> = {}): CallHistory => ({
  changes: [],
  otherStops: [],
  folded: [],
  platforms: [],
  spans: [],
  ...overrides,
});

describe("callAt", () => {
  it("takes the newest change known by the instant and nothing later", () => {
    const held = history({
      changes: [
        change(),
        change({ observedAt: T - 2 * MIN, departureDelayS: 300 }),
        change({ observedAt: T + MIN, departureDelayS: 900 }),
      ],
      folded: [folded()],
    });
    expect(callAt(held, "reg", T)).toMatchObject({
      departureDelayS: 300,
      knownAt: T - 2 * MIN,
      explicit: true,
    });
    expect(callAt(held, "reg", T - 5 * MIN).departureDelayS).toBe(180);
    expect(callAt(held, "reg", T - 11 * MIN).sourceId).toBeNull();
  });

  it("shows a changed platform only from the time it was announced", () => {
    const held = history({
      changes: [change()],
      folded: [folded()],
      platforms: [{ sourceId: "delfi-gtfs-rt", occurredAt: T, actual: "7" }],
    });
    expect(callAt(held, "reg", T - MIN).platformActual).toBeNull();
    expect(callAt(held, "reg", T).platformActual).toBe("7");
    expect(callAt(held, "reg", T + 30 * MIN).platformActual).toBe("7");
  });

  it("follows one source by category: IRIS for long distance, DELFI for regional trains", () => {
    const held = history({
      changes: [change(), change({ sourceId: "db-iris", departureDelayS: 60 })],
      spans: [
        { sourceId: "delfi-gtfs-rt", last: T + MIN },
        { sourceId: "db-iris", last: T + MIN },
      ],
    });
    expect(callAt(held, "hsr", T)).toMatchObject({ sourceId: "db-iris", departureDelayS: 60 });
    expect(callAt(held, "reg", T)).toMatchObject({ sourceId: "delfi-gtfs-rt" });
  });

  it("uses a folded final time without a change log only once it has passed", () => {
    const held = history({ folded: [folded()] });
    expect(callAt(held, "reg", T).sourceId).toBeNull();
    expect(callAt(held, "reg", T + 16 * MIN)).toMatchObject({ departureDelayS: 600 });
  });

  it("counts a stop the feed takes back into the run as served again", () => {
    const other = { stopIndex: 5, arrival: null, departure: null };
    const held = history({
      changes: [change()],
      otherStops: [
        change({ ...other, observedAt: T - 9 * MIN, cancelled: true }),
        change({ ...other, observedAt: T - MIN, cancelled: false }),
      ],
    });
    expect([...callAt(held, "reg", T - 5 * MIN).cancelledStops]).toEqual([5]);
    expect([...callAt(held, "reg", T).cancelledStops]).toEqual([]);
  });
});

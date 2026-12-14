import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type BoardCallState, compareCalls } from "./assemble.ts";
import {
  type CallHistory,
  type CallState,
  callAt,
  type FoldedCall,
  type PlatformChange,
  type PredictionChange,
} from "./realtime.ts";
import type { PlannedCall } from "./timetable.ts";

const RUNS = { seed: 20_261_211, numRuns: 200 } as const;
const T = Date.parse("2026-11-13T16:00:00Z");
const MIN = 60_000;
const STOP = 3;

const SOURCES = ["db-iris", "gtfsde-rt", "delfi-gtfs-rt", "vbb-gtfs-rt", "pkp-gtfs-rt"] as const;
const CATEGORIES = [null, "hsr", "ld", "reg", "sbahn"] as const;

const source = fc.constantFrom(...SOURCES);
const minute = fc.integer({ min: -120, max: 120 }).map((offset) => T + offset * MIN);
const time = fc.option(minute, { nil: null });
const delay = fc.option(fc.integer({ min: -300, max: 7200 }), { nil: null });
const platform = fc.option(fc.constantFrom("1", "4", "7", "7a", "12"), { nil: null });

const prediction = (stopIndex: fc.Arbitrary<number>): fc.Arbitrary<PredictionChange> =>
  fc.record({
    sourceId: source,
    stopIndex,
    observedAt: minute,
    arrival: time,
    departure: time,
    arrivalDelayS: delay,
    departureDelayS: delay,
    cancelled: fc.boolean(),
    explicit: fc.boolean(),
  });

const keyed = (row: { sourceId: string; stopIndex: number; observedAt: number }) =>
  `${row.sourceId} ${row.stopIndex} ${row.observedAt}`;

const foldedCall: fc.Arbitrary<FoldedCall> = fc.record({
  sourceId: source,
  observedAt: minute,
  platformScheduled: platform,
  platformActual: platform,
  additional: fc.boolean(),
  cancelled: fc.boolean(),
  arrival: time,
  departure: time,
  arrivalDelayS: delay,
  departureDelayS: delay,
});

const platformChange: fc.Arbitrary<PlatformChange> = fc.record({
  sourceId: source,
  occurredAt: minute,
  actual: platform,
});

const history: fc.Arbitrary<CallHistory> = fc.record({
  changes: fc.uniqueArray(prediction(fc.constant(STOP)), { maxLength: 8, selector: keyed }),
  otherStops: fc.uniqueArray(prediction(fc.integer({ min: 0, max: 6 })), {
    maxLength: 6,
    selector: keyed,
  }),
  folded: fc.uniqueArray(foldedCall, { maxLength: 3, selector: (row) => row.sourceId }),
  platforms: fc.uniqueArray(platformChange, {
    maxLength: 4,
    selector: (row) => `${row.sourceId} ${row.occurredAt}`,
  }),
  spans: fc.uniqueArray(fc.record({ sourceId: source, last: minute }), {
    maxLength: 3,
    selector: (row) => row.sourceId,
  }),
});

const category = fc.constantFrom(...CATEGORIES);

const plain = (state: CallState) => ({
  ...state,
  cancelledStops: [...state.cancelledStops].sort(),
});

function shuffled<T>(rows: readonly T[], order: readonly number[]): T[] {
  return rows
    .map((row, index) => ({ row, rank: order[index % Math.max(order.length, 1)] ?? 0, index }))
    .sort((a, b) => a.rank - b.rank || b.index - a.index)
    .map(({ row }) => row);
}

describe("callAt, a call as known at an instant", () => {
  it("does not depend on the order the rows were read in", () => {
    fc.assert(
      fc.property(
        history,
        category,
        minute,
        fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 1, maxLength: 8 }),
        (held, kind, at, order) => {
          const reordered: CallHistory = {
            changes: shuffled(held.changes, order),
            otherStops: shuffled(held.otherStops, order),
            folded: shuffled(held.folded, order),
            platforms: shuffled(held.platforms, order),
            spans: shuffled(held.spans, order),
          };
          expect(plain(callAt(reordered, kind, at))).toEqual(plain(callAt(held, kind, at)));
        },
      ),
      RUNS,
    );
  });

  it("is not changed by what a source said after the instant", () => {
    fc.assert(
      fc.property(
        history,
        category,
        minute,
        fc.array(prediction(fc.integer({ min: 0, max: 6 })), { maxLength: 4 }),
        fc.array(platformChange, { maxLength: 3 }),
        (held, kind, at, later, laterPlatforms) => {
          const logged = new Set(held.changes.map((row) => row.sourceId));
          const after = (row: PredictionChange) => ({
            ...row,
            observedAt: at + MIN + Math.abs(row.observedAt - T),
          });
          const future = later.map(after).filter((row) => logged.has(row.sourceId));
          const grown: CallHistory = {
            ...held,
            changes: [...held.changes, ...future.map((row) => ({ ...row, stopIndex: STOP }))],
            otherStops: [...held.otherStops, ...future.filter((row) => row.stopIndex !== STOP)],
            platforms: [
              ...held.platforms,
              ...laterPlatforms.map((row) => ({
                ...row,
                occurredAt: at + MIN + Math.abs(row.occurredAt - T),
              })),
            ],
          };
          expect(plain(callAt(grown, kind, at))).toEqual(plain(callAt(held, kind, at)));
        },
      ),
      RUNS,
    );
  });

  it("is never known later than the instant and names a source that had reported by then", () => {
    fc.assert(
      fc.property(history, category, minute, (held, kind, at) => {
        const state = callAt(held, kind, at);
        if (state.sourceId === null) {
          expect(state.knownAt).toBeNull();
          return;
        }
        expect(state.knownAt).not.toBeNull();
        expect(state.knownAt as number).toBeLessThanOrEqual(at);
        const said = held.changes.some(
          (row) => row.sourceId === state.sourceId && row.observedAt <= at,
        );
        const folded = held.folded.some((row) => row.sourceId === state.sourceId);
        expect(said || folded).toBe(true);
      }),
      RUNS,
    );
  });

  it("keeps a source once one has reported, as the instant moves on", () => {
    fc.assert(
      fc.property(
        history,
        category,
        minute,
        fc.integer({ min: 0, max: 240 }),
        (held, kind, at, step) => {
          if (callAt(held, kind, at).sourceId === null) return;
          expect(callAt(held, kind, at + step * MIN).sourceId).not.toBeNull();
        },
      ),
      RUNS,
    );
  });
});

const boardCall = fc
  .record({
    scheduled: minute,
    trip: fc.constantFrom("a", "b", "c"),
    stopIndex: fc.integer({ min: 0, max: 12 }),
  })
  .map(
    ({ scheduled, trip, stopIndex }) =>
      ({
        scheduled,
        plan: { tripInstanceId: trip, stopIndex } as unknown as PlannedCall,
      }) as BoardCallState,
  );

describe("board order", () => {
  it("is a total order: antisymmetric, transitive, scheduled time first", () => {
    fc.assert(
      fc.property(boardCall, boardCall, boardCall, (a, b, c) => {
        expect(Math.sign(compareCalls(a, b))).toBe(-Math.sign(compareCalls(b, a)) + 0);
        if (compareCalls(a, b) <= 0 && compareCalls(b, c) <= 0) {
          expect(compareCalls(a, c)).toBeLessThanOrEqual(0);
        }
        if (a.scheduled < b.scheduled) expect(compareCalls(a, b)).toBeLessThan(0);
        const same =
          a.scheduled === b.scheduled &&
          a.plan.tripInstanceId === b.plan.tripInstanceId &&
          a.plan.stopIndex === b.plan.stopIndex;
        expect(compareCalls(a, b) === 0).toBe(same);
      }),
      RUNS,
    );
  });

  it("sorts the same calls to the same board whatever order they came in", () => {
    fc.assert(
      fc.property(
        fc.array(boardCall, { maxLength: 12 }),
        fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 1, maxLength: 8 }),
        (calls, order) => {
          const key = (call: BoardCallState) =>
            `${call.scheduled} ${call.plan.tripInstanceId}:${call.plan.stopIndex}`;
          const once = [...calls].sort(compareCalls).map(key);
          const again = shuffled(calls, order).sort(compareCalls).map(key);
          expect(again).toEqual(once);
        },
      ),
      RUNS,
    );
  });
});

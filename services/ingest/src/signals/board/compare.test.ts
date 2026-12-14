import type { BoardRow } from "@gerlines/schema";
import { describe, expect, it } from "vitest";
import { compareList, type Mismatch, sumComparisons } from "./compare.ts";

function row(overrides: Partial<BoardRow> = {}): BoardRow {
  return {
    stopId: "-1000000000000000001-2611172030-3",
    eva: 8000207,
    train: { category: "RE", number: "90001", line: "RE90", filter: null },
    scheduledTime: "2026-11-17T20:30:00Z",
    predictedTime: "2026-11-17T20:33:00Z",
    delaySeconds: 180,
    platform: { scheduled: "5", actual: "5", changed: false },
    state: "scheduled",
    cancelledScope: null,
    cancelledAt: null,
    destinationOrOrigin: "Koblenz Hbf",
    calls: [
      { name: "Bonn Hbf", state: "scheduled" },
      { name: "Remagen", state: "scheduled" },
      { name: "Koblenz Hbf", state: "scheduled" },
    ],
    reasons: ["operational.preceding_train"],
    notes: [],
    planMissing: false,
    repeatedHour: false,
    knownAt: "2026-11-17T20:17:00Z",
    ...overrides,
  };
}

describe("comparing an IRIS list with an OpenBoards list", () => {
  it("matches by train number and scheduled time and checks time, track, cancellation and calls", () => {
    const mismatches: Mismatch[] = [];
    const iris = [
      row(),
      row({
        train: { category: "S", number: "90002", line: "S1", filter: "S" },
        platform: { scheduled: "5", actual: "5 A-C", changed: false },
      }),
      row({
        train: { category: "ICE", number: "90003", line: null, filter: "F" },
        state: "cancelled",
        predictedTime: null,
        cancelledScope: "run",
      }),
      row({ train: { category: "RB", number: "90004", line: null, filter: "N" } }),
    ];
    const open = [
      row({
        predictedTime: "2026-11-17T20:33:30Z",
        calls: [
          { name: "Bonn Hbf", state: "scheduled" },
          { name: "Koblenz Hbf", state: "scheduled" },
        ],
      }),
      row({
        train: { category: "S", number: "90002", line: "S1", filter: null },
        platform: { scheduled: "5", actual: "5 D-G", changed: false },
        calls: [
          { name: "Remagen", state: "scheduled" },
          { name: "Bonn Hbf", state: "scheduled" },
        ],
      }),
      row({
        train: { category: "ICE", number: "90003", line: null, filter: null },
        state: "cancelled",
        predictedTime: null,
        cancelledScope: "stop",
      }),
      row({ train: { category: "RE", number: "90005", line: null, filter: null }, eva: 8098207 }),
      row({ train: { category: "RE", number: "90006", line: null, filter: null } }),
    ];
    const result = compareList("departures", iris, open, [8000207], mismatches);
    expect(result).toMatchObject({
      iris: 4,
      openBoards: 5,
      matched: 3,
      onlyIris: { total: 1, cancelled: 0 },
      onlyOpenBoards: { total: 2, cancelled: 0, atIrisStopPlace: 1, atOtherStopPlace: 1 },
      predicted: { agree: 2, differ: 0, onlyIris: 0, onlyOpenBoards: 0, neither: 1 },
      bestTime: { agree: 2, differ: 0 },
      platform: { agree: 3, differ: 0 },
      cancelled: { agree: 3, differ: 0 },
      cancelledScope: { agree: 0, differ: 1 },
      reasons: { equal: 3, differ: 0, onlyIris: 0, onlyOpenBoards: 0 },
      callsOrder: { consistent: 2, inconsistent: 1, unnamed: 0 },
    });
    expect(mismatches.map((item) => item.kind)).toEqual(["only_iris", "only_openboards"]);
    expect(JSON.stringify(mismatches)).not.toContain("operational");
  });

  it("tells reasons only on one side from two different sets", () => {
    const tally = (iris: string[], open: string[]) =>
      compareList("departures", [row({ reasons: iris })], [row({ reasons: open })], [8000207], [])
        .reasons;
    expect(tally(["construction"], [])).toMatchObject({ onlyIris: 1, differ: 0 });
    expect(tally([], ["construction"])).toMatchObject({ onlyOpenBoards: 1, differ: 0 });
    expect(tally(["construction"], ["operational.crew"])).toMatchObject({ differ: 1 });
    expect(tally([], [])).toMatchObject({ equal: 1 });
  });

  it("counts a predicted time more than a minute apart, a track change and a cancellation on one side", () => {
    const mismatches: Mismatch[] = [];
    const result = compareList(
      "arrivals",
      [row()],
      [
        row({
          predictedTime: "2026-11-17T20:35:00Z",
          platform: { scheduled: "5", actual: "6", changed: true },
        }),
      ],
      [8000207],
      mismatches,
    );
    expect(result.predicted.differ).toBe(1);
    expect(result.platform.differ).toBe(1);
    const cancelled = compareList(
      "arrivals",
      [row()],
      [row({ state: "cancelled", predictedTime: null })],
      [8000207],
      [],
    );
    expect(cancelled.cancelled.differ).toBe(1);
    expect(cancelled.predicted.onlyIris).toBe(1);
    expect(cancelled.bestTime).toEqual({ agree: 0, differ: 0 });
  });

  it("keys on the category too, pairs rows at the same stop place first and counts pairs across two", () => {
    const at = (eva: number, overrides: Partial<BoardRow> = {}) =>
      row({
        eva,
        train: { category: "S", number: "90070", line: "S1", filter: null },
        ...overrides,
      });
    const result = compareList(
      "arrivals",
      [at(8000207), at(8098207, { state: "cancelled", predictedTime: null })],
      [
        at(8098207, { state: "cancelled", predictedTime: null }),
        at(8000207),
        at(8000207, { train: { category: "RE", number: "90070", line: null, filter: null } }),
      ],
      [8000207, 8098207],
      [],
    );
    expect(result).toMatchObject({
      matched: 2,
      crossStopPlace: 0,
      cancelled: { agree: 2, differ: 0 },
    });
    expect(result.onlyOpenBoards.total).toBe(1);
    const crossed = compareList("arrivals", [at(8000207)], [at(8098207)], [8000207], []);
    expect(crossed).toMatchObject({ matched: 1, crossStopPlace: 1 });
  });

  it("sums comparisons field by field", () => {
    const one = compareList("departures", [row()], [row()], [8000207], []);
    const sum = sumComparisons([one, one, one]);
    expect(sum.matched).toBe(3);
    expect(sum.predicted.agree).toBe(3);
    expect(sum.onlyOpenBoards).toEqual({
      total: 0,
      cancelled: 0,
      atIrisStopPlace: 0,
      atOtherStopPlace: 0,
    });
  });
});

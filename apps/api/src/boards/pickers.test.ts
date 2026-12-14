import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalRows, type DayRow } from "./day-trips.ts";
import { RefusedRequestError } from "./http.ts";
import type { TimetableNetwork } from "./network.ts";
import { pageOf } from "./page.ts";
import { biggestFirst, lastStopIndex, PickerService, stationItems } from "./pickers.ts";
import { arrivedByTimetable, chosenStanding, runningState, type Standing } from "./running.ts";
import { canonicalCalls, Memo, type PlannedCall } from "./timetable.ts";

const T = Date.parse("2026-11-13T16:00:00Z");
const MIN = 60_000;
const trip = { departure: T - 30 * MIN, arrival: T + 30 * MIN };
const STOPS = ["A", "B", "C"].map((name, stopIndex) => ({ stopIndex, stopPlaceId: name, name }));

const standing = (overrides: Partial<Standing> = {}): Standing => ({
  sourceId: "delfi-gtfs-rt",
  firstSeen: T - 60 * MIN,
  lastSeen: T - MIN,
  cancelled: false,
  start: trip.departure,
  knownIndex: 2,
  endTime: trip.arrival,
  passedDelayS: 120,
  passed: true,
  nextIndex: 1,
  nextTime: T + 4 * MIN,
  nextDelayS: 240,
  ...overrides,
});

describe("runningState", () => {
  it("runs by the timetable without realtime", () => {
    expect(runningState(trip, STOPS, null, T)).toEqual({ delaySeconds: null, next: null });
    expect(runningState(trip, STOPS, null, T + 30 * MIN)).toBeNull();
    expect(runningState(trip, STOPS, null, T - 31 * MIN)).toBeNull();
  });

  it("gives the delay at the last stop reached and the next stop", () => {
    expect(runningState(trip, STOPS, standing(), T)).toEqual({
      delaySeconds: 120,
      next: { stopPlaceId: "B", name: "B", arrival: "2026-11-13T16:04:00.000Z" },
    });
  });

  it("keeps a late train running past its scheduled arrival and a train that has not left out", () => {
    const late = standing({ endTime: T + 50 * MIN });
    expect(runningState(trip, STOPS, late, T + 40 * MIN)).not.toBeNull();
    const waiting = standing({ passed: false, start: T + MIN });
    expect(runningState(trip, STOPS, waiting, T)).toBeNull();
  });

  it("ends a train at its last served stop, but not one whose feed names no end", () => {
    expect(runningState(trip, STOPS, standing({ endTime: T - MIN }), T)).toBeNull();
    const open = standing({ endTime: T - MIN, knownIndex: 1, nextIndex: null, nextTime: null });
    expect(runningState(trip, STOPS, open, T)).toEqual({ delaySeconds: 120, next: null });
  });

  it("leaves a cancelled run out", () => {
    expect(runningState(trip, STOPS, standing({ cancelled: true }), T)).toBeNull();
  });

  it("follows the source of the live map's rule", () => {
    const both = [standing({ sourceId: "db-iris" }), standing()];
    expect(chosenStanding("hsr", both, T)?.sourceId).toBe("db-iris");
    expect(chosenStanding("sbahn", both, T)?.sourceId).toBe("delfi-gtfs-rt");
    expect(chosenStanding("sbahn", [], T)).toBeNull();
  });
});

describe("stationItems", () => {
  const place = (id: string) => ({ id, name: id, eva: null, lon: 7, lat: 51, land: "DE-NW" });
  const network: TimetableNetwork = {
    version: 7,
    places: [place("hbf"), place("hbf-tief"), place("halt"), { ...place("nowhere"), lon: null }],
    routes: new Map(),
    patterns: new Map([
      ["p", [0, 1, 2]],
      ["q", [1, 3]],
    ]),
    routePatterns: [],
    stations: new Map([[0, { tier: 1, members: [0, 1] }]]),
  };

  it("counts each train once per station over its stop places", () => {
    const rows = [
      { patternId: "p", category: "reg" },
      { patternId: "p", category: "hsr" },
      { patternId: "q", category: "sbahn" },
    ];
    expect(stationItems(network, rows)).toEqual([
      expect.objectContaining({ id: "hbf", tier: 1, trains: 3, longDistance: 1 }),
      expect.objectContaining({ id: "halt", tier: null, trains: 2, longDistance: 1 }),
    ]);
  });
});

describe("trains the timetable files twice", () => {
  const row = (tripKey: string, over: Partial<DayRow> = {}): DayRow => ({
    tripKey,
    routeKey: "r",
    patternId: "p",
    number: "00123",
    category: "reg",
    foreign: false,
    product: null,
    departureS: 3600,
    arrivalS: 7200,
    ...over,
  });

  it("are one row of the day, the one with the smallest trip key", () => {
    const network = {
      routes: new Map([["r", { operatorId: "nx" } as never]]),
      patterns: new Map([
        ["p", [0, 1, 2]],
        ["q", [0, 2]],
      ]),
    };
    const rows = [
      row("b"),
      row("a", { patternId: "q", number: "123" }),
      row("c", { departureS: 3660 }),
      row("d", { number: "124" }),
    ];
    expect(canonicalRows(network, rows).map(({ tripKey }) => tripKey)).toEqual(["a", "c", "d"]);
  });

  it("are one call on a board, also when the twins count their stops differently", () => {
    const call = (tripKey: string, stopIndex: number) =>
      ({ tripInstanceId: "t", tripKey, stopIndex }) as PlannedCall;
    const calls = canonicalCalls([call("b", 1), call("a", 2), call("a", 2)]);
    expect(calls.map(({ tripKey, stopIndex }) => [tripKey, stopIndex])).toEqual([["a", 2]]);
  });
});

describe("pageOf", () => {
  const items = ["a", "b", "c", "d", "e"];
  const list = { sort: "name" };
  const page = (from: readonly string[], cursor?: string) =>
    pageOf(from, (item) => item, list, cursor, 2);

  it("goes on after the last item, also when the list changed meanwhile", () => {
    const first = page(items);
    expect(first.items).toEqual(["a", "b"]);
    const cursor = first.nextCursor ?? "";
    expect(page(items, cursor).items).toEqual(["c", "d"]);
    expect(page(["x", ...items], cursor).items).toEqual(["c", "d"]);
    expect(page(["a", "c", "d", "e"], cursor).items).toEqual(["d", "e"]);
    expect(page(["a", "b"], cursor)).toEqual({ items: [], nextCursor: null });
  });

  it("refuses a cursor of another list", () => {
    const cursor = page(items).nextCursor ?? "";
    expect(() => pageOf(items, (item) => item, { sort: "size" }, cursor, 2)).toThrow(
      RefusedRequestError,
    );
    expect(() => page(items, "xyz")).toThrow(RefusedRequestError);
  });
});

describe("biggestFirst", () => {
  it("orders by the trains of the day the list shows, the tier only breaking a tie", () => {
    const stations = [
      { id: "a", trains: 120, longDistance: 40, tier: 1 },
      { id: "b", trains: 900, longDistance: 0, tier: 3 },
      { id: "c", trains: 120, longDistance: 10, tier: 2 },
    ];
    expect([...stations].sort(biggestFirst).map(({ id }) => id)).toEqual(["b", "a", "c"]);
  });
});

describe("the running trains of the live minute", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const pickers = (now: () => number) => {
    const asked: string[] = [];
    const service = new PickerService({
      timetable: {} as never,
      days: {} as never,
      catalog: { block: async () => [] },
      lines: { lineIdOf: () => null, prepare: () => undefined },
      background: {
        run: (key) => {
          asked.push(key);
          return true;
        },
      },
      logger: { error: () => undefined },
      now,
    });
    return { service, asked };
  };

  it("are prepared each minute shortly after the minute begins, by the clock the map shows", () => {
    vi.useFakeTimers();
    let shown = T + 30_000;
    const { service, asked } = pickers(() => shown);
    service.keepWarm();
    expect(asked).toEqual([]);
    shown += 30_000 + 2_000;
    vi.advanceTimersByTime(32_000);
    expect(asked).toHaveLength(1);
    shown += MIN;
    vi.advanceTimersByTime(MIN);
    expect(asked).toEqual([
      "running trains of the live minute",
      "running trains of the live minute",
    ]);
  });

  it("stop being prepared when told to stop", () => {
    vi.useFakeTimers();
    const { service, asked } = pickers(() => T);
    const stop = service.keepWarm();
    stop();
    vi.advanceTimersByTime(5 * MIN);
    expect(asked).toEqual([]);
  });
});

describe("a held value", () => {
  it("is read again on reload, and the new one is held", async () => {
    const memo = new Memo<number>(4, () => 0);
    await memo.get("minute", MIN, async () => 1);
    expect(await memo.get("minute", MIN, async () => 2)).toBe(1);
    expect(await memo.reload("minute", MIN, async () => 3)).toBe(3);
    expect(await memo.get("minute", MIN, async () => 4)).toBe(3);
  });
});

describe("which trips a source has to keep running", () => {
  it("are those the timetable has arrived by the instant", () => {
    expect(arrivedByTimetable({ arrival: T }, T)).toBe(true);
    expect(arrivedByTimetable({ arrival: T + 1 }, T)).toBe(false);
  });

  it("are looked at from the last stop of their pattern", () => {
    const network = { patterns: new Map([["p", [4, 7, 9]]]) };
    expect(lastStopIndex(network, "p")).toBe(2);
    expect(lastStopIndex(network, "unknown")).toBe(-1);
  });
});

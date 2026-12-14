import {
  NEUTRAL_CAUSE_CODE,
  type SignalNotice,
  type StationNotices,
} from "@gerlines/schema/signals";
import { StationBoard } from "@gerlines/schema/station-board";
import { describe, expect, it } from "vitest";
import type { AddedTrain } from "./added.ts";
import type { CallHistory, PredictionChange } from "./realtime.ts";
import { BoardService, type BoardServiceDependencies, decodeCursor } from "./service.ts";
import type { PatternStop, PlannedCall, TimetableReader } from "./timetable.ts";

const T = Date.parse("2026-11-13T16:00:00Z");
const MIN = 60_000;
const KOELN = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const BONN = "5eda9b92-2ddf-5610-b59b-ed665a8b2610";
const KOBLENZ = "6eda9b92-2ddf-5610-b59b-ed665a8b2610";
const AACHEN = "7eda9b92-2ddf-5610-b59b-ed665a8b2610";
const trainId = (n: number) => `0190f000-0000-7000-8000-00000000000${n}`;

const STOPS: PatternStop[] = [
  { stopIndex: 0, stopPlaceId: AACHEN, name: "Aachen Hbf" },
  { stopIndex: 1, stopPlaceId: KOELN, name: "Köln Hbf" },
  { stopIndex: 2, stopPlaceId: BONN, name: "Bonn Hbf" },
  { stopIndex: 3, stopPlaceId: KOBLENZ, name: "Koblenz Hbf" },
];

const plan = (n: number, minutes: number, overrides: Partial<PlannedCall> = {}): PlannedCall => ({
  tripInstanceId: trainId(n),
  serviceDate: "2026-11-13",
  version: 7,
  patternId: "p",
  routeKey: "r",
  tripKey: String(n),
  stopIndex: 1,
  stopCount: 4,
  stopPlaceId: KOELN,
  platform: "Gleis 4",
  dhid: null,
  arrival: T + (minutes - 2) * MIN,
  departure: T + minutes * MIN,
  boarding: true,
  alighting: true,
  train: {
    title: "RE5",
    productName: "RE",
    line: "RE5",
    trainNumber: `1230${n}`,
    category: "reg",
    foreign: false,
    operator: { id: "nx", name: "National Express" },
  },
  ...overrides,
});

const change = (delayMinutes: number, call: PlannedCall, more: Partial<PredictionChange> = {}) => ({
  sourceId: "delfi-gtfs-rt",
  stopIndex: 1,
  observedAt: T - 5 * MIN,
  arrival: (call.arrival ?? 0) + delayMinutes * MIN,
  departure: (call.departure ?? 0) + delayMinutes * MIN,
  arrivalDelayS: delayMinutes * 60,
  departureDelayS: delayMinutes * 60,
  cancelled: false,
  explicit: true,
  ...more,
});

const history = (
  changes: PredictionChange[] = [],
  more: Partial<CallHistory> = {},
): CallHistory => ({
  changes,
  otherStops: [],
  folded: [],
  platforms: [],
  spans: [],
  ...more,
});

function service(
  calls: readonly [PlannedCall, CallHistory][],
  more: Partial<BoardServiceDependencies> = {},
) {
  const reads: [number, number][] = [];
  const timetable = {
    version: async () => ({ id: 7, label: "test" }),
    family: async (_version: number, id: string) =>
      id === KOELN
        ? { id, name: "Köln Hbf", eva: 8000207, evas: [8000207], stopPlaceIds: [id] }
        : null,
    calls: async (_ids: readonly string[], from: number, to: number) => {
      reads.push([from, to]);
      return calls
        .map(([call]) => call)
        .filter(({ departure, arrival }) => {
          const time = departure ?? arrival ?? 0;
          return time >= from && time < to;
        });
    },
    patternStops: async () => new Map([["7:p", STOPS]]),
  } as unknown as TimetableReader;
  const board = new BoardService({
    timetable,
    realtime: {
      histories: async (wanted) =>
        wanted.map(
          (call) =>
            calls.find(([{ tripInstanceId }]) => tripInstanceId === call.tripInstanceId)?.[1] ??
            history(),
        ),
    },
    catalog: { block: async () => [] },
    logger: { error: () => undefined },
    now: () => T + 30 * 24 * 60 * MIN,
    ...more,
  });
  const ask = (query: Partial<Parameters<BoardService["board"]>[0]> = {}) =>
    board.board({
      stationId: KOELN,
      at: T,
      direction: "departures",
      minutes: 60,
      limit: 60,
      cursor: null,
      ...query,
    });
  return { ask, reads };
}

const neutral = (number: string, minutes: number): SignalNotice => ({
  neutral: true,
  causeCode: NEUTRAL_CAUSE_CODE,
  eva: 8000207,
  train: { category: "RE", number, line: "RE5" },
  scheduledAt: new Date(T + minutes * MIN).toISOString(),
  sourceId: "db-iris",
});

describe("BoardService", () => {
  it("prepares the lines of a day only for a station it knows", async () => {
    const prepared: number[] = [];
    const lines = { prepare: (at: number) => void prepared.push(at), lineIdOf: () => null };
    const { ask } = service([], { lines });
    expect(await ask({ stationId: BONN })).toBeNull();
    expect(prepared).toEqual([]);
    await ask();
    expect(prepared).toEqual([T]);
  });

  it("lists a train by its scheduled or its predicted time, late ones from before the window too", async () => {
    const late = plan(1, -50);
    const gone = plan(2, -5);
    const soon = plan(3, 10);
    const later = plan(4, 70);
    const { ask } = service([
      [late, history([change(55, late)])],
      [gone, history([change(0, gone)])],
      [soon, history()],
      [later, history()],
    ]);
    const board = await ask();
    expect(StationBoard.parse(board)).toEqual(board);
    expect(board?.rows.map((row) => [row.train.trainNumber, row.delaySeconds])).toEqual([
      ["12301", 3300],
      ["12303", null],
    ]);
    expect(board?.rows[1]).toMatchObject({
      timeKind: "none",
      predictedTime: null,
      platform: { scheduled: "4", actual: null, changed: null },
      end: { name: "Koblenz Hbf" },
      via: [{ name: "Bonn Hbf" }, { name: "Koblenz Hbf" }],
    });
    expect(board?.realtime).toMatchObject({ state: "current", ageSeconds: 300, rows: 1 });
  });

  it("says where a train ends early, and whether a cancellation is the run or the call", async () => {
    const short = plan(1, 5);
    const stopOnly = plan(2, 6);
    const run = plan(3, 7);
    const gone = (stopIndex: number) => change(0, short, { stopIndex, cancelled: true });
    const { ask } = service([
      [short, history([change(0, short)], { otherStops: [gone(3)] })],
      [stopOnly, history([change(0, stopOnly, { cancelled: true })])],
      [run, history([change(0, run, { cancelled: true })], { otherStops: [0, 2, 3].map(gone) })],
    ]);
    const rows = (await ask())?.rows ?? [];
    expect(rows.map(({ state, cancelledScope }) => [state, cancelledScope])).toEqual([
      ["changed", null],
      ["cancelled", "stop"],
      ["cancelled", "run"],
    ]);
    expect(rows[0]).toMatchObject({
      end: { name: "Bonn Hbf" },
      plannedEnd: { name: "Koblenz Hbf" },
    });
    expect(rows[1]?.predictedTime).toBeNull();
  });

  it("lists arrivals with the stops before and the origin, and no arrival at a first stop", async () => {
    const first = plan(2, 8, { arrival: null });
    const { ask } = service([
      [plan(1, 5), history()],
      [first, history()],
    ]);
    const board = await ask({ direction: "arrivals" });
    expect(board?.rows).toHaveLength(1);
    expect(board?.rows[0]).toMatchObject({
      end: { name: "Aachen Hbf" },
      via: [{ name: "Aachen Hbf" }],
    });
  });

  it("starts the window at from and keeps what was known at at", async () => {
    const gone = plan(1, -20);
    const { ask } = service([
      [gone, history([change(4, gone)])],
      [plan(2, 10), history()],
    ]);
    const earlier = await ask({ from: T - 60 * MIN });
    expect(earlier?.rows.map(({ train }) => train.trainNumber)).toEqual(["12301"]);
    expect(earlier?.at).toBe(new Date(T).toISOString());
    expect(earlier?.window.from).toBe(new Date(T - 60 * MIN).toISOString());
  });

  it("pages in board order without a gap or a repeat", async () => {
    const { ask } = service([1, 2, 3, 4, 5].map((n) => [plan(n, n < 4 ? 5 : n + 2), history()]));
    const first = await ask({ limit: 2 });
    const second = await ask({ limit: 2, cursor: first?.nextCursor ?? null });
    const third = await ask({ limit: 2, cursor: second?.nextCursor ?? null });
    const numbers = [first, second, third].flatMap((board) =>
      (board?.rows ?? []).map((row) => row.train.trainNumber),
    );
    expect(numbers).toEqual(["12301", "12302", "12303", "12304", "12305"]);
    expect(third?.nextCursor).toBeNull();
    expect(first?.total).toBe(5);
    expect(() => decodeCursor("bm90IGEgY3Vyc29y")).toThrow("not a cursor");
  });

  it("answers the next poll of finished hours from memory, the other direction reading one hour more", async () => {
    const { ask, reads } = service([[plan(1, 5), history()]]);
    await ask();
    await ask({ at: T + 10 * MIN, minutes: 50 });
    expect(reads).toEqual([[T - 180 * MIN, T + 60 * MIN]]);
    await ask({ direction: "arrivals" });
    expect(reads[1]).toEqual([T + 60 * MIN, T + 120 * MIN]);
  });

  it("gives a neutral cause only by train number and planned time, and leaves quality notes out", async () => {
    const notices = {
      stationNotices: async () =>
        ({
          notices: [
            neutral("12301", 5),
            neutral("12302", 30),
            {
              neutral: false,
              causeCode: "quality.wifi",
              train: { category: "RE", number: "12302", line: "RE5" },
              scheduledAt: new Date(T + 6 * MIN).toISOString(),
              endedAt: null,
              tripInstanceId: trainId(2),
              stopIndex: 1,
            },
          ],
          coverage: { reason: null },
        }) as unknown as StationNotices,
    };
    const { ask } = service(
      [
        [plan(1, 5), history()],
        [plan(2, 6), history()],
      ],
      { notices },
    );
    const board = await ask();
    expect(board?.notices).toBe("included");
    expect(board?.rows.map((row) => row.causes)).toEqual([[NEUTRAL_CAUSE_CODE], []]);
  });

  it("goes without causes when the notices fail or take too long", async () => {
    const never = { stationNotices: () => new Promise<StationNotices>(() => undefined) };
    const { ask } = service([[plan(1, 5), history()]], { notices: never, noticeDeadlineMs: 5 });
    expect((await ask())?.notices).toBe("unavailable");
  });

  it("lists an added train with a number once the feed has named it and counts one without", async () => {
    const train = (n: number, trainNumber: string | null, knownAt: number): AddedTrain => ({
      tripInstanceId: trainId(n),
      serviceDate: "2026-11-13",
      knownAt,
      trainNumber,
      category: null,
      operator: null,
      stops: STOPS.map((stop) => ({
        ...stop,
        arrival: T + (stop.stopIndex * 10 - 2) * MIN,
        departure: T + stop.stopIndex * 10 * MIN,
        platform: null,
      })),
    });
    const trains = [
      train(6, "99001", T - MIN),
      train(7, null, T - MIN),
      train(8, "99002", T + MIN),
    ];
    const { ask } = service([], {
      added: { of: async (date) => (date === "2026-11-13" ? trains : []) },
    });
    const board = await ask();
    expect(StationBoard.parse(board)).toEqual(board);
    expect(board?.rows).toHaveLength(1);
    expect(board?.rows[0]).toMatchObject({
      state: "added",
      train: { title: "99001", category: "other" },
      end: { name: "Koblenz Hbf" },
    });
    expect(board?.unnamedAdded).toBe(1);
  });

  it("knows no other station", async () => {
    expect(await service([]).ask({ stationId: BONN })).toBeNull();
  });
});

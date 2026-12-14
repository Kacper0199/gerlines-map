import { type Board, type BoardRow, OPENBOARDS_BOARD_SOURCE } from "@gerlines/schema";
import { StationBoard, type StationBoardRow } from "@gerlines/schema/station-board";
import { describe, expect, it } from "vitest";
import { ConfigurationError } from "../config.ts";
import { liveReadOf, warmInstant, withSettings } from "./config.ts";
import { LIVE_MINUTES_MAX, LiveBoards } from "./openboards.ts";
import type { BoardQuery } from "./service.ts";

const NOW = Date.parse("2026-11-18T12:00:00Z");
const KOELN = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const BONN = "5eda9b92-2ddf-5610-b59b-ed665a8b2610";
const TRAIN = "0190f000-0000-7000-8000-000000000001";

const known: StationBoardRow = {
  key: `${TRAIN}:1`,
  train: {
    tripInstanceId: TRAIN,
    serviceDate: "2026-11-18",
    title: "RE5",
    productName: "RE",
    line: "RE5",
    lineId: "re5.nx",
    trainNumber: "90001",
    category: "rfast",
    foreign: false,
    operator: null,
  },
  stopIndex: 1,
  stopPlaceId: KOELN,
  scheduledTime: "2026-11-18T12:05:00.000Z",
  predictedTime: null,
  timeKind: "none",
  delaySeconds: null,
  platform: { scheduled: null, actual: null, changed: null },
  state: "scheduled",
  cancelledScope: null,
  end: { stopPlaceId: BONN, name: "Bonn Hbf" },
  plannedEnd: null,
  via: [{ stopPlaceId: BONN, name: "Bonn Hbf", state: "scheduled" }],
  causes: [],
  sourceId: null,
  knownAt: null,
};

const base: StationBoard = {
  station: { id: KOELN, name: "Köln Hbf", eva: 8000207, stopPlaceIds: [KOELN] },
  provider: "timetable",
  direction: "departures",
  at: "2026-11-18T12:00:00.000Z",
  window: { from: "2026-11-18T12:00:00.000Z", to: "2026-11-18T13:00:00.000Z", minutes: 60 },
  total: 1,
  rows: [known],
  nextCursor: null,
  realtime: { state: "none", knownAt: null, ageSeconds: null, rows: 0 },
  notices: "included",
  timetableVersion: "test",
  sources: [],
};

const live = (number: string, overrides: Partial<BoardRow> = {}): BoardRow => ({
  stopId: `20261118-0a1b2c3d-0000-4000-8000-0000000${number}/8000207_D_1`,
  eva: 8000207,
  train: { category: "RE", number, line: "RE5", filter: null },
  scheduledTime: "2026-11-18T12:05:00Z",
  predictedTime: "2026-11-18T12:09:00Z",
  delaySeconds: 240,
  platform: { scheduled: "4", actual: "5", changed: true },
  state: "changed",
  cancelledScope: null,
  cancelledAt: null,
  destinationOrOrigin: "Bonn Hbf",
  calls: [{ name: "Bonn Hbf", state: "scheduled" }],
  reasons: ["operational.crew"],
  notes: [],
  planMissing: false,
  repeatedHour: false,
  knownAt: "2026-11-18T12:00:00Z",
  timeSource: "preview",
  ...overrides,
});

const answer = (
  rows: BoardRow[],
  state: "complete" | "partial" | "none" = "complete",
  reasons: string[] = [],
) =>
  ({
    departures: rows,
    arrivals: [],
    realtime: { state: "current", knownAt: "2026-11-18T12:00:00Z", ageSeconds: 0 },
    coverage: { state, reasons },
  }) as unknown as Board;

function boards(read: () => Promise<Board>) {
  let reads = 0;
  const requests: unknown[] = [];
  const service = new LiveBoards({
    boards: { board: async () => base },
    read: (request) => {
      reads += 1;
      requests.push(request);
      return read();
    },
    logger: { error: () => undefined },
    now: () => NOW,
    deadlineMs: 20,
  });
  const ask = (query: Partial<BoardQuery> = {}) =>
    service.board({
      stationId: KOELN,
      at: NOW,
      direction: "departures",
      minutes: 60,
      limit: 60,
      cursor: null,
      ...query,
    });
  return { ask, reads: () => reads, requests };
}

describe("LiveBoards", () => {
  it("takes times and platforms from OpenBoards, the train from the timetable, and no cause", async () => {
    const { ask, reads } = boards(async () => answer([live("90001"), live("90002")]));
    const board = await ask();
    expect(StationBoard.parse(board)).toEqual(board);
    expect(board?.provider).toBe("openboards");
    expect(board?.rows[0]).toMatchObject({
      key: known.key,
      train: known.train,
      delaySeconds: 240,
      platform: { actual: "5", changed: true },
      end: known.end,
      causes: [],
    });
    expect(board?.rows[1]).toMatchObject({
      train: { tripInstanceId: null, title: "RE5", category: "rfast" },
      end: null,
      endName: "Bonn Hbf",
    });
    expect(board?.sources?.at(-1)).toMatchObject({
      id: OPENBOARDS_BOARD_SOURCE.id,
      attribution: "DB InfraGO AG",
    });
    await ask({ direction: "arrivals" });
    expect(reads()).toBe(1);
  });

  it("answers any instant but now from the database without a request", async () => {
    const { ask, reads } = boards(async () => answer([live("90001")]));
    expect((await ask({ at: NOW - 10 * 60_000 }))?.provider).toBe("timetable");
    expect((await ask({ minutes: 600 }))?.provider).toBe("timetable");
    expect(reads()).toBe(0);
  });

  it("asks DB once per station and minute whatever window, instant or direction is wanted", async () => {
    const { ask, requests } = boards(async () => answer([live("90001")]));
    for (let minutes = 1; minutes <= LIVE_MINUTES_MAX; minutes += 1) {
      await ask({ minutes, at: NOW + (minutes % 5) * 60_000 - 120_000 });
    }
    await ask({ minutes: LIVE_MINUTES_MAX + 1 });
    expect(requests).toEqual([{ eva: 8000207, from: NOW - 120_000, minutes: 65 }]);
  });

  it("cuts the wanted window out of the fetched one, a late train by its predicted time", async () => {
    const at = (minute: number) => new Date(NOW + minute * 60_000).toISOString();
    const { ask } = boards(async () =>
      answer([
        live("90001", { scheduledTime: at(-9), predictedTime: at(-1) }),
        live("90002", { scheduledTime: at(-20), predictedTime: at(3) }),
        live("90003", { scheduledTime: at(9), predictedTime: null }),
        live("90004", { scheduledTime: at(10), predictedTime: at(10) }),
      ]),
    );
    const board = await ask({ minutes: 10 });
    expect(board?.rows.map(({ train }) => train.trainNumber)).toEqual(["90002", "90003"]);
    expect(board?.total).toBe(2);
  });

  it("answers from the database when one of the two lists is missing, as past the budget", async () => {
    const { ask } = boards(async () => answer([live("90001")], "partial", ["answer_missing"]));
    expect((await ask())?.provider).toBe("timetable");
  });

  it("falls back to the database when DB fails, is late or holds nothing", async () => {
    const failing = boards(async () => {
      throw new Error("no answer");
    });
    const late = boards(() => new Promise<Board>(() => undefined));
    const empty = boards(async () => answer([], "none"));
    for (const { ask } of [failing, late, empty]) {
      expect((await ask())?.provider).toBe("timetable");
    }
  });
});

describe("board settings", () => {
  it("is off without BOARDS_OPENBOARDS and refuses it without the key's variables", () => {
    expect(liveReadOf({})).toBeUndefined();
    expect(() => liveReadOf({ BOARDS_OPENBOARDS: "yes" })).toThrow(ConfigurationError);
    expect(() => liveReadOf({ BOARDS_OPENBOARDS: "1" })).toThrow("BOARDS_OPENBOARDS needs");
  });

  it("reads the instant to prepare at start", () => {
    expect(warmInstant({}, NOW)).toBe(NOW);
    const at = "2026-11-13T16:00:00Z";
    expect(warmInstant({ BOARDS_WARM_AT: at }, NOW)).toBe(Date.parse(at));
    expect(() => warmInstant({ BOARDS_WARM_AT: "tomorrow" }, NOW)).toThrow(ConfigurationError);
  });

  it("keeps the settings a database URL carries", () => {
    const options = (url: string) => new URL(withSettings(url)).searchParams.get("options");
    expect(options("postgres://u@h/db")).toBe("-c default_transaction_read_only=on -c jit=off");
    expect(options("postgres://u@h/db?options=-c%20work_mem%3D32MB")).toBe(
      "-c work_mem=32MB -c default_transaction_read_only=on -c jit=off",
    );
  });
});

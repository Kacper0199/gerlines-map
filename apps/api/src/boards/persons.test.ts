import type { SignalNotice, StationNotices } from "@gerlines/schema/signals";
import { NEUTRAL_CAUSE_CODE } from "@gerlines/schema/signals/persons";
import { StationBoard } from "@gerlines/schema/station-board";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  AT,
  LEAKED,
  LEAKY_ROWS,
  leakyStore,
  STATION,
  STATION_EVA,
  TRAINS,
} from "../signals/persons-rows.test-support.ts";
import { SignalsService } from "../signals/service.ts";
import { boardHttp } from "./http.ts";
import { registerBoardRoutes } from "./routes.ts";
import { BoardService, type BoardServiceDependencies } from "./service.ts";
import type { PlannedCall, TimetableReader } from "./timetable.ts";

/**
 * Rule 1 of docs/signals.md at the station board, from the notice rows to the answer of the route: a cause that
 * involves persons stands at a train as the neutral class only, once, found by train number and planned time, and
 * nothing else of its notice reaches the board. Station, trains, times and messages are invented.
 */
const NOW = Date.parse(AT);
const OTHER_STATION = "0b8a3c0a-0000-5000-8000-000000009903";
const tripOf = (number: string) => `0b8a3c0a-0000-5000-8000-000000${number}`;

const planned = (train: (typeof TRAINS)[number]): PlannedCall => {
  const departure = Date.parse(`2030-01-01T${train.planned}:00Z`);
  return {
    tripInstanceId: tripOf(train.number),
    serviceDate: "2030-01-01",
    version: 7,
    patternId: "p",
    routeKey: "r",
    tripKey: train.number,
    stopIndex: 1,
    stopCount: 2,
    stopPlaceId: STATION,
    platform: "4",
    dhid: null,
    arrival: departure - 120_000,
    departure,
    boarding: true,
    alighting: true,
    train: {
      title: "XX 9",
      productName: "XX",
      line: null,
      trainNumber: train.number,
      category: "reg",
      foreign: false,
      operator: null,
    },
  };
};

function board(notices: BoardServiceDependencies["notices"]) {
  const calls = TRAINS.map(planned);
  const timetable = {
    version: async () => ({ id: 7, label: "test" }),
    family: async (_version: number, id: string) =>
      id === STATION
        ? {
            id,
            name: "Beispielstadt Hbf",
            eva: STATION_EVA,
            evas: [STATION_EVA],
            stopPlaceIds: [id],
          }
        : null,
    calls: async (_ids: readonly string[], from: number, to: number) =>
      calls.filter(({ departure }) => (departure ?? 0) >= from && (departure ?? 0) < to),
    patternStops: async () =>
      new Map([
        [
          "7:p",
          [
            { stopIndex: 0, stopPlaceId: OTHER_STATION, name: "Musterstadt" },
            { stopIndex: 1, stopPlaceId: STATION, name: "Beispielstadt Hbf" },
          ],
        ],
      ]),
  } as unknown as TimetableReader;
  const service = new BoardService({
    timetable,
    realtime: { histories: async (wanted) => wanted.map(() => emptyHistory()) },
    catalog: { block: async () => [] },
    logger: { error: () => undefined },
    now: () => NOW,
    notices,
  });
  const hono = new Hono();
  const http = boardHttp({
    logger: { error: () => undefined },
    now: () => NOW,
    peerAddress: () => "192.0.2.1",
  });
  registerBoardRoutes(hono, http, service);
  return hono.request(`/api/v1/stations/${STATION}/board?at=${AT}`);
}

const emptyHistory = () => ({ changes: [], otherStops: [], folded: [], platforms: [], spans: [] });

const causesByTrain = (answer: StationBoard) =>
  Object.fromEntries(answer.rows.map((row) => [row.train.trainNumber, row.causes]));

describe("rule 1 at the station board", () => {
  it("shows a persons notice as the neutral class at its train, once, and nothing else of it", async () => {
    const response = await board(new SignalsService(leakyStore(), () => NOW));
    expect(response.status).toBe(200);
    const text = await response.text();
    const answer = StationBoard.parse(JSON.parse(text));
    expect(answer.notices).toBe("included");
    expect(causesByTrain(answer)).toEqual({
      "990001": [NEUTRAL_CAUSE_CODE],
      "990002": [NEUTRAL_CAUSE_CODE],
      "990003": [NEUTRAL_CAUSE_CODE],
      "990004": [NEUTRAL_CAUSE_CODE],
      "990005": ["operational.preceding_train"],
      "990006": [],
    });
    expect(LEAKY_ROWS.filter((row) => row.train_number === "990001")).toHaveLength(2);
    expect(text).not.toMatch(LEAKED);
    expect(text.match(/external\.emergency/g)).toHaveLength(4);
  });

  it("holds no count of persons notices: forty messages at one train and stop read as one cause", async () => {
    const many = Array.from({ length: 40 }, () => LEAKY_ROWS[0]).filter((row) => row !== undefined);
    const answer = StationBoard.parse(
      await (await board(new SignalsService(leakyStore(many), () => NOW))).json(),
    );
    expect(causesByTrain(answer)["990001"]).toEqual([NEUTRAL_CAUSE_CODE]);
    expect(JSON.stringify(answer).match(/external\.emergency/g)).toHaveLength(1);
  });

  it("puts a neutral notice on no train by a link, another planned time or another number", async () => {
    const neutral = (overrides: Record<string, unknown>) =>
      ({
        neutral: true,
        causeCode: NEUTRAL_CAUSE_CODE,
        eva: STATION_EVA,
        train: { category: "XX", number: null, line: null },
        scheduledAt: null,
        sourceId: "db-iris",
        ...overrides,
      }) as unknown as SignalNotice;
    const hostile = {
      stationNotices: async () =>
        ({
          notices: [
            neutral({ tripInstanceId: tripOf("990001"), stopIndex: 1, linkMethod: "train_number" }),
            neutral({
              train: { category: "XX", number: "990002", line: null },
              scheduledAt: "2030-01-01T11:40:00.000Z",
            }),
            neutral({
              train: { category: "XX", number: "990009", line: null },
              scheduledAt: "2030-01-01T11:15:00.000Z",
            }),
            neutral({ train: { category: "XX", number: "990004", line: null } }),
          ],
          coverage: { reason: null },
        }) as unknown as StationNotices,
    };
    const answer = StationBoard.parse(await (await board(hostile)).json());
    expect(answer.notices).toBe("included");
    expect(answer.rows).toHaveLength(TRAINS.length);
    expect(answer.rows.flatMap((row) => row.causes)).toEqual([]);
  });
});

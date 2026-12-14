import type { Board, BoardRow } from "@gerlines/schema";
import { NEUTRAL_CAUSE_CODE } from "@gerlines/schema/signals/persons";
import { StationBoard, type StationBoardRow } from "@gerlines/schema/station-board";
import { describe, expect, it } from "vitest";
import { LiveBoards, liveRow } from "./openboards.ts";

/**
 * Rule 1 of docs/signals.md where a live board of DB OpenBoards is mapped onto ours: no cause is taken over, neither
 * the live row's own (the reader gives the neutral class for a persons cause, a named cause for others, and counts
 * the texts it left out) nor the one the timetable row of the same train carries from the notices. Station, trains
 * and times are invented.
 */
const NOW = Date.parse("2030-01-01T11:00:00Z");
const STATION = "0b8a3c0a-0000-5000-8000-000000009901";
const OTHER = "0b8a3c0a-0000-5000-8000-000000009903";
const TRAIN = "0b8a3c0a-0000-5000-8000-000000990001";

const known: StationBoardRow = {
  key: `${TRAIN}:1`,
  train: {
    tripInstanceId: TRAIN,
    serviceDate: "2030-01-01",
    title: "XX 9",
    productName: "XX",
    line: null,
    lineId: null,
    trainNumber: "990001",
    category: "reg",
    foreign: false,
    operator: null,
  },
  stopIndex: 1,
  stopPlaceId: STATION,
  scheduledTime: "2030-01-01T11:05:00.000Z",
  predictedTime: null,
  timeKind: "none",
  delaySeconds: null,
  platform: { scheduled: null, actual: null, changed: null },
  state: "scheduled",
  cancelledScope: null,
  end: { stopPlaceId: OTHER, name: "Musterstadt" },
  plannedEnd: null,
  via: [{ stopPlaceId: OTHER, name: "Musterstadt", state: "scheduled" }],
  causes: [NEUTRAL_CAUSE_CODE],
  sourceId: null,
  knownAt: null,
};

const base: StationBoard = {
  station: { id: STATION, name: "Beispielstadt Hbf", eva: 9900001, stopPlaceIds: [STATION] },
  provider: "timetable",
  direction: "departures",
  at: "2030-01-01T11:00:00.000Z",
  window: { from: "2030-01-01T11:00:00.000Z", to: "2030-01-01T12:00:00.000Z", minutes: 60 },
  total: 1,
  rows: [known],
  nextCursor: null,
  realtime: { state: "none", knownAt: null, ageSeconds: null, rows: 0 },
  notices: "included",
  timetableVersion: "test",
  sources: [],
};

/** A live row as the OpenBoards reader gives it, with what a careless reader could have left on it besides. */
const live = (number: string, minute: string, overrides: Record<string, unknown>): BoardRow =>
  ({
    stopId: `20300101-0a1b2c3d-0000-4000-8000-000000${number}/9900001_D_1`,
    eva: 9900001,
    train: { category: "XX", number, line: null, filter: null },
    scheduledTime: `2030-01-01T11:${minute}:00Z`,
    predictedTime: `2030-01-01T11:${minute}:00Z`,
    delaySeconds: 0,
    platform: { scheduled: "4", actual: "4", changed: false },
    state: "scheduled",
    cancelledScope: null,
    cancelledAt: null,
    destinationOrOrigin: "Musterstadt",
    calls: [{ name: "Musterstadt", state: "scheduled" }],
    reasons: [],
    notes: [],
    planMissing: false,
    repeatedHour: false,
    knownAt: "2030-01-01T11:00:00Z",
    timeSource: "preview",
    ...overrides,
  }) as unknown as BoardRow;

const LIVE_ROWS = [
  live("990001", "05", { reasons: [NEUTRAL_CAUSE_CODE], disruptions: [], withheldTexts: 2 }),
  live("990002", "10", {
    reasons: [NEUTRAL_CAUSE_CODE, "construction"],
    notes: ["quality.reservation"],
    disruptions: [{ cause: "construction", effect: "impairment", priority: 20 }],
    withheldTexts: 1,
    disruptionText: "Personen im Gleis",
    messageId: "invented-message-31",
    riskCode: 7,
  }),
  live("990003", "15", { reasons: ["operational.crew"] }),
];

const LEAKED =
  /emergency|construction|operational\.crew|quality\.|Personen|invented-message-31|disruption|withheld|riskCode|reasons|"notes"/;

function boards(rows: BoardRow[]) {
  const service = new LiveBoards({
    boards: { board: async () => base },
    read: async () =>
      ({
        departures: rows,
        arrivals: [],
        realtime: { state: "current", knownAt: "2030-01-01T11:00:00Z", ageSeconds: 0 },
        coverage: { state: "complete", reasons: [] },
      }) as unknown as Board,
    logger: { error: () => undefined },
    now: () => NOW,
    deadlineMs: 50,
  });
  return service.board({
    stationId: STATION,
    at: NOW,
    direction: "departures",
    minutes: 60,
    limit: 60,
    cursor: null,
  });
}

describe("rule 1 where an OpenBoards board becomes ours", () => {
  it("takes over no cause, no note, no disruption and no count of withheld texts, for any row", async () => {
    const board = await boards(LIVE_ROWS);
    expect(StationBoard.parse(board)).toEqual(board);
    expect(board?.provider).toBe("openboards");
    expect(board?.rows.map((row) => [row.train.trainNumber, row.causes])).toEqual([
      ["990001", []],
      ["990002", []],
      ["990003", []],
    ]);
    expect(board?.notices).toBe("unavailable");
    expect(JSON.stringify(board)).not.toMatch(LEAKED);
  });

  it("drops the cause the timetable row of the same train carries from the notices", async () => {
    const board = await boards(LIVE_ROWS);
    expect(board?.rows[0]).toMatchObject({ key: known.key, train: known.train, causes: [] });
    expect(known.causes).toEqual([NEUTRAL_CAUSE_CODE]);
  });

  it("builds each row from named fields only, so nothing a live row holds besides can pass", () => {
    const [persons] = LIVE_ROWS;
    const row = liveRow(persons as BoardRow, known, "2030-01-01");
    expect(Object.keys(row).sort()).toEqual(
      [
        "cancelledScope",
        "causes",
        "delaySeconds",
        "end",
        "endName",
        "key",
        "knownAt",
        "plannedEnd",
        "platform",
        "predictedTime",
        "scheduledTime",
        "sourceId",
        "state",
        "stopIndex",
        "stopPlaceId",
        "timeKind",
        "train",
        "via",
      ].sort(),
    );
    expect(row.causes).toEqual([]);
  });
});

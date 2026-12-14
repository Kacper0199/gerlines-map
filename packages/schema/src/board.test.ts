import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BOARD_SOURCE,
  Board,
  type BoardRow,
  NO_LICENCE,
  OPENBOARDS_BOARD_SOURCE,
} from "./board.ts";

function row(overrides: Partial<BoardRow> = {}): BoardRow {
  return {
    stopId: "-8932280174819851842-2611121541-6",
    eva: 8000207,
    train: { category: "ICE", number: "28", line: null, filter: "F" },
    scheduledTime: "2026-11-12T17:11:00Z",
    predictedTime: "2026-11-12T17:20:00Z",
    delaySeconds: 540,
    platform: { scheduled: "5 A-C", actual: "4 A-C", changed: true },
    state: "changed",
    cancelledScope: null,
    cancelledAt: null,
    destinationOrOrigin: "Dortmund Hbf",
    calls: [
      { name: "Düsseldorf Hbf", state: "scheduled" },
      { name: "Bochum Hbf", state: "scheduled" },
      { name: "Dortmund Hbf", state: "scheduled" },
    ],
    reasons: ["operational.crew"],
    notes: [],
    planMissing: false,
    repeatedHour: false,
    knownAt: "2026-11-12T17:48:42Z",
    ...overrides,
  };
}

function board(rows: BoardRow[] = [row()]): unknown {
  return {
    station: { eva: 8000207, name: "Köln Hbf", evas: [8000207] },
    at: "2026-11-12T17:48:42Z",
    window: { from: "2026-11-12T17:00:00Z", to: "2026-11-12T18:00:00Z", minutes: 60 },
    departures: rows,
    arrivals: [],
    realtime: {
      state: "current",
      knownAt: "2026-11-12T17:48:42Z",
      ageSeconds: 0,
      freshSeconds: 600,
      maxAgeSeconds: 7200,
      answers: [{ eva: 8000207, knownAt: "2026-11-12T17:48:42Z", held: "stops", stops: 978 }],
    },
    planSlots: [
      {
        date: "2026-11-12",
        hour: 18,
        eva: 8000207,
        inWindow: true,
        knownAt: "2026-11-12T17:48:41Z",
        held: "stops",
        stops: 62,
      },
    ],
    coverage: {
      state: "complete",
      reasons: [],
      evas: [{ eva: 8000207, state: "complete", reasons: [] }],
    },
    knownAt: "2026-11-12T17:48:42Z",
    hiddenCalls: 0,
    replacedCalls: 0,
    movedCalls: 0,
    source: BOARD_SOURCE,
  };
}

describe("Board", () => {
  it("matches the committed JSON Schema", async () => {
    const schema = `${JSON.stringify(z.toJSONSchema(Board, { io: "output" }), null, 2)}\n`;
    await expect(schema).toMatchFileSnapshot("./__snapshots__/board.schema.json.snap");
  });

  it("accepts a real row of Köln Hbf and a row of the changes alone", () => {
    const changesOnly = row({
      stopId: "7063061437792056255-2611121732-8",
      train: { category: null, number: null, line: "S19", filter: null },
      scheduledTime: null,
      delaySeconds: null,
      platform: { scheduled: null, actual: null, changed: false },
      state: "scheduled",
      destinationOrOrigin: null,
      calls: [],
      reasons: ["construction"],
      planMissing: true,
    });
    expect(Board.safeParse(board([row(), changesOnly])).success).toBe(true);
  });

  it("takes reasons only as cause codes, so no source code or text of a message fits (invented row)", () => {
    const invented = {
      stopId: "9999000000000000111-3001011100-3",
      eva: 9900001,
      train: { category: "ICE", number: "991234", line: null, filter: "F" },
      scheduledTime: "2030-01-01T11:00:00Z",
      predictedTime: "2030-01-01T11:09:00Z",
      destinationOrOrigin: "Beispielstadt Hbf",
      calls: [{ name: "Beispielstadt Hbf", state: "scheduled" as const }],
    };
    for (const reason of ["7", "Notarzteinsatz auf der Strecke", "POLIZEIEINSATZ", "iris:7"]) {
      expect(Board.safeParse(board([row({ ...invented, reasons: [reason] })])).success).toBe(false);
    }
    expect(
      Board.safeParse(board([row({ ...invented, reasons: ["external.emergency"] })])).success,
    ).toBe(true);
  });

  it("refuses times without a zone, unknown states and a missing field", () => {
    expect(Board.safeParse(board([row({ scheduledTime: "2026-11-12T18:11:00" })])).success).toBe(
      false,
    );
    expect(
      Board.safeParse(board([row({ state: "delayed" as unknown as BoardRow["state"] })])).success,
    ).toBe(false);
    const { knownAt: _dropped, ...partial } = row();
    expect(Board.safeParse(board([partial as BoardRow])).success).toBe(false);
  });

  it("names the source with its licence and holders in the train card's types", () => {
    expect(BOARD_SOURCE).toEqual({
      id: "db-iris",
      name: "DB Timetables",
      attribution: "Deutsche Bahn AG",
      holders: [
        {
          name: "Deutsche Bahn AG",
          role: "publisher",
          url: "https://developers.deutschebahn.com/db-api-marketplace/apis/",
        },
      ],
      licence: { id: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
    });
    const withoutHolders = { ...BOARD_SOURCE, holders: [] };
    expect(Board.safeParse({ ...(board() as object), source: withoutHolders }).success).toBe(false);
    const plainLink = { ...BOARD_SOURCE, licence: { id: "CC-BY-4.0", url: "http://example.org" } };
    expect(Board.safeParse({ ...(board() as object), source: plainLink }).success).toBe(false);
  });

  it("takes instants in UTC with Z only, as the train card does", () => {
    expect(
      Board.safeParse({ ...(board() as object), at: "2026-11-12T18:48:42+01:00" }).success,
    ).toBe(false);
  });
});

function openBoardsRow(overrides: Partial<BoardRow> = {}): BoardRow {
  return row({
    stopId: "20261117-0a1b2c3d-0000-4000-8000-00000000abcd/8000207_D_3",
    train: { category: "RE", number: "90001", line: "RE90", filter: null },
    platform: { scheduled: "7", actual: "7", changed: false },
    state: "scheduled",
    reasons: ["operational.preceding_train"],
    timeSource: "preview",
    callsComplete: false,
    journeyType: "regular",
    related: [{ relation: "travels_with", category: "RE", number: "90002", line: null }],
    replacementVehicle: null,
    disruptions: [{ cause: "construction", effect: "impairment", priority: 20 }],
    withheldTexts: 1,
    ...overrides,
  });
}

function openBoardsBoard(rows: BoardRow[]): unknown {
  return {
    ...(board(rows) as object),
    planSlots: [],
    source: OPENBOARDS_BOARD_SOURCE,
    sourceAnswers: [
      {
        list: "departures",
        fetchedAt: "2026-11-12T17:48:42Z",
        status: 200,
        held: "stops",
        entries: 12,
        consideredStopPlaces: ["8000207", "151200"],
        truncatedTransportTypes: [],
        maxEntriesPerTransportType: 50,
        nonRailEntries: 0,
        nonEvaEntries: 0,
        invalidEntries: 0,
      },
    ],
  };
}

describe("Board from OpenBoards", () => {
  it("accepts the OpenBoards fields beside an IRIS row, which needs none of them", () => {
    expect(Board.safeParse(openBoardsBoard([openBoardsRow(), row()])).success).toBe(true);
  });

  it("takes an OpenBoards stop id but no free form one", () => {
    const joined =
      "20261117-0a1b2c3d-0000-4000-8000-00000000abcd-0a1b2c3d-0000-4000-8000-00000000abce/ABCDEFGHJK12";
    expect(Board.safeParse(openBoardsBoard([openBoardsRow({ stopId: joined })])).success).toBe(
      true,
    );
    for (const stopId of ["8000207_D_3", "ob:1", "20261117-xyz/8000207_D_3"]) {
      expect(Board.safeParse(openBoardsBoard([openBoardsRow({ stopId })])).success).toBe(false);
    }
  });

  it("keeps disruptions to a cause code, an effect and a priority", () => {
    const withText = openBoardsRow({
      disruptions: [{ cause: "Bauarbeiten zwischen A und B", effect: "impairment", priority: 20 }],
    });
    expect(Board.safeParse(openBoardsBoard([withText])).success).toBe(false);
  });

  it("marks OpenBoards, which publishes no licence", () => {
    expect(OPENBOARDS_BOARD_SOURCE.private).toBe(true);
    expect(OPENBOARDS_BOARD_SOURCE.licence).toEqual(NO_LICENCE);
    expect(NO_LICENCE).toEqual({ id: "NONE", url: null });
    expect(BOARD_SOURCE).not.toHaveProperty("private");
  });
});

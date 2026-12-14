import type { StationBoard, StationBoardRow } from "@gerlines/schema/station-board";

export const KOELN = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
export const BOARD_NOW = Date.parse("2026-11-13T15:00:00Z");

const at = (minutes: number) => new Date(BOARD_NOW + minutes * 60_000).toISOString();

type RowInput = Partial<Omit<StationBoardRow, "train">> & {
  readonly train?: Partial<StationBoardRow["train"]>;
  /** Planned minutes after `BOARD_NOW`. */
  readonly minute?: number;
  readonly delay?: number | null;
};

/** A made-up board row for tests; nothing of it is shown in the product. */
export function boardRow({
  minute = 5,
  delay = 0,
  train,
  ...rest
}: RowInput = {}): StationBoardRow {
  return {
    key: `00000000-0000-4000-8000-${String(minute + 1000).padStart(12, "0")}:3`,
    train: {
      tripInstanceId: "00000000-0000-4000-8000-000000000001",
      serviceDate: "2026-11-13",
      title: "RE1",
      productName: "RE",
      line: "RE1",
      lineId: null,
      trainNumber: "10123",
      category: "rfast",
      foreign: false,
      operator: null,
      ...train,
    },
    stopIndex: 3,
    stopPlaceId: KOELN,
    scheduledTime: at(minute),
    predictedTime: delay === null ? null : at(minute + delay),
    timeKind: delay === null ? "none" : "predicted",
    delaySeconds: delay === null ? null : delay * 60,
    platform: { scheduled: "9", actual: null, changed: null },
    state: "scheduled",
    cancelledScope: null,
    end: { stopPlaceId: "00000000-0000-4000-8000-0000000000aa", name: "Aachen Hbf" },
    plannedEnd: null,
    via: [
      { stopPlaceId: null, name: "Köln-Ehrenfeld", state: "scheduled" },
      {
        stopPlaceId: "00000000-0000-4000-8000-0000000000aa",
        name: "Aachen Hbf",
        state: "scheduled",
      },
    ],
    causes: [],
    sourceId: null,
    knownAt: null,
    ...rest,
  };
}

export function boardAnswer(
  rows: StationBoardRow[],
  more: Partial<StationBoard> = {},
): StationBoard {
  return {
    station: { id: KOELN, name: "Köln Hbf", eva: 8000207, stopPlaceIds: [KOELN] },
    provider: "timetable",
    direction: "departures",
    at: at(0),
    window: { from: at(0), to: at(60), minutes: 60 },
    total: rows.length,
    rows,
    nextCursor: null,
    realtime: { state: "current", knownAt: at(-1), ageSeconds: 60, rows: rows.length },
    notices: "included",
    timetableVersion: "2026-11-07T14:45:40",
    sources: [],
    ...more,
  };
}

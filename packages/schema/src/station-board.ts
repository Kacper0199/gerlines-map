import { z } from "zod";
import { AnswerSources } from "./sources.ts";
import { TrainCategory, TrainPlace } from "./train-detail.ts";

/**
 * `GET /api/v1/stations/{id}/board?at=&from=&direction=&minutes=&limit=&cursor=`: the departures or arrivals of a station as
 * known at `at`.
 *
 * The rows come from the timetable of the service day, the recorded realtime (`stop_event_forecast`, `stop_event` and
 * the platform changes), all as of `at`: nothing observed later is in the answer, so the board of a replayed evening
 * reads as it did then. A row is listed when its scheduled or its predicted time lies in `[from, to)` (`from` is `at` when left out); a cancelled row
 * has no predicted time, so its scheduled time decides. Rows are sorted by scheduled time, then by train.
 *
 * Every row opens a train: `train.tripInstanceId` is the id `/api/v1/trains/{id}` and the map take. A missing value is
 * `null`, never a guess: `predictedTime` null means no realtime value, not on time.
 */
export const STATION_BOARD_PATH = "/api/v1/stations/:id/board";

export const BOARD_DIRECTIONS = ["departures", "arrivals"] as const;
export const BOARD_MINUTES_DEFAULT = 60;
export const BOARD_MINUTES_MAX = 720;
/** How far `from`, the start of the window, may lie from `at`, on either side. */
export const BOARD_FROM_HOURS_MAX = 12;
export const BOARD_PAGE_DEFAULT = 60;
export const BOARD_PAGE_MAX = 200;
/** Minutes a train may be late and still be found when its scheduled time lies before the window. */
export const BOARD_LATE_MINUTES = 180;

/**
 * Where the rows come from. `timetable`: the database (timetable with the recorded realtime), which answers for any
 * instant. `openboards`: one live answer of DB OpenBoards, only for the present and only when the server has it on.
 */
export const BOARD_PROVIDERS = ["timetable", "openboards"] as const;

/** `changed`: runs with another platform, other calls or another last stop; `added`: a call the timetable lacks. */
export const STATION_BOARD_STATES = ["scheduled", "changed", "cancelled", "added"] as const;
export const STATION_BOARD_CALL_STATES = ["scheduled", "added", "cancelled"] as const;

/**
 * `happened`: the train is reported to have left (arrived) by `at`. `predicted`: the feed names this stop's time.
 * `propagated`: the delay of an earlier stop carried on. `none`: timetable only.
 */
export const BOARD_TIME_KINDS = ["happened", "predicted", "propagated", "none"] as const;

/** `current`: realtime of the last 10 minutes; `stale`: older; `none`: no realtime recorded by `at`. */
export const STATION_BOARD_REALTIME_STATES = ["current", "stale", "none"] as const;

/**
 * Whether the rows carry causes. `included`: read; `not_recorded`: no notices recorded at this station by `at` (DB
 * Timetables is recorded at about a hundred stations); `unavailable`: the read failed or took too long.
 */
export const BOARD_NOTICE_STATES = ["included", "not_recorded", "unavailable"] as const;

const instant = z.iso.datetime();
const label = z.string().trim().min(1);
const count = z.int().nonnegative();
const causeCode = z.string().regex(/^[a-z][a-z_]*(\.[a-z][a-z_]*)?$/);

export const BoardTrainRef = z.object({
  tripInstanceId: z.uuid().nullable(),
  serviceDate: z.iso.date(),
  /** What people call the train: `ICE 1103`, `RE1`, `S12`. */
  title: label,
  productName: label.nullable(),
  line: label.nullable(),
  /** The id of `/api/v1/lines/{id}`; null for a train without a line and while the line catalogue loads. */
  lineId: label.nullable(),
  trainNumber: label.nullable(),
  category: TrainCategory,
  foreign: z.boolean(),
  operator: z.object({ id: label, name: label }).nullable(),
});

export const StationBoardCall = z.object({
  stopPlaceId: z.uuid().nullable(),
  name: label,
  state: z.enum(STATION_BOARD_CALL_STATES),
});

export const StationBoardRow = z.object({
  /** Unique in the board and the same on the next poll: the trip instance and its stop index. */
  key: label,
  train: BoardTrainRef,
  stopIndex: count,
  /** The stop place of the station the train calls at (a hub has several, such as its S-Bahn level). */
  stopPlaceId: z.uuid().nullable(),
  scheduledTime: instant.nullable(),
  predictedTime: instant.nullable(),
  timeKind: z.enum(BOARD_TIME_KINDS),
  delaySeconds: z.int().nullable(),
  platform: z.object({
    scheduled: label.nullable(),
    actual: label.nullable(),
    /** Another track than scheduled; null when one of the two is not known. */
    changed: z.boolean().nullable(),
  }),
  state: z.enum(STATION_BOARD_STATES),
  /** For a cancelled row: the whole run or only this call. */
  cancelledScope: z.enum(["run", "stop"]).nullable(),
  /** Departures: the last stop the train still serves; arrivals: the first. */
  end: TrainPlace.nullable(),
  /** The end by name where the source names no stop place of ours (OpenBoards); absent on a timetable board. */
  endName: label.optional(),
  /** The scheduled end where it differs from `end` (the train ends early or starts later). */
  plannedEnd: TrainPlace.nullable(),
  /** Departures: the calls after this one; arrivals: the calls before it, in running order, the end included. */
  via: z.array(StationBoardCall),
  /**
   * Cause classes of the notices at this call (`docs/signals.md` section 4), no text and no message id. A cause that
   * involves persons is the one neutral class.
   */
  causes: z.array(causeCode).max(20),
  /** The realtime source the row follows; null without one. */
  sourceId: label.nullable(),
  /** When that source last changed this call, at or before `at`. */
  knownAt: instant.nullable(),
});

export const StationBoard = z.object({
  station: z.object({
    id: z.uuid(),
    name: label,
    eva: z.int().positive().nullable(),
    /** Every stop place whose calls are listed, the station's own first. */
    stopPlaceIds: z.array(z.uuid()).min(1),
  }),
  provider: z.enum(BOARD_PROVIDERS),
  direction: z.enum(BOARD_DIRECTIONS),
  at: instant,
  window: z.object({ from: instant, to: instant, minutes: z.int().positive() }),
  /** Rows of the whole window; `rows` is one page of them. */
  total: count,
  /**
   * Calls in the window of added trains the feed gives neither a number nor a line: they have nothing to be listed by,
   * so they are counted. Added trains with a number are rows with the state `added`.
   */
  unnamedAdded: count.optional(),
  rows: z.array(StationBoardRow).max(BOARD_PAGE_MAX),
  nextCursor: label.nullable(),
  realtime: z.object({
    state: z.enum(STATION_BOARD_REALTIME_STATES),
    /** The newest realtime change among the rows of the window. */
    knownAt: instant.nullable(),
    ageSeconds: count.nullable(),
    /** Rows of the window with any realtime value. */
    rows: count,
  }),
  notices: z.enum(BOARD_NOTICE_STATES),
  timetableVersion: label,
  sources: AnswerSources.optional(),
});

export type BoardDirection = (typeof BOARD_DIRECTIONS)[number];
export type BoardTimeKind = (typeof BOARD_TIME_KINDS)[number];
export type BoardNoticeState = (typeof BOARD_NOTICE_STATES)[number];
export type BoardTrainRef = z.infer<typeof BoardTrainRef>;
export type StationBoardCall = z.infer<typeof StationBoardCall>;
export type StationBoardRow = z.infer<typeof StationBoardRow>;
export type StationBoard = z.infer<typeof StationBoard>;

import { z } from "zod";
import { AttributionHolder, SourceLicence } from "./train-detail.ts";

/**
 * A station board as known at one instant: the arrivals and departures of one station in a time window, from
 * DB Timetables (IRIS) plan and change answers, or from one DB OpenBoards answer per list. The fields marked
 * OpenBoards only are absent on an IRIS board, so an IRIS board reads as it did before the second source.
 *
 * Conventions shared with the train card (`train-detail.ts`): instants are ISO 8601 in UTC with `Z`; the timetable
 * time is `scheduled`, the feed's time `predicted`, the platform `scheduled` and `actual`; a missing value is `null`,
 * never a guess, so a `null` predicted time reads as no realtime value, not as on time; the source names its licence
 * and the holders to attribute with the shared `SourceLicence` and `AttributionHolder`. A cause that involves persons
 * is the one neutral cause code and nothing else of its message (docs/signals.md rule 1).
 *
 * What a board adds, because one station's answers say it and a train card does not: whether a cancellation ends the
 * whole run or only the call; the calling points flagged added or cancelled; reasons and quality notes as cause
 * codes; whether a row had a recorded plan (`planMissing`); whether a scheduled time falls in the repeated autumn
 * hour; how old the change answer is and which plan hours were missing; the calls the feed hides or replaces.
 *
 * Window and order: a row is in the window when its scheduled or its predicted time lies in `[from, to)`, `from`
 * included and `to` left out; a cancelled row has no predicted time, so its scheduled time alone decides. A train
 * scheduled before the window and predicted inside it is listed. Each list is sorted by scheduled time, else by
 * predicted time for a row without one, then by stop id.
 *
 * A board from OpenBoards follows the same rules: its window, order, `null` for what is missing, neutral cause and
 * moved calls folded. There `scheduledTime` is the answer's `timeSchedule` and `predictedTime` its `time` unless that
 * is the timetable time (`timeType` SCHEDULE) or the call is cancelled; the IRIS-only fields are `null`, empty or
 * zero: no trip filter, no `cancelledAt`, no plan slots, `planMissing` only for an added call, `repeatedHour` false
 * (the answer gives each time with its offset); `calls` holds only the via stops whose running position the answer
 * shows (`callsComplete`); vehicles that are not trains (a rail replacement bus) are listed at the station's own
 * numbers and counted, not listed, at the other stop places of its transfer area.
 *
 * Not yet here: the id of the stop place and the id of the train (to open the train card) come with the board route
 * package, which links IRIS trips to trip instances (ADR-0015, ADR-0016); until then a row names its source's stop id
 * (an IRIS stop, or an OpenBoards journey and call) and its EVA. Coupled trains are separate rows: IRIS `wings` are
 * not linked, OpenBoards names them in `related`.
 */

export const BOARD_LISTS = ["departures", "arrivals"] as const;

/**
 * `scheduled`: the call runs as scheduled, perhaps late. `changed`: it runs, with another track or other calling
 * points. `cancelled`: the call is cancelled (`cancelledScope` says whether the whole run is). `added`: the feed
 * marks the call as added. Limit: the added calls in the recordings carry an IRIS stop index of 100 or more, which
 * IRIS gives to stops it adds to a trip (ICE 620 at Köln Hbf, an extra stop of a diverted train), but one station's
 * answers cannot show that a whole train is extra, so `added` does not say which of the two it is.
 */
export const BOARD_ROW_STATES = ["scheduled", "changed", "cancelled", "added"] as const;

/**
 * `run`: the answers hold no remaining stop of the run (every call here cancelled, every current path empty).
 * `stop`: only this call is cancelled and the run keeps stations: another call here, or a station on a current
 * path. A cancelled departure beside a running arrival means the train ends here (DB's description: removing the
 * last stops cancels the departure of the stop before them); a call cancelled with stations kept on both sides means
 * the train passes the station without stopping.
 */
export const BOARD_CANCELLED_SCOPES = ["stop", "run"] as const;

/** A calling point as scheduled and still served, added by the changes, or cancelled by them. */
export const BOARD_CALL_STATES = ["scheduled", "added", "cancelled"] as const;

/**
 * `current`: the newest change answer is at most `freshSeconds` old. `stale`: older, but within `maxAgeSeconds`,
 * and still applied. `none`: no change answer within `maxAgeSeconds`; the board shows the plan only.
 */
export const BOARD_REALTIME_STATES = ["current", "stale", "none"] as const;

const Instant = z.iso.datetime();
const Name = z.string().trim().min(1).max(200);
const Eva = z.int().min(1_000_000).max(9_999_999);
const CauseCode = z.string().regex(/^[a-z_]+(\.[a-z_]+)?$/);

export const BoardTrain = z.object({
  /** The category the feed names (`ICE`, `RE`, `S`, `NX`). */
  category: Name.nullable(),
  number: Name.nullable(),
  /** The line the feed names (`S19`, `RE8`, `RB24`); long-distance trains usually have none. */
  line: Name.nullable(),
  /** IRIS trip filter: F long distance, N regional of DB, S S-Bahn, D other operators. */
  filter: z
    .string()
    .regex(/^[A-Z]$/)
    .nullable(),
});

export const BoardCall = z.object({
  name: Name,
  /**
   * `null` when the plan of this call is not held, so added and scheduled stations cannot be told apart. OpenBoards
   * marks an added stop taken back as both added and cancelled; the board calls it `cancelled`.
   */
  state: z.enum(BOARD_CALL_STATES).nullable(),
});

/** How the source got the predicted time: OpenBoards `timeType` PREVIEW (a forecast) or REAL (it happened). */
export const BOARD_TIME_SOURCES = ["preview", "real"] as const;

/** OpenBoards `journeyInfo.type`: a regular run, one that replaces or relieves another, or an extra run. */
export const BOARD_JOURNEY_TYPES = ["regular", "replacement", "relief", "extra"] as const;

/**
 * How another train is linked to this call, as OpenBoards names it: `replaced_by` and `replacement_for` (Ersatzzug),
 * `relief_by` and `relief_for` (Entlastungszug), `travels_with` (coupled, Vereinigung), `continues_from` (the train
 * this one continues at its start) and `continues_as` (the train it continues as).
 */
export const BOARD_RELATIONS = [
  "replaced_by",
  "replacement_for",
  "relief_by",
  "relief_for",
  "travels_with",
  "continues_from",
  "continues_as",
] as const;

/** The effect of a disruption as OpenBoards classes it (`effect`, lower case). */
export const BOARD_DISRUPTION_EFFECTS = [
  "no_service",
  "massive_impairment",
  "impairment",
  "reduced_service",
  "modified_service",
  "detour",
  "stop_moved",
  "significant_delays",
  "additional_service",
  "other_effect",
  "unknown_effect",
] as const;

export const BoardRelatedTrain = z.object({
  relation: z.enum(BOARD_RELATIONS),
  category: Name.nullable(),
  number: Name.nullable(),
  line: Name.nullable(),
});

/**
 * A disruption of a row with a known cause that involves no person: its cause code, effect and the source's display
 * priority (ascending). A disruption whose cause is neutral or unknown gives the neutral reason and nothing here.
 */
export const BoardDisruption = z.object({
  cause: CauseCode,
  effect: z.enum(BOARD_DISRUPTION_EFFECTS),
  priority: z.int().nonnegative().nullable(),
});

export const BoardPlatform = z.object({
  scheduled: Name.nullable(),
  actual: Name.nullable(),
  /**
   * True when the actual track differs from the scheduled one (another sector of the same track, `5 A-C` for
   * `5 D-G`, is no change); `null` when the feed names a changed platform but the scheduled one is not held.
   */
  changed: z.boolean().nullable(),
});

const IrisStopId = z.string().regex(/^-?\d{1,20}-\d{10}-\d{1,4}$/);
const OpenBoardsStopId = z.string().regex(/^\d{8}-[0-9a-f-]{8,91}\/[0-9A-Za-z_]{1,12}$/);

export const BoardRow = z.object({
  /**
   * One row per stop and list. IRIS: the stop id (daily trip id, start of the trip and stop index). OpenBoards: the
   * journey id (its date and one or two UUIDs) and the departure or arrival id (`8000207_D_3`, or a twelve-character
   * code), joined by `/`.
   */
  stopId: z.union([IrisStopId, OpenBoardsStopId]),
  /** The EVA of the stop: the station's own or one of its platform areas (meta EVAs). */
  eva: Eva,
  train: BoardTrain,
  scheduledTime: Instant.nullable(),
  /** The feed's changed time; `null` without one and for a cancelled call. */
  predictedTime: Instant.nullable(),
  /** Predicted minus scheduled, only where both are known. */
  delaySeconds: z.int().nullable(),
  platform: BoardPlatform,
  state: z.enum(BOARD_ROW_STATES),
  /** For a cancelled call; `null` otherwise and when the answers do not show whether the run goes on. */
  cancelledScope: z.enum(BOARD_CANCELLED_SCOPES).nullable(),
  /** When the feed says the cancellation was made. */
  cancelledAt: Instant.nullable(),
  /** Departures: the last station the train still serves; arrivals: the first. */
  destinationOrOrigin: Name.nullable(),
  /** Departures: the stations after this one; arrivals: the stations before it, in running order. */
  calls: z.array(BoardCall).max(200),
  /** Cause codes of the delay and disruption messages (the neutral class applied), in taxonomy order. */
  reasons: z.array(CauseCode).max(20),
  /** Cause codes of quality notes (coach order, Wi-Fi, catering and the like). */
  notes: z.array(CauseCode).max(20),
  /**
   * True when no recorded plan answer holds this stop among the hours read: the window's, the two before it, and for
   * a stop the changes alone name in the window every hour back to its trip's start, at most 24 hours before the
   * window. Scheduled fields then come only from what the changes repeat. An added stop has no plan.
   */
  planMissing: z.boolean(),
  /**
   * True when the scheduled or predicted German time falls in the hour that repeats when clocks go back: the
   * feed's local time names two instants and the board took the one its rule gives (see the assembly's rules).
   */
  repeatedHour: z.boolean(),
  /** The newest answer that held this stop. */
  knownAt: Instant,
  /** OpenBoards only: how the predicted time was got; `null` when the row has none (timetable time only). */
  timeSource: z.enum(BOARD_TIME_SOURCES).nullable().optional(),
  /**
   * OpenBoards only, always false there: the source lists only some calls, the `maxViaStops` first by its display
   * priority and every added or cancelled one, so `calls` is not the whole path and its last call need not be the end.
   */
  callsComplete: z.boolean().optional(),
  /** OpenBoards only: the kind of run; `null` for a kind the board does not know. */
  journeyType: z.enum(BOARD_JOURNEY_TYPES).nullable().optional(),
  /** OpenBoards only: other trains the source links to this call. */
  related: z.array(BoardRelatedTrain).max(20).optional(),
  /** OpenBoards only: the vehicle that actually runs a replacement (`BUS` for a rail replacement bus). */
  replacementVehicle: z
    .string()
    .regex(/^[A-Z_]{1,40}$/)
    .nullable()
    .optional(),
  /** OpenBoards only: disruptions with a known cause that involves no person. */
  disruptions: z.array(BoardDisruption).max(20).optional(),
  /** OpenBoards only: free texts of the row (disruption texts and notes) left out of the board. */
  withheldTexts: z.int().nonnegative().optional(),
});

/**
 * What a recorded answer held: `not_recorded` (no answer fetched by the board's instant), `empty` (the source answered
 * with a timetable without stops), `stops` (it held `stops` stops). An empty answer is not a quiet station: the
 * source may answer empty for a station number it does not serve.
 */
export const BOARD_HELD = ["not_recorded", "empty", "stops"] as const;

export const BoardPlanSlot = z.object({
  /** German local date and hour of the plan answer (`/plan/<eva>/<YYMMDD>/<HH>`). */
  date: z.iso.date(),
  hour: z.int().min(0).max(23),
  eva: Eva,
  /** True for an hour of the window, false for an hour read before it (trains planned earlier, still to come). */
  inWindow: z.boolean(),
  /** When the plan answer used was fetched; `null` when none was recorded by the board's instant. */
  knownAt: Instant.nullable(),
  held: z.enum(BOARD_HELD),
  /** Stops of the answer; `null` when not recorded. */
  stops: z.int().nonnegative().nullable(),
});

export const BoardChangeAnswer = z.object({
  eva: Eva,
  /** The fetch of the change answer used (an unchanged answer counts: it confirms the stored one). */
  knownAt: Instant.nullable(),
  held: z.enum(BOARD_HELD),
  stops: z.int().nonnegative().nullable(),
});

export const BoardRealtime = z.object({
  state: z.enum(BOARD_REALTIME_STATES),
  /** The oldest of the change answers used; the board is only as fresh as it. */
  knownAt: Instant.nullable(),
  ageSeconds: z.int().nonnegative().nullable(),
  freshSeconds: z.int().positive(),
  maxAgeSeconds: z.int().positive(),
  /** Per EVA read, the change answer used or `not_recorded` when none within `maxAgeSeconds`. */
  answers: z.array(BoardChangeAnswer),
});

/**
 * `complete`: every EVA has its plan hours of the window and a current change answer. `partial`: something is
 * missing or old, or one EVA's source answered empty while another's did not. `none`: nothing the board can show
 * from any EVA.
 */
export const BOARD_COVERAGE_STATES = ["complete", "partial", "none"] as const;

/**
 * `before_recording`: the instant is before the first recorded answer of the EVA. `source_empty`: every answer read
 * for the EVA was the empty timetable. `plan_not_recorded`: a plan hour of the window was not recorded.
 * `changes_not_recorded`: no change answer within `maxAgeSeconds`. `changes_stale`: the change answer is older than
 * `freshSeconds`. OpenBoards: `source_empty` when both answers held no row; `list_truncated` when a list stopped at
 * the source's limit of entries per transport type, so more trains of that type exist in the window;
 * `answer_missing` when a list's answer could not be fetched and the list is empty for that reason.
 */
export const BOARD_COVERAGE_REASONS = [
  "before_recording",
  "source_empty",
  "plan_not_recorded",
  "changes_not_recorded",
  "changes_stale",
  "list_truncated",
  "answer_missing",
] as const;

export const BoardEvaCoverage = z.object({
  eva: Eva,
  state: z.enum(BOARD_COVERAGE_STATES),
  reasons: z.array(z.enum(BOARD_COVERAGE_REASONS)),
});

export const BoardCoverage = z.object({
  state: z.enum(BOARD_COVERAGE_STATES),
  /** Every reason of any EVA, in the order of `BOARD_COVERAGE_REASONS`; empty when complete. */
  reasons: z.array(z.enum(BOARD_COVERAGE_REASONS)),
  evas: z.array(BoardEvaCoverage).min(1),
});

/** The source of a board with its licence and the holders its licence asks to name, as the train card states them. */
export const BoardSource = z.object({
  id: Name,
  name: Name,
  attribution: Name,
  holders: z.array(AttributionHolder).min(1),
  /** The SPDX id `NONE` with no link says the source names no licence. */
  licence: SourceLicence,
  /**
   * True for a source that publishes no licence. Absent for a source with a licence.
   */
  private: z.boolean().optional(),
});

/** A transport type OpenBoards names (`HIGH_SPEED_TRAIN`, `REGIONAL_TRAIN`, `BUS`). */
const TransportType = z.string().regex(/^[A-Z_]{1,40}$/);
/** A stop place id as OpenBoards gives it: an EVA number, or a shorter id for a stop place of the transfer area. */
const StopPlaceId = z.string().regex(/^\d{1,9}$/);

/** OpenBoards only: one answer the board read, per list. */
export const BoardSourceAnswer = z.object({
  list: z.enum(BOARD_LISTS),
  /** When the answer arrived; `null` when none did. */
  fetchedAt: Instant.nullable(),
  /** The HTTP status of the last attempt; `null` when no response came. */
  status: z.int().min(100).max(599).nullable(),
  held: z.enum(BOARD_HELD),
  /** Entries of the answer, before the window and the board's rules; `null` without an answer. */
  entries: z.int().nonnegative().nullable(),
  /** The stop places the source built the answer for (it widens a station to its whole transfer area). */
  consideredStopPlaces: z.array(StopPlaceId).max(100),
  /** Transport types whose entries stopped at the requested limit; more of them exist. Empty when none did. */
  truncatedTransportTypes: z.array(TransportType).max(20),
  /** The requested limit of entries per transport type. */
  maxEntriesPerTransportType: z.int().positive(),
  /**
   * Entries run by a vehicle that is not a train (`type` or the replacement's real type BUS, SHUTTLE, TRAM, SUBWAY,
   * FERRY or FLIGHT; a rail replacement bus among them) at a stop place that is not one of the station's own numbers,
   * left out of the list. At the station's own numbers they are listed, as IRIS lists replacement buses.
   */
  nonRailEntries: z.int().nonnegative(),
  /** Entries of trains at a stop place without a seven-digit EVA number, left out of the list. */
  nonEvaEntries: z.int().nonnegative(),
  /** Entries whose row would break this contract (an id or name of an unknown form), left out of the list. */
  invalidEntries: z.int().nonnegative(),
});

export const Board = z.object({
  station: z.object({
    eva: Eva,
    /** The name the answers give, `null` when none was read. */
    name: Name.nullable(),
    /** The EVAs whose answers were read: the station's own and its platform areas. */
    evas: z.array(Eva).min(1).max(10),
  }),
  /** The instant the board is as known at: nothing fetched later is in it. */
  at: Instant,
  window: z.object({ from: Instant, to: Instant, minutes: z.int().positive().max(1440) }),
  departures: z.array(BoardRow),
  arrivals: z.array(BoardRow),
  realtime: BoardRealtime,
  /** The plan answers read, each with the time it was fetched and what it held. */
  planSlots: z.array(BoardPlanSlot),
  /** Whether the answers read can stand for the station, and why not. */
  coverage: BoardCoverage,
  /** The newest answer of any kind the board read. */
  knownAt: Instant.nullable(),
  /** Calls in the window the feed marks hidden (no boarding or alighting), left out of both lists. */
  hiddenCalls: z.int().nonnegative(),
  /**
   * Calls left out because the feed cancelled a whole trip version of a train that runs under another IRIS trip at
   * the same scheduled time (the train is listed once, by its running version).
   */
  replacedCalls: z.int().nonnegative(),
  /**
   * Calls the feed moved between two station numbers of the station: a cancelled stop and an added stop (index 100
   * or more) of the same IRIS trip, side and scheduled time are one row, on the added stop, with the scheduled
   * platform of the cancelled one (RE 4267 at Frankfurt Flughafen, Regio 1 to 5). Counted per row folded.
   */
  movedCalls: z.int().nonnegative(),
  source: BoardSource,
  /** OpenBoards only: the answers read, departures and arrivals. */
  sourceAnswers: z.array(BoardSourceAnswer).max(2).optional(),
});

export type BoardList = (typeof BOARD_LISTS)[number];
export type BoardTrain = z.infer<typeof BoardTrain>;
export type BoardCall = z.infer<typeof BoardCall>;
export type BoardPlatform = z.infer<typeof BoardPlatform>;
export type BoardRow = z.infer<typeof BoardRow>;
export type BoardPlanSlot = z.infer<typeof BoardPlanSlot>;
export type BoardChangeAnswer = z.infer<typeof BoardChangeAnswer>;
export type BoardRealtime = z.infer<typeof BoardRealtime>;
export type BoardCoverage = z.infer<typeof BoardCoverage>;
export type BoardEvaCoverage = z.infer<typeof BoardEvaCoverage>;
export type BoardCoverageReason = (typeof BOARD_COVERAGE_REASONS)[number];
export type BoardSource = z.infer<typeof BoardSource>;
export type BoardSourceAnswer = z.infer<typeof BoardSourceAnswer>;
export type BoardRelatedTrain = z.infer<typeof BoardRelatedTrain>;
export type BoardDisruption = z.infer<typeof BoardDisruption>;
export type Board = z.infer<typeof Board>;

export const BOARD_SOURCE: BoardSource = {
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
};

/** SPDX `NONE`: the source names no licence. */
export const NO_LICENCE = { id: "NONE", url: null } as const satisfies z.infer<
  typeof SourceLicence
>;

/**
 * DB OpenBoards, published by DB InfraGO AG on the DB API Marketplace. No licence is
 * published; the product page refers to the terms of DB's web station board, which name only viewing and checking. So
 * the boards are marked `private`, and the source is off by default.
 */
export const OPENBOARDS_BOARD_SOURCE: BoardSource = {
  id: "db-openboards",
  name: "DB OpenBoards",
  attribution: "DB InfraGO AG",
  holders: [
    {
      name: "DB InfraGO AG",
      role: "publisher",
      url: "https://developers.deutschebahn.com/db-api-marketplace/apis/",
    },
  ],
  licence: NO_LICENCE,
  private: true,
};

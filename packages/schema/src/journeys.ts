import { z } from "zod";
import {
  JOURNEY_OPERATOR_TERM_MAX,
  JOURNEY_OPERATOR_TERM_MIN,
  JOURNEY_OPERATOR_TERMS_MAX,
  JOURNEY_RELIABILITY_PATH,
  JOURNEY_RELIABILITY_TRAINS_MAX,
  JOURNEYS_PATH,
} from "./constants.ts";
import { AnswerSources } from "./sources.ts";
import { TRAIN_CATEGORIES, TrainCategory } from "./train-detail.ts";

export {
  JOURNEY_OPERATOR_TERM_MAX,
  JOURNEY_OPERATOR_TERM_MIN,
  JOURNEY_OPERATOR_TERMS_MAX,
  JOURNEY_RELIABILITY_PATH,
  JOURNEY_RELIABILITY_TRAINS_MAX,
  JOURNEYS_PATH,
};

export const ROUTER_HEALTH_PATH = "/api/v1/router/health";

export const JOURNEY_CATEGORIES = TRAIN_CATEGORIES;
/** The kinds of train a journey search of the site allows when the visitor names none: no bus, coach or tram. */
export const JOURNEY_TRAIN_CATEGORIES = [
  "hsr",
  "ld",
  "night",
  "rfast",
  "reg",
  "sbahn",
] as const satisfies readonly (typeof JOURNEY_CATEGORIES)[number][];
export const JOURNEY_SORTS = [
  "fastest",
  "fewestChanges",
  "earliestArrival",
  "latestDeparture",
] as const;
/** The orders a query may ask for; `mostReliable` ranks but tags no journey. */
export const JOURNEY_SORT_OPTIONS = [...JOURNEY_SORTS, "mostReliable"] as const;
export const LONG_DISTANCE_PRODUCTS = ["ic", "flx"] as const;
export const JOURNEY_REMOVAL_REASONS = ["category", "product", "operator"] as const;
/**
 * `all` changes nothing; `regional` leaves out high-speed, long-distance and night trains and coach
 * lines; `fast` keeps the journeys that ride a high-speed or long-distance train when the answer has
 * any. Rules over train categories, not fare rules.
 */
export const JOURNEY_PRESETS = ["all", "regional", "fast"] as const;
/** Minutes added to every change (MOTIS `additionalTransferTime`). */
export const JOURNEY_TRANSFER_BUFFERS = [0, 5, 10] as const;

export const JOURNEY_RESULTS_DEFAULT = 5;
export const JOURNEY_RESULTS_MAX = 10;
export const JOURNEY_MAX_CHANGES_MAX = 8;
export const JOURNEY_VIA_MAX = 2;
/** The longest stay at a via stop, and at all via stops together: one travel day of the router. */
export const JOURNEY_VIA_STAY_MAX_MINUTES = 720;
/** A train with fewer recorded runs gets no share: one good or bad day must not read as a record. */
export const JOURNEY_RELIABILITY_MIN_RUNS = 5;

const instant = z.iso.datetime();
const label = z.string().trim().min(1);

export const JourneySort = z.enum(JOURNEY_SORTS);
export const JourneySortOption = z.enum(JOURNEY_SORT_OPTIONS);
export const JourneyPreset = z.enum(JOURNEY_PRESETS);
export const LongDistanceProduct = z.enum(LONG_DISTANCE_PRODUCTS);

/** A leg's route line on the track, Google polyline encoded ([lat, lon] pairs). */
export const LegGeometry = z.object({
  polyline: z.string().min(1),
  precision: z.int().min(1).max(7),
  points: z.int().min(2),
});

export const JourneyStop = z.object({
  stopId: label.nullable(),
  name: z.string(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  time: instant.nullable(),
  scheduledTime: instant.nullable(),
  track: z.string().nullable(),
  scheduledTrack: z.string().nullable(),
  cancelled: z.boolean(),
});

export const WalkLeg = z.object({
  kind: z.literal("walk"),
  from: JourneyStop,
  to: JourneyStop,
  departure: instant,
  arrival: instant,
  durationS: z.number().nonnegative(),
});

/**
 * The timetable run of the train a leg rides: its trip instance, which opens the live train
 * card, and its first departure and last arrival as planned, to tell whether it runs now.
 */
export const LegRun = z.object({
  tripInstanceId: z.uuid(),
  departure: instant,
  arrival: instant,
});

/**
 * The recorded realtime of a leg's train as known at the instant the query names (`at`): the trip instance it was
 * joined to, the source and when that source last said so. A delay is null where the source names no time for that
 * end; the leg's own times then stay the timetable's.
 */
export const LegRealtime = z.object({
  tripInstanceId: z.uuid(),
  serviceDate: z.iso.date(),
  sourceId: label,
  knownAt: instant,
  ageSeconds: z.int().nonnegative(),
  departureDelayS: z.int().nullable(),
  arrivalDelayS: z.int().nullable(),
});

export const TransitLeg = z.object({
  kind: z.literal("transit"),
  category: TrainCategory,
  motisMode: label,
  /** True for a bus that runs in place of trains of its rail line; absent for every other leg. */
  replacementBus: z.literal(true).optional(),
  line: label.nullable(),
  tripNumber: label.nullable(),
  product: label
    .nullable()
    .optional()
    .describe(
      "The product the train runs as (ICE, IC, RE), as the train detail names it: the product of its timetable trip, which for a long-distance line filed by number (29) comes from DELFI or gtfs.de, else the product its line's name starts with (FEX, RE of RE3); null when neither names one, never taken from the category. Additive to v1: absent from older answers",
    ),
  headsign: z.string().nullable(),
  operator: label.nullable(),
  tripId: label.nullable(),
  /** Null when the search index does not hold the trip's service day; absent from older answers. */
  run: LegRun.nullable().optional(),
  realtime: z.boolean(),
  /** Null when no recorded realtime of the train is known: the leg is the timetable's. Absent from older answers. */
  live: LegRealtime.nullable().optional(),
  cancelled: z.boolean(),
  staySeated: z.boolean(),
  from: JourneyStop,
  to: JourneyStop,
  departure: instant,
  arrival: instant,
  scheduledDeparture: instant,
  scheduledArrival: instant,
  durationS: z.number().nonnegative(),
  /** Present when the query asked for `geometry=true`; null when the router had no line. */
  geometry: LegGeometry.nullable().optional(),
});

export const JourneyLeg = z.discriminatedUnion("kind", [WalkLeg, TransitLeg]);

/**
 * Where a journey visits a via stop the query named: the stop as asked, the stay it asked for, and
 * the arrival there and the departure of the next train, or the train's own stop there when the
 * journey stays in it (`inTrain`, allowed with a stay of 0). `found` is false, and the rest null,
 * when no stop of the journey could be matched to the via stop.
 */
export const JourneyVia = z.object({
  stopId: label,
  minimumStayS: z.int().nonnegative(),
  found: z.boolean(),
  /**
   * How the visited stop was matched to the via stop: `stop` by its id, its parent's or the DHID
   * tree, `station` by the station the search gives both, `name` by the display name alone, a last
   * resort a client should show as such.
   */
  matchedBy: z.enum(["stop", "station", "name"]).nullable(),
  /** The id of the journey's stop matched to the via stop, such as the platform of a change. */
  visitedStopId: label.nullable(),
  name: z.string().nullable(),
  arrival: instant.nullable(),
  departure: instant.nullable(),
  stayS: z.int().nullable(),
  inTrain: z.boolean().nullable(),
});

/**
 * Why a leg has no reliability: it has no train number, the rollups hold no observed arrival of it
 * in the period, several operators run that number in that category and the leg's operator names
 * none of them, or the statistics cannot be read.
 */
export const RELIABILITY_MISSING_REASONS = [
  "no_number",
  "no_observations",
  "ambiguous",
  "unavailable",
] as const;

export const ReliabilityMissingReason = z.enum(RELIABILITY_MISSING_REASONS);

/**
 * Why a journey has no reliability: the first train's reason, `few_runs` when no train has enough
 * runs, or `not_read` when this answer did not read that train (past the 30-train cap or the read
 * deadline) although the statistics could be read; `unavailable` means they could not.
 */
export const JOURNEY_RELIABILITY_MISSING_REASONS = [
  ...RELIABILITY_MISSING_REASONS,
  "few_runs",
  "not_read",
] as const;

/**
 * A journey is as reliable as its least punctual train with at least
 * JOURNEY_RELIABILITY_MIN_RUNS recorded runs (`legIndex` names its leg); `unrated` counts the trains
 * without such a record. Present on every journey of a `sort=mostReliable` answer only.
 */
export const JourneyReliability = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("known"),
    punctual6: z.number().min(0).max(1),
    runs: z.int().min(JOURNEY_RELIABILITY_MIN_RUNS),
    legIndex: z.int().nonnegative(),
    unrated: z.int().nonnegative(),
  }),
  z.object({ status: z.literal("missing"), reason: z.enum(JOURNEY_RELIABILITY_MISSING_REASONS) }),
]);

/** One connection. `tags` names the criteria on which it is the best journey of the answer. */
export const Journey = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  departure: instant,
  arrival: instant,
  durationS: z.number().nonnegative(),
  transfers: z.int().nonnegative(),
  categories: z.array(TrainCategory),
  operators: z.array(label),
  tags: z.array(JourneySort),
  legs: z.array(JourneyLeg).min(1),
  /** One entry per via stop of the query, in its order; absent without via stops. */
  via: z.array(JourneyVia).min(1).max(JOURNEY_VIA_MAX).optional(),
  reliability: JourneyReliability.optional(),
});

/**
 * What the timetable lacks for an option (`bike_flags_sparse`: bicycle carriage marked on too few
 * trips for a filter; `no_step_free_data`: no trip or station marked step-free), as the reason of a
 * refused option or the notice on an answer that used it.
 */
export const JOURNEY_OPTION_UNAVAILABLE_REASONS = [
  "bike_flags_sparse",
  "no_step_free_data",
] as const;

export const JourneyOptionNote = z.object({
  option: z.enum(["bikes", "stepFree"]),
  reason: z.enum(JOURNEY_OPTION_UNAVAILABLE_REASONS),
  message: z.string().min(1),
});

/**
 * What `GET /api/v1/journeys` answers: journeys over the DELFI timetable, routed by MOTIS. The
 * journeys v2 fields of `query`, `removedBy.preset` and `notices` are present only when the query
 * used them, so a query without them answers as before.
 */
export const JourneysResponse = z.object({
  query: z.object({
    from: label,
    to: label,
    time: instant.nullable(),
    arriveBy: z.boolean(),
    categories: z.array(TrainCategory).min(1).max(JOURNEY_CATEGORIES.length),
    exclude: z.array(LongDistanceProduct),
    operators: z.array(label),
    avoidOperators: z.array(label),
    maxChanges: z.int().min(0).max(JOURNEY_MAX_CHANGES_MAX).nullable(),
    sort: JourneySortOption,
    results: z.int().min(1).max(JOURNEY_RESULTS_MAX),
    geometry: z.boolean().optional(),
    via: z.array(label).min(1).max(JOURNEY_VIA_MAX).optional(),
    viaStay: z
      .array(z.int().min(0).max(JOURNEY_VIA_STAY_MAX_MINUTES))
      .min(1)
      .max(JOURNEY_VIA_MAX)
      .optional(),
    preset: JourneyPreset.optional(),
    transferBuffer: z.literal(JOURNEY_TRANSFER_BUFFERS).optional(),
    replacementBuses: z.boolean().optional(),
    stepFree: z.boolean().optional(),
    bikes: z.boolean().optional(),
  }),
  journeys: z.array(Journey),
  removedByFilter: z.int().nonnegative(),
  removedBy: z.object({
    category: z.int().nonnegative(),
    product: z.int().nonnegative(),
    operator: z.int().nonnegative(),
    /** Journeys the `fast` preset left out because others ride a high-speed or long-distance train. */
    preset: z.int().nonnegative().optional(),
  }),
  routerCalls: z.int().positive(),
  partial: z.boolean(),
  /**
   * The instant the trains' realtime is known at, with the newest word of any source; `unavailable` when it could not
   * be read in time. Absent on a server without recorded realtime.
   */
  realtime: z
    .object({
      state: z.enum(["included", "unavailable"]),
      at: instant,
      knownAt: instant.nullable(),
      legs: z.int().nonnegative(),
      legsWithRealtime: z.int().nonnegative(),
    })
    .optional(),
  earlierCursor: z.string().nullable(),
  laterCursor: z.string().nullable(),
  /**
   * Present only when the query used an option the timetable carries too little data for and the
   * server allows it: what the data lacks, so the journeys read neither as a negative nor a promise.
   */
  notices: z.array(JourneyOptionNote).min(1).optional(),
  /**
   * The router's dataset and the timetable the stops and trains were named from, and the display name sources of the
   * stations named from it; absent in older answers and when a source cannot be named with its licence.
   */
  sources: AnswerSources.optional(),
});

/** The 400 answer to `bikes=true` or `stepFree=true` while the server keeps that option off. */
export const JourneyOptionUnavailable = z.object({
  error: z.literal("option_unavailable"),
  options: z.array(JourneyOptionNote).min(1),
});

export const JOURNEY_RELIABILITY_DAYS = 30;
export const JOURNEY_RELIABILITY_OPERATOR_MAX = 80;

const reliabilityKey = {
  category: TrainCategory,
  number: z.string().regex(/^[0-9A-Za-z]{1,12}$/),
  operator: label.nullable(),
};

/**
 * Punctuality of one train number over the period, from the WP-7.2 rollups: `punctual6` is the
 * share of observed arrivals less than 6 minutes late (DB's rule), over `observedArrivals` arrivals
 * on `runs` runs since `firstDay`, the first service day with an observed arrival (null when the
 * rollups list no days).
 */
export const TrainReliability = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("known"),
    ...reliabilityKey,
    punctual6: z.number().min(0).max(1),
    observedArrivals: z.int().positive(),
    runs: z.int().nonnegative(),
    firstDay: z.iso.date().nullable(),
  }),
  z.object({ status: z.literal("missing"), ...reliabilityKey, reason: ReliabilityMissingReason }),
]);

/** What `GET /api/v1/journeys/reliability` answers, one entry per asked train in the asked order. */
export const JourneyReliabilityResponse = z.object({
  period: z.object({ from: z.iso.date(), to: z.iso.date(), days: z.int().positive() }),
  refreshedAt: instant.nullable(),
  trains: z.array(TrainReliability).max(JOURNEY_RELIABILITY_TRAINS_MAX),
  /**
   * The sources of the stop observations behind the figures. Absent in older answers, and when the block was not read
   * in time: such an answer is kept 15 s only, and the assistant's client is refused one (503).
   */
  sources: AnswerSources.optional(),
});

export type LegGeometry = z.infer<typeof LegGeometry>;
export type ReliabilityMissingReason = z.infer<typeof ReliabilityMissingReason>;
export type TrainReliability = z.infer<typeof TrainReliability>;
export type JourneyReliabilityResponse = z.infer<typeof JourneyReliabilityResponse>;
export type JourneySort = z.infer<typeof JourneySort>;
export type JourneySortOption = z.infer<typeof JourneySortOption>;
export type JourneyPreset = z.infer<typeof JourneyPreset>;
export type JourneyVia = z.infer<typeof JourneyVia>;
export type JourneyReliability = z.infer<typeof JourneyReliability>;
export type JourneyOptionUnavailable = z.infer<typeof JourneyOptionUnavailable>;
export type JourneyOptionNote = z.infer<typeof JourneyOptionNote>;
export type LongDistanceProduct = z.infer<typeof LongDistanceProduct>;
export type JourneyStop = z.infer<typeof JourneyStop>;
export type WalkLeg = z.infer<typeof WalkLeg>;
export type LegRun = z.infer<typeof LegRun>;
export type LegRealtime = z.infer<typeof LegRealtime>;
export type TransitLeg = z.infer<typeof TransitLeg>;
export type JourneyLeg = z.infer<typeof JourneyLeg>;
export type Journey = z.infer<typeof Journey>;
export type JourneysResponse = z.infer<typeof JourneysResponse>;
export type JourneyRemovalReason = (typeof JOURNEY_REMOVAL_REASONS)[number];

/** A journey of an answer to a query with via stops: `via` holds one entry per via stop. */
export type JourneyWithVia = Journey & { readonly via: JourneyVia[] };
/** A journey of a `sort=mostReliable` answer: it always carries its reliability. */
export type JourneyWithReliability = Journey & { readonly reliability: JourneyReliability };

export type JourneysWithVia = Omit<JourneysResponse, "journeys"> & { journeys: JourneyWithVia[] };
export type JourneysWithReliability = Omit<JourneysResponse, "journeys"> & {
  journeys: JourneyWithReliability[];
};

/** Whether an answer's query named via stops, so that every journey carries `via`. */
export function answersVia(response: JourneysResponse): response is JourneysWithVia {
  return (
    response.query.via !== undefined &&
    response.journeys.every((journey) => journey.via !== undefined)
  );
}

/** Whether an answer was ordered by `mostReliable`, so that every journey carries its reliability. */
export function answersReliability(
  response: JourneysResponse,
): response is JourneysWithReliability {
  return (
    response.query.sort === "mostReliable" &&
    response.journeys.every((journey) => journey.reliability !== undefined)
  );
}

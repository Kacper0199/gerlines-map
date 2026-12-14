import {
  JOURNEY_CATEGORIES,
  JOURNEY_MAX_CHANGES_MAX,
  JOURNEY_OPERATOR_TERM_MAX,
  JOURNEY_OPERATOR_TERM_MIN,
  JOURNEY_OPERATOR_TERMS_MAX,
  JOURNEY_OPTION_UNAVAILABLE_REASONS,
  JOURNEY_PRESETS,
  JOURNEY_RELIABILITY_MISSING_REASONS,
  JOURNEY_SORT_OPTIONS,
  JOURNEY_SORTS,
  JOURNEY_TRAIN_CATEGORIES,
  JOURNEY_TRANSFER_BUFFERS,
  JOURNEY_VIA_MAX,
  JOURNEY_VIA_STAY_MAX_MINUTES,
  JOURNEYS_PATH,
  type Journey,
  type JourneyLeg,
  type JourneyStop,
  JourneysResponse,
  type JourneyVia,
  LONG_DISTANCE_PRODUCTS,
} from "@gerlines/schema/journeys";
import { z } from "zod";
import { API_JOURNEYS_TIMEOUT_MS } from "../api-client.ts";
import { toolError } from "../errors.ts";
import { berlinTime, berlinTimeOrNull, capped, percent } from "../format.ts";
import {
  type EntryOf,
  type HandleRegistry,
  type LedgerTrain,
  RELIABILITY_OPERATOR,
} from "../ledger.ts";
import { table } from "../table.ts";
import { dataText, name, nameOrNull, shortOrNull } from "../text.ts";
import { defineTool, type RunScope, ToolFailure } from "../tool.ts";
import {
  berlinInstant,
  blockSources,
  CATEGORY_TEXT,
  categories,
  category,
  count,
  journeyHandle,
  NO_SOURCES,
  percentage,
  routeTrainNumber,
  SOURCES,
  shortName,
  stationHandle,
  TIME_TEXT,
  thirdPartyName,
  trainHandle,
  trainNumber,
} from "./common.ts";
import { readStation } from "./station.ts";

export const JOURNEYS_DEFAULT = 3;
export const JOURNEYS_MAX = 5;
/** A journey of the route has at most this many changes, so this many trains. */
export const TRAIN_LEGS_MAX = JOURNEY_MAX_CHANGES_MAX + 1;
/** A page cursor as an opaque token of an earlier answer; the route checks its form. */
const PAGE_CURSOR = /^[A-Za-z0-9|]{1,40}$/;
const OPERATOR_TERM = new RegExp(
  `^[\\p{L}\\p{N}][\\p{L}\\p{N} .&-]{${JOURNEY_OPERATOR_TERM_MIN - 1},${JOURNEY_OPERATOR_TERM_MAX - 1}}$`,
  "u",
);
const operatorTerm = z.string().regex(OPERATOR_TERM, "2 to 40 letters, digits, spaces, . & or -");

const JourneysInput = z
  .strictObject({
    from: stationHandle.describe("Origin station handle from find"),
    to: stationHandle.describe("Destination station handle from find"),
    time: z.iso
      .datetime({ offset: true })
      .optional()
      .describe(
        "Departure time, or latest arrival with arriveBy, ISO 8601 with an offset such as 2026-10-27T07:00:00+01:00; now when left out. Resolve words like tomorrow morning to a time first and repeat it in the answer",
      ),
    arriveBy: z.boolean().optional().describe("True when time is the latest arrival"),
    categories: z
      .array(z.enum(JOURNEY_CATEGORIES))
      .min(1)
      .max(JOURNEY_CATEGORIES.length)
      .optional()
      .describe(
        "Every leg must be one of these categories; every kind of train and the buses that replace trains when left out, never other buses. rfast without reg keeps RE and drops RB",
      ),
    exclude: z
      .array(z.enum(LONG_DISTANCE_PRODUCTS))
      .max(LONG_DISTANCE_PRODUCTS.length)
      .optional()
      .describe("Long-distance products to leave out: ic (DB IC and EC), flx (Flix)"),
    operators: z
      .array(operatorTerm)
      .max(JOURNEY_OPERATOR_TERMS_MAX)
      .optional()
      .describe(
        "Every leg must run with one of these operators; a name matches when a word of the operator starts with it",
      ),
    avoidOperators: z
      .array(operatorTerm)
      .max(JOURNEY_OPERATOR_TERMS_MAX)
      .optional()
      .describe("No leg may run with these operators"),
    maxChanges: z
      .int()
      .min(0)
      .max(JOURNEY_MAX_CHANGES_MAX)
      .optional()
      .describe("Most changes; 0 is direct trains only"),
    sort: z
      .enum(JOURNEY_SORT_OPTIONS)
      .optional()
      .describe(
        "earliestArrival by default, latestDeparture with arriveBy. mostReliable ranks by the least punctual train of each journey with at least 5 recorded runs over 30 days and gives every journey its reliability",
      ),
    via: z
      .array(
        z.strictObject({
          station: stationHandle.describe("Station handle the journey must pass through"),
          stayMinutes: z
            .int()
            .min(0)
            .max(JOURNEY_VIA_STAY_MAX_MINUTES)
            .optional()
            .describe("Minutes to stay there; 0 (the default) allows staying in the same train"),
        }),
      )
      .min(1)
      .max(JOURNEY_VIA_MAX)
      .optional()
      .describe(
        `One or two stations to pass through, in this order; stays together at most ${JOURNEY_VIA_STAY_MAX_MINUTES} minutes`,
      ),
    preset: z
      .enum(JOURNEY_PRESETS)
      .optional()
      .describe(
        "all changes nothing; regional leaves out high-speed, long-distance and night trains and coaches; fast keeps journeys that ride a high-speed or long-distance train when there are any. Train categories, not fare rules",
      ),
    transferBuffer: z
      .literal(JOURNEY_TRANSFER_BUFFERS)
      .optional()
      .describe("Minutes added to every change: 0, 5 or 10"),
    results: z
      .int()
      .min(1)
      .max(JOURNEYS_MAX)
      .optional()
      .describe(`Journeys wanted, ${JOURNEYS_DEFAULT} when left out`),
    cursor: z
      .string()
      .max(40)
      .regex(PAGE_CURSOR)
      .optional()
      .describe("earlierCursor or laterCursor of an earlier result, with the same other inputs"),
  })
  .refine((input) => input.from !== input.to, { message: "from and to must differ", path: ["to"] })
  .refine(
    (input) =>
      (input.via ?? []).reduce((sum, stop) => sum + (stop.stayMinutes ?? 0), 0) <=
      JOURNEY_VIA_STAY_MAX_MINUTES,
    {
      message: `the stays together must be at most ${JOURNEY_VIA_STAY_MAX_MINUTES} minutes`,
      path: ["via"],
    },
  )
  .refine(
    (input) =>
      (input.via ?? []).every((stop) => stop.station !== input.from && stop.station !== input.to),
    { message: "a via station must differ from from and to", path: ["via"] },
  );

const Stop = z.strictObject({
  name: thirdPartyName.nullable(),
  scheduled: berlinInstant.nullable(),
  expected: berlinInstant
    .nullable()
    .describe("Expected time from live data; null when the leg has no live data"),
  platform: shortName.nullable(),
  scheduledPlatform: shortName
    .nullable()
    .describe("The planned platform when it differs from platform; null when the same"),
  cancelled: z.boolean(),
});

const TrainLeg = z.strictObject({
  walkMinutesBefore: z
    .int()
    .nullable()
    .describe(
      "Minutes on foot before this train, to its platform or from the origin; null when none",
    ),
  category,
  line: shortName.nullable(),
  number: shortName.nullable(),
  operator: thirdPartyName.nullable(),
  headsign: thirdPartyName.nullable(),
  train: trainHandle
    .nullable()
    .describe("Handle for train_status; null when the run is not in today's index"),
  realtime: z.boolean(),
  cancelled: z.boolean(),
  staySeated: z.boolean().describe("Same vehicle as the train before"),
  from: Stop,
  to: Stop,
  durationMinutes: z.int(),
  walkMinutesAfter: z
    .int()
    .nullable()
    .describe("On the last train only: minutes on foot to the destination; null when none"),
});

const ViaVisit = z.strictObject({
  asked: thirdPartyName.describe("The via station as asked"),
  stayMinutesAsked: count,
  found: z.boolean().describe("False when no stop of the journey matched the via station"),
  matchedBy: z
    .enum(["stop", "station", "name"])
    .nullable()
    .describe("name is a last resort, matched by the display name only"),
  visited: thirdPartyName.nullable(),
  arrival: berlinInstant.nullable(),
  departure: berlinInstant.nullable(),
  stayMinutes: z.int().nullable(),
  inTrain: z.boolean().nullable().describe("The journey stays in the same train there"),
});

const Reliability = z.union([
  z.strictObject({
    status: z.literal("known"),
    punctual6Percent: percentage,
    runs: count,
    leastPunctual: z
      .strictObject({ line: shortName.nullable(), number: shortName.nullable() })
      .describe("The train whose punctuality this is: the least punctual one with enough runs"),
    unrated: count.describe("Trains of the journey without at least 5 recorded runs"),
  }),
  z.strictObject({
    status: z.literal("missing"),
    reason: z.enum(JOURNEY_RELIABILITY_MISSING_REASONS),
  }),
]);

const JourneyRow = z.strictObject({
  journey: journeyHandle,
  departure: berlinInstant,
  arrival: berlinInstant,
  durationMinutes: z.int(),
  changes: count,
  bestFor: z
    .array(z.enum(JOURNEY_SORTS))
    .max(JOURNEY_SORTS.length)
    .describe("Criteria on which this journey is the best of the answer"),
  via: z.array(ViaVisit).max(JOURNEY_VIA_MAX).nullable().describe("Null without via stations"),
  reliability: Reliability.nullable().describe("Given with sort mostReliable, else null"),
  walkOnlyMinutes: z
    .int()
    .nullable()
    .describe("A journey on foot only: its minutes; null when it rides a train"),
  trains: table(
    TrainLeg,
    TRAIN_LEGS_MAX,
    "Every train of the journey in order; walks are folded into the trains around them",
  ),
});

const OptionNote = z.strictObject({
  option: z.enum(["bikes", "stepFree"]),
  reason: z.enum(JOURNEY_OPTION_UNAVAILABLE_REASONS),
});

const JourneysData = z.strictObject({
  query: z.strictObject({
    from: thirdPartyName,
    to: thirdPartyName,
    time: berlinInstant.nullable(),
    arriveBy: z.boolean(),
    sort: z.enum(JOURNEY_SORT_OPTIONS),
    categories: categories,
    exclude: z.array(z.enum(LONG_DISTANCE_PRODUCTS)).max(LONG_DISTANCE_PRODUCTS.length),
    operators: z.array(thirdPartyName).max(JOURNEY_OPERATOR_TERMS_MAX),
    avoidOperators: z.array(thirdPartyName).max(JOURNEY_OPERATOR_TERMS_MAX),
    maxChanges: z.int().nullable(),
    via: z
      .array(z.strictObject({ station: thirdPartyName, stayMinutes: count }))
      .max(JOURNEY_VIA_MAX)
      .nullable(),
    preset: z.enum(JOURNEY_PRESETS).nullable(),
    transferBufferMinutes: z.literal(JOURNEY_TRANSFER_BUFFERS).nullable(),
  }),
  journeysTotal: count.describe("Journeys in the API answer; the first ones are shown"),
  journeysLeftOut: count.describe(
    `Journeys with more than ${TRAIN_LEGS_MAX} trains, left out whole rather than cut`,
  ),
  journeys: z.array(JourneyRow).max(JOURNEYS_MAX),
  removedByFilter: count,
  removedBy: z.strictObject({
    category: count,
    product: count,
    operator: count,
    preset: count.nullable().describe("Null when no preset was asked"),
  }),
  partial: z.boolean().describe("A later page failed; there may be more journeys"),
  notices: z
    .array(OptionNote)
    .max(2)
    .nullable()
    .describe("What the timetable lacks for an option the answer used; null when none"),
  earlierCursor: z
    .string()
    .max(40)
    .regex(/^[A-Za-z0-9|]{1,40}$/)
    .nullable(),
  laterCursor: z
    .string()
    .max(40)
    .regex(/^[A-Za-z0-9|]{1,40}$/)
    .nullable(),
});

const minutesOf = (seconds: number) => Math.round(seconds / 60);

function stopOf(stop: JourneyStop, realtime: boolean): z.infer<typeof Stop> {
  const platform = stop.track ?? stop.scheduledTrack;
  return {
    name: nameOrNull(stop.name === "" ? null : stop.name),
    scheduled: berlinTimeOrNull(stop.scheduledTime),
    expected: realtime ? berlinTimeOrNull(stop.time) : null,
    platform: shortOrNull(platform),
    scheduledPlatform:
      stop.scheduledTrack !== null && stop.scheduledTrack !== platform
        ? shortOrNull(stop.scheduledTrack)
        : null,
    cancelled: stop.cancelled,
  };
}

type TrainLegRow = z.infer<typeof TrainLeg>;

function trainLegOf(
  leg: Extract<JourneyLeg, { kind: "transit" }>,
  walkMinutesBefore: number | null,
  ledger: HandleRegistry,
): TrainLegRow {
  const run = leg.run ?? null;
  return {
    walkMinutesBefore,
    category: leg.category,
    line: shortOrNull(leg.line),
    number: shortOrNull(trainNumber(leg.tripNumber)),
    operator: nameOrNull(leg.operator),
    headsign: nameOrNull(leg.headsign),
    train:
      run === null
        ? null
        : ledger.register({
            kind: "train",
            id: run.tripInstanceId,
            label: name(leg.line ?? leg.tripNumber ?? run.tripInstanceId),
            number: routeTrainNumber(leg.tripNumber),
            category: leg.category,
            operatorName: leg.operator === null ? null : dataText(leg.operator),
          }),
    realtime: leg.realtime,
    cancelled: leg.cancelled,
    staySeated: leg.staySeated,
    from: stopOf(leg.from, leg.realtime),
    to: stopOf(leg.to, leg.realtime),
    durationMinutes: minutesOf(leg.durationS),
    walkMinutesAfter: null,
  };
}

/**
 * Every train of a journey in order, each walk folded into the train after it and a walk at the
 * end into the last train, so no train is ever cut; a journey on foot only keeps its minutes.
 */
function trainLegsOf(
  journey: Journey,
  ledger: HandleRegistry,
): { trains: TrainLegRow[]; walkOnlyMinutes: number | null } {
  const trains: TrainLegRow[] = [];
  let walkSeconds: number | null = null;
  for (const leg of journey.legs) {
    if (leg.kind === "walk") {
      walkSeconds = (walkSeconds ?? 0) + leg.durationS;
      continue;
    }
    trains.push(trainLegOf(leg, walkSeconds === null ? null : minutesOf(walkSeconds), ledger));
    walkSeconds = null;
  }
  const last = trains.at(-1);
  const walked = walkSeconds === null ? null : minutesOf(walkSeconds);
  if (last === undefined) return { trains, walkOnlyMinutes: walked };
  trains[trains.length - 1] = { ...last, walkMinutesAfter: walked };
  return { trains, walkOnlyMinutes: null };
}

function trainCount(journey: Journey): number {
  return journey.legs.filter((leg) => leg.kind === "transit").length;
}

/** Every train of the journey for the reliability check, one without a usable number with why. */
function trainsOf(journey: Journey): LedgerTrain[] {
  return journey.legs.flatMap((leg) => {
    if (leg.kind !== "transit") return [];
    const number = trainNumber(leg.tripNumber);
    const usable = number !== null && /^[0-9A-Za-z]{1,12}$/.test(number);
    const operator =
      leg.operator !== null && RELIABILITY_OPERATOR.test(leg.operator) ? leg.operator : null;
    return [
      {
        category: leg.category,
        number: usable ? number : null,
        line: leg.line === null ? null : dataText(leg.line, 24),
        operator,
        unchecked: usable ? null : number === null ? "no_number" : "unusable_number",
      },
    ];
  });
}

function viaOf(
  visits: readonly JourneyVia[] | undefined,
  asked: ReadonlyMap<string, string>,
): z.infer<typeof ViaVisit>[] | null {
  if (visits === undefined) return null;
  return visits.map((visit) => ({
    asked: name(asked.get(visit.stopId) ?? visit.stopId),
    stayMinutesAsked: Math.round(visit.minimumStayS / 60),
    found: visit.found,
    matchedBy: visit.matchedBy,
    visited: nameOrNull(visit.name),
    arrival: berlinTimeOrNull(visit.arrival),
    departure: berlinTimeOrNull(visit.departure),
    stayMinutes: visit.stayS === null ? null : Math.round(visit.stayS / 60),
    inTrain: visit.inTrain,
  }));
}

function reliabilityOf(journey: Journey): z.infer<typeof Reliability> | null {
  const reliability = journey.reliability;
  if (reliability === undefined) return null;
  if (reliability.status === "missing") return { status: "missing", reason: reliability.reason };
  const leg = journey.legs[reliability.legIndex];
  return {
    status: "known",
    punctual6Percent: percent(reliability.punctual6),
    runs: reliability.runs,
    leastPunctual: {
      line: leg?.kind === "transit" ? shortOrNull(leg.line) : null,
      number: leg?.kind === "transit" ? shortOrNull(trainNumber(leg.tripNumber)) : null,
    },
    unrated: reliability.unrated,
  };
}

function journeyOf(
  journey: Journey,
  ledger: HandleRegistry,
  viaNames: ReadonlyMap<string, string>,
): z.infer<typeof JourneyRow> {
  const { trains, walkOnlyMinutes } = trainLegsOf(journey, ledger);
  const first = journey.legs[0];
  const last = journey.legs.at(-1);
  return {
    journey: ledger.register({
      kind: "journey",
      id: journey.id,
      label: `${first?.from.name ?? ""} to ${last?.to.name ?? ""}`.slice(0, 200),
      trains: trainsOf(journey).slice(0, 20),
    }),
    departure: berlinTime(journey.departure),
    arrival: berlinTime(journey.arrival),
    durationMinutes: minutesOf(journey.durationS),
    changes: journey.transfers,
    bestFor: journey.tags,
    via: viaOf(journey.via, viaNames),
    reliability: reliabilityOf(journey),
    walkOnlyMinutes,
    trains,
  };
}

async function stopIdOf(scope: RunScope, entry: EntryOf<"station">, path: string): Promise<string> {
  let stopId = entry.stopId;
  if (stopId === undefined) {
    const station = await readStation(scope, entry.id);
    stopId = station.stopId ?? null;
    scope.ledger.register({ kind: "station", id: entry.id, label: entry.label, stopId });
  }
  if (stopId === null) {
    throw new ToolFailure(
      toolError("no_journey_stop", {
        issues: [{ path, message: `${entry.handle} has no journey stop` }],
      }),
    );
  }
  return stopId;
}

type Input = z.output<typeof JourneysInput>;

/** The route's parameters from the tool's options, each list without repeats. */
function setOptions(query: URLSearchParams, input: Input): void {
  const list = (items: readonly string[] | undefined) =>
    items?.length ? [...new Set(items)].join(",") : undefined;
  const options: [string, string | number | boolean | undefined][] = [
    ["time", input.time],
    ["arriveBy", input.arriveBy],
    ["categories", list(input.categories ?? JOURNEY_TRAIN_CATEGORIES)],
    ["replacementBuses", input.categories === undefined ? true : undefined],
    ["exclude", list(input.exclude)],
    ["operators", list(input.operators)],
    ["avoidOperators", list(input.avoidOperators)],
    ["maxChanges", input.maxChanges],
    ["sort", input.sort],
    ["cursor", input.cursor],
    ["preset", input.preset],
    ["transferBuffer", input.transferBuffer],
  ];
  for (const [key, value] of options) {
    if (value !== undefined) query.set(key, String(value));
  }
}

/** The via stations as journey stops, with the names the conversation knows them by. */
async function viaStops(
  input: Input,
  scope: RunScope,
): Promise<{
  via: { station: string; stayMinutes: number }[];
  viaNames: Map<string, string>;
}> {
  const viaNames = new Map<string, string>();
  const via: { station: string; stayMinutes: number }[] = [];
  for (const [i, stop] of (input.via ?? []).entries()) {
    const entry = scope.resolve(stop.station, "station", `via.${i}.station`);
    const stopId = await stopIdOf(scope, entry, `via.${i}.station`);
    viaNames.set(stopId, entry.label);
    via.push({ station: stopId, stayMinutes: stop.stayMinutes ?? 0 });
  }
  return { via, viaNames };
}

export const journeys = defineTool({
  name: "journeys",
  description: [
    "Plan train journeys between two stations (handles from find) over the national timetable, departing at or arriving by a time, with filters for categories, long-distance products, operators, the number of changes, one or two via stations with stays, a preset (regional or fast), and a transfer buffer.",
    "Each journey lists every train it rides, in order, with line, train number, operator, platforms, scheduled and expected times; walks are folded in as walkMinutesBefore (and walkMinutesAfter on the last train). A train's handle opens train_status. Use at most one journeys call per question.",
    "There are no prices or tickets. 'Most reliable' can only mean sort mostReliable or journey_reliability: the punctuality of the trains over 30 days, nothing about catching a connection.",
    "Bicycle carriage and step-free travel are not offered: the server keeps those options off by default because the timetable marks too few trips. notices names what the timetable lacks when an answer used such an option.",
    "stop_not_found or no_journey_stop means the planner has no data for that station; say so and offer the nearest station it holds. client_busy means this conversation has a journeys request running; wait retryAfterSeconds.",
    "Takes S handles (stations, from find or other results) for from, to and via; any other handle is refused as wrong_handle_kind. It returns J handles (journeys, for journey_reliability) and T handles (trains, for train_status).",
    CATEGORY_TEXT,
    TIME_TEXT,
  ].join(" "),
  input: JourneysInput,
  data: JourneysData,
  budget: { typicalChars: 4_500, worstChars: 12_000, ceilingChars: 74_363 },
  sources: SOURCES.journeys,
  async run(input, scope) {
    const from = scope.resolve(input.from, "station", "from");
    const to = scope.resolve(input.to, "station", "to");
    const results = input.results ?? JOURNEYS_DEFAULT;
    const query = new URLSearchParams({
      from: await stopIdOf(scope, from, "from"),
      to: await stopIdOf(scope, to, "to"),
      results: String(results),
    });
    setOptions(query, input);
    const { via, viaNames } = await viaStops(input, scope);
    if (via.length > 0) {
      query.set("via", via.map((stop) => stop.station).join(","));
      if (via.some((stop) => stop.stayMinutes > 0)) {
        query.set("viaStay", via.map((stop) => String(stop.stayMinutes)).join(","));
      }
    }
    const answer = await scope.read(
      JourneysResponse,
      JOURNEYS_PATH,
      JOURNEYS_PATH,
      query,
      API_JOURNEYS_TIMEOUT_MS,
    );
    const fitting = answer.journeys.filter((journey) => trainCount(journey) <= TRAIN_LEGS_MAX);
    const shown = capped(fitting, results);
    return {
      data: {
        query: {
          from: name(from.label),
          to: name(to.label),
          time: berlinTimeOrNull(answer.query.time),
          arriveBy: answer.query.arriveBy,
          sort: answer.query.sort,
          categories: answer.query.categories,
          exclude: answer.query.exclude,
          operators: answer.query.operators.map(name),
          avoidOperators: answer.query.avoidOperators.map(name),
          maxChanges: answer.query.maxChanges,
          via:
            via.length === 0
              ? null
              : via.map((stop) => ({
                  station: name(viaNames.get(stop.station) ?? stop.station),
                  stayMinutes: stop.stayMinutes,
                })),
          preset: answer.query.preset ?? null,
          transferBufferMinutes: answer.query.transferBuffer ?? null,
        },
        journeysTotal: shown.total,
        journeysLeftOut: answer.journeys.length - fitting.length,
        journeys: shown.items.map((journey) => journeyOf(journey, scope.ledger, viaNames)),
        removedByFilter: answer.removedByFilter,
        removedBy: {
          category: answer.removedBy.category,
          product: answer.removedBy.product,
          operator: answer.removedBy.operator,
          preset: answer.removedBy.preset ?? null,
        },
        partial: answer.partial,
        notices:
          answer.notices?.map((notice) => ({ option: notice.option, reason: notice.reason })) ??
          null,
        earlierCursor: answer.earlierCursor,
        laterCursor: answer.laterCursor,
      },
      source: { ...NO_SOURCES, ...blockSources(answer.sources, SOURCES.journeys) },
    };
  },
});

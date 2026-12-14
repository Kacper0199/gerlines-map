import {
  JOURNEY_CATEGORIES,
  JOURNEY_MAX_CHANGES_MAX,
  JOURNEY_OPERATOR_TERM_MAX,
  JOURNEY_OPERATOR_TERM_MIN,
  JOURNEY_OPERATOR_TERMS_MAX,
  JOURNEY_PRESETS,
  JOURNEY_RESULTS_DEFAULT,
  JOURNEY_RESULTS_MAX,
  JOURNEY_SORT_OPTIONS,
  JOURNEY_TRANSFER_BUFFERS,
  JOURNEY_VIA_MAX,
  JOURNEY_VIA_STAY_MAX_MINUTES,
  LONG_DISTANCE_PRODUCTS,
} from "@gerlines/schema/journeys";
import { STOP_ID_PATTERN } from "@gerlines/schema/search";
import { z } from "zod";
import { REGIONAL_PRESET_DROPS } from "./presets.ts";

const PAGE_CURSOR = /^(EARLIER|LATER)\|\d{1,12}$/;
const OPERATOR_TERM = new RegExp(
  `^[\\p{L}\\p{N}][\\p{L}\\p{N} .&-]{${JOURNEY_OPERATOR_TERM_MIN - 1},${JOURNEY_OPERATOR_TERM_MAX - 1}}$`,
  "u",
);

function splitList(text: string): string[] {
  return text.trim() === "" ? [] : text.split(",").map((part) => part.trim());
}

function commaList<T extends string>(values: readonly [T, ...T[]]) {
  return z
    .string()
    .transform(splitList)
    .pipe(z.array(z.enum(values)))
    .transform((list) => [...new Set(list)]);
}

const operatorTerms = z
  .string()
  .transform(splitList)
  .pipe(
    z
      .array(z.string().regex(OPERATOR_TERM, "must be 2 to 40 letters, digits, spaces, . & or -"))
      .max(JOURNEY_OPERATOR_TERMS_MAX),
  )
  .transform((list) => [...new Set(list)]);

function smallInteger(min: number, max: number) {
  return z
    .string()
    .regex(/^\d{1,2}$/, "must be a whole number")
    .transform(Number)
    .pipe(z.number().int().min(min).max(max));
}

const booleanText = z.enum(["true", "false"]).transform((text) => text === "true");

const viaStops = z
  .string()
  .transform(splitList)
  .pipe(
    z
      .array(z.string().regex(STOP_ID_PATTERN, "must be a stop id"))
      .min(1, "name at least one via stop")
      .max(JOURNEY_VIA_MAX, `at most ${JOURNEY_VIA_MAX} via stops`),
  );

const viaStays = z
  .string()
  .transform(splitList)
  .pipe(
    z
      .array(
        z
          .string()
          .regex(/^\d{1,3}$/, "must be whole minutes")
          .transform(Number)
          .pipe(z.number().int().max(JOURNEY_VIA_STAY_MAX_MINUTES)),
      )
      .min(1, "give a stay for each via stop")
      .max(JOURNEY_VIA_MAX),
  );

const transferBuffer = z
  .enum(JOURNEY_TRANSFER_BUFFERS.map(String) as [string, ...string[]])
  .transform((text) => Number(text) as (typeof JOURNEY_TRANSFER_BUFFERS)[number]);

const regionalDrops: ReadonlySet<string> = new Set(REGIONAL_PRESET_DROPS);

export const journeyQuerySchema = z
  .object({
    from: z
      .string()
      .regex(STOP_ID_PATTERN, "must be a stop id")
      .describe(
        "DELFI feed stop id of the origin, the stopId of a search answer, for example de:11000:900003201 or ch:1:sloid:10",
      ),
    to: z
      .string()
      .regex(STOP_ID_PATTERN, "must be a stop id")
      .describe(
        "DELFI feed stop id of the destination, the stopId of a search answer, for example de:02000:10950",
      ),
    time: z.iso
      .datetime({ offset: true })
      .optional()
      .describe(
        "Departure time, or arrival time with arriveBy, with an offset, for example 2026-10-27T06:00:00Z or 2026-10-27T07:00:00%2B01:00; a plus sent unencoded is read as the offset sign. Now when left out",
      ),
    at: z.iso
      .datetime({ offset: true })
      .optional()
      .describe(
        "The instant the realtime of the trains is known at, the one the map shows: nothing reported later is used. Now when left out or later than now. It does not change which journeys are searched",
      ),
    arriveBy: booleanText.default(false).describe("true when time is the latest arrival"),
    categories: commaList(JOURNEY_CATEGORIES)
      .optional()
      .describe(
        "Comma list of categories every leg must belong to (hsr, ld, night, rfast, reg, sbahn, urban, bus, other); all when left out. rfast without reg keeps RE and drops RB",
      ),
    exclude: commaList(LONG_DISTANCE_PRODUCTS)
      .default([])
      .describe("Comma list of long-distance products to leave out: ic (DB IC and EC), flx"),
    operators: operatorTerms
      .default([])
      .describe(
        "Comma list of operator names: every leg must run with one of them. A name matches an operator whose name has a word starting with it, ignoring case and accents",
      ),
    avoidOperators: operatorTerms
      .default([])
      .describe("Comma list of operator names no leg may run with, matched like operators"),
    maxChanges: smallInteger(0, JOURNEY_MAX_CHANGES_MAX)
      .optional()
      .describe("Most changes between trains; 0 asks for direct trains only"),
    sort: z
      .enum(JOURNEY_SORT_OPTIONS)
      .optional()
      .describe(
        "Order of the journeys: fastest, fewestChanges, earliestArrival, latestDeparture or mostReliable; earliestArrival by default, latestDeparture with arriveBy. mostReliable ranks by the least punctual train of each journey with at least 5 recorded runs over 30 days, gives every journey its reliability, and orders journeys without one last",
      ),
    results: smallInteger(1, JOURNEY_RESULTS_MAX)
      .default(JOURNEY_RESULTS_DEFAULT)
      .describe(
        "At least this many journeys are wanted, when the router has them: when filters remove journeys, further pages are searched until this many remain, at most three router calls. The answer may hold more, all journeys of the pages searched that pass the filters",
      ),
    geometry: booleanText
      .default(false)
      .describe(
        "true adds each train leg's route line on the track (Google polyline, precision 5, simplified to 4 m)",
      ),
    cursor: z
      .string()
      .regex(PAGE_CURSOR, "must be a cursor from an earlier answer")
      .optional()
      .describe("earlierCursor or laterCursor of an earlier answer to the same query"),
    via: viaStops
      .optional()
      .describe(
        "Comma list of one or two stop ids (the stopId of a search answer) the journey must pass through, in this order; each journey then names where it visits them",
      ),
    viaStay: viaStays
      .optional()
      .describe(
        `Comma list of minutes to stay at each via stop, one per via stop, each and in sum at most ${JOURNEY_VIA_STAY_MAX_MINUTES}; 0 allows staying in the same train. 0 for every via stop when left out`,
      ),
    preset: z
      .enum(JOURNEY_PRESETS)
      .optional()
      .describe(
        "all changes nothing; regional leaves out the categories hsr, ld and night, also from the chosen categories, and coach lines (route types 200 to 209); fast keeps the journeys that ride a train of the categories hsr or ld for at least one leg, however short, when the answer has any. Rules over train categories, not fare rules: a preset says nothing about which ticket a journey needs",
      ),
    transferBuffer: transferBuffer.optional().describe("Minutes added to every change: 0, 5 or 10"),
    replacementBuses: booleanText
      .optional()
      .describe(
        "true also answers journeys with buses that replace trains of a rail line, although categories leaves out bus; such a leg is marked replacementBus. Ordinary buses and coaches stay out. No effect with via stops",
      ),
    stepFree: booleanText
      .optional()
      .describe(
        "Off unless the server lists stepFree in JOURNEY_EXPERIMENTAL_OPTIONS. While off, true answers 400 option_unavailable with reason no_step_free_data, since the timetable marks no rail trip and no station as step-free. Where allowed, true asks the router for its wheelchair walking profile between platforms, which promises no step-free journey",
      ),
    bikes: booleanText
      .optional()
      .describe(
        "Off unless the server lists bikes in JOURNEY_EXPERIMENTAL_OPTIONS. While off, true answers 400 option_unavailable with reason bike_flags_sparse, since the timetable marks bicycle carriage on 16 % of rail trips and the router reads an unmarked trip as one without bicycles. Where allowed, true keeps journeys whose every train is marked as carrying bicycles",
      ),
  })
  .refine((query) => query.from !== query.to, {
    message: "from and to must differ",
    path: ["to"],
  })
  .refine((query) => query.categories === undefined || query.categories.length > 0, {
    message: "choose at least one category",
    path: ["categories"],
  })
  .superRefine((query, context) => {
    const via = query.via ?? [];
    if (new Set(via).size !== via.length) {
      context.addIssue({ code: "custom", message: "via stops must differ", path: ["via"] });
    }
    if (via.some((stop) => stop === query.from || stop === query.to)) {
      context.addIssue({
        code: "custom",
        message: "a via stop must differ from from and to",
        path: ["via"],
      });
    }
    const stays = query.viaStay;
    if (stays !== undefined && stays.length !== via.length) {
      context.addIssue({
        code: "custom",
        message: query.via ? "give one stay per via stop" : "a stay needs its via stop",
        path: ["viaStay"],
      });
    }
    if (
      stays !== undefined &&
      stays.reduce((sum, stay) => sum + stay, 0) > JOURNEY_VIA_STAY_MAX_MINUTES
    ) {
      context.addIssue({
        code: "custom",
        message: `the stays together must be at most ${JOURNEY_VIA_STAY_MAX_MINUTES} minutes`,
        path: ["viaStay"],
      });
    }
    if (
      query.preset === "regional" &&
      query.categories?.every((category) => regionalDrops.has(category))
    ) {
      context.addIssue({
        code: "custom",
        message: "the regional preset leaves none of the chosen categories",
        path: ["preset"],
      });
    }
  });

const TIME_WITH_DECODED_PLUS = /^(\d{4}-\d{2}-\d{2}T[\d:.]+) (\d{2}(?::?\d{2})?)$/;

/**
 * A `+` in a query string is decoded as a space, so an offset sent unencoded
 * (`07:00:00+01:00`) arrives as `07:00:00 01:00`; this puts the sign back before validation.
 */
export function restoreTimeOffset(
  params: Readonly<Record<string, string>>,
): Record<string, string> {
  const restored = { ...params };
  for (const name of ["time", "at"]) {
    const time = params[name];
    if (time !== undefined) restored[name] = time.replace(TIME_WITH_DECODED_PLUS, "$1+$2");
  }
  return restored;
}

export type JourneyQueryInput = z.input<typeof journeyQuerySchema>;
export type JourneyQuery = z.output<typeof journeyQuerySchema>;

/** Stays together above this many minutes make a via search cost one request more. */
export const VIA_LONG_STAY_MINUTES = 120;

/**
 * What a query costs of the client's journeys budget: 1, plus 1 per via stop, plus 1 when the stays
 * sum to more than VIA_LONG_STAY_MINUTES. A via search takes the router 2 to 12 times as long as a
 * plain one (measured 0.4 s plain, 1.3 to 1.9 s with one or two short stays, 4.6 s with two stays
 * of 720 minutes).
 */
export function journeyCost(query: Pick<JourneyQuery, "via" | "viaStay">): number {
  const vias = query.via?.length ?? 0;
  const stay = (query.viaStay ?? []).reduce((sum, minutes) => sum + minutes, 0);
  return 1 + vias + (stay > VIA_LONG_STAY_MINUTES ? 1 : 0);
}

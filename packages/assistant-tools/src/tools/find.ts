import {
  SEARCH_KINDS,
  SEARCH_LOCALES,
  SEARCH_PATH,
  SEARCH_QUERY_MAX,
  SearchResponse,
  type SearchResult,
  type SearchStation,
} from "@gerlines/schema/search";
import { z } from "zod";
import { berlinTime, capped } from "../format.ts";
import type { HandleRegistry } from "../ledger.ts";
import {
  asThirdParty,
  dataText,
  name,
  nameOrNull,
  ownText,
  shortOrNull,
  thirdPartyText,
} from "../text.ts";
import { defineTool } from "../tool.ts";
import {
  berlinInstant,
  blockSources,
  CATEGORY_TEXT,
  category,
  count,
  lineHandle,
  lineKey,
  NO_SOURCES,
  placeHandle,
  routeTrainNumber,
  SOURCES,
  serviceDay,
  shortName,
  stationHandle,
  TIME_TEXT,
  thirdPartyName,
  trainHandle,
} from "./common.ts";

export const FIND_LIMIT_DEFAULT = 5;
export const FIND_LIMIT_MAX = 8;
export const STATION_LINES_MAX = 10;

const INVISIBLE = /[\p{Cc}\p{Cf}]/u;

const FindInput = z.strictObject({
  query: z
    .string()
    .min(1)
    .max(SEARCH_QUERY_MAX)
    .refine((text) => !INVISIBLE.test(text) && text.trim() !== "", "plain text, not blank")
    .describe(
      "What to look for, as the user wrote it: a station (Köln Hbf), a train (ICE 705, 35146), a line (RE1, S8) or a place (Bayern, Monachium). Typos and missing umlauts are tolerated",
    ),
  kinds: z
    .array(z.enum(SEARCH_KINDS))
    .min(1)
    .max(SEARCH_KINDS.length)
    .optional()
    .describe("Only these kinds of result; all kinds when left out"),
  limit: z
    .int()
    .min(1)
    .max(FIND_LIMIT_MAX)
    .optional()
    .describe(`Most results, ${FIND_LIMIT_DEFAULT} when left out`),
  language: z
    .enum(SEARCH_LOCALES)
    .optional()
    .describe("Language of place names: en, de or pl; en when left out"),
});

export const StationSummary = z.strictObject({
  kind: z.literal("station"),
  station: stationHandle,
  name: thirdPartyName,
  eva: z.int().positive().nullable().describe("EVA number of the station, null when it has none"),
  trainsToday: count.describe("Trains that call here on the timetable day"),
  lines: z.array(shortName).max(STATION_LINES_MAX),
  linesTotal: count,
  journeysPossible: z
    .boolean()
    .nullable()
    .describe("Whether the journey planner has a stop for it; null when not yet known"),
  foundAs: thirdPartyName
    .nullable()
    .describe(
      "The alias, as stored, through which the station was found: a name of its town or region in another language or spelling (Wikidata, CC0); null when found by its own name",
    ),
});

const TrainResult = z.strictObject({
  kind: z.literal("train"),
  train: trainHandle,
  title: thirdPartyName,
  category,
  productName: shortName.nullable(),
  trainNumber: shortName.nullable(),
  line: shortName.nullable(),
  operator: thirdPartyName.nullable(),
  foreign: z.boolean().describe("Run by a foreign operator or mostly abroad"),
  origin: thirdPartyName,
  originStation: stationHandle,
  destination: thirdPartyName,
  destinationStation: stationHandle,
  departure: berlinInstant.describe("Planned departure from its origin"),
  arrival: berlinInstant.describe("Planned arrival at its destination"),
  serviceDate: serviceDay,
});

const LineResult = z.strictObject({
  kind: z.literal("line"),
  line: lineHandle,
  name: thirdPartyName,
  productName: shortName.nullable(),
  category,
  operator: thirdPartyName.nullable(),
  trainsToday: count,
});

const PlaceResult = z.strictObject({
  kind: z.literal("place"),
  place: placeHandle,
  type: z.enum(["land", "town"]),
  name: thirdPartyName,
  region: thirdPartyName.nullable(),
  landCode: z
    .string()
    .max(5)
    .regex(/^DE-[A-Z]{2}$/)
    .nullable()
    .describe("Land code such as DE-BY, the stats tool's land"),
  foundAs: thirdPartyName
    .nullable()
    .describe(
      "The alias, as stored, through which the place was found when it is not one of its own names (Wikidata, CC0), such as Akwizgran for Aachen; null when found by its own name",
    ),
});

const FindData = z.strictObject({
  query: thirdPartyText(SEARCH_QUERY_MAX).describe(
    "The query as the API read it: the user's own text",
  ),
  serviceDate: serviceDay.describe("The timetable day searched"),
  timetableVersion: ownText(40),
  limitReached: z.boolean().describe("True when the limit was reached and more results may exist"),
  results: z
    .array(z.discriminatedUnion("kind", [StationSummary, TrainResult, LineResult, PlaceResult]))
    .max(FIND_LIMIT_MAX),
});

export function stationSummary(
  station: SearchStation,
  ledger: HandleRegistry,
): z.infer<typeof StationSummary> {
  const lines = capped(station.lines, STATION_LINES_MAX);
  const handle = ledger.register({
    kind: "station",
    id: station.id,
    label: name(station.name),
    stopId: station.stopId,
  });
  return {
    kind: "station",
    station: handle,
    name: name(station.name),
    eva: station.eva,
    trainsToday: station.trainsToday,
    lines: lines.items.map((line) => shortOrNull(line) ?? name(line)),
    linesTotal: lines.total + (station.linesOmitted ?? 0),
    journeysPossible: station.stopId === undefined ? null : station.stopId !== null,
    foundAs: station.foundAs === undefined ? null : name(station.foundAs),
  };
}

function resultOf(
  result: SearchResult,
  ledger: HandleRegistry,
): z.infer<typeof FindData>["results"][number] {
  switch (result.kind) {
    case "station":
      return stationSummary(result, ledger);
    case "train":
      return {
        kind: "train",
        train: ledger.register({
          kind: "train",
          id: result.id,
          label: name(result.title),
          number: routeTrainNumber(result.trainNumber),
          category: result.category,
          operatorName: result.operator === null ? null : dataText(result.operator),
        }),
        title: name(result.title),
        category: result.category,
        productName: shortOrNull(result.productName),
        trainNumber: shortOrNull(result.trainNumber),
        line: shortOrNull(result.line),
        operator: nameOrNull(result.operator),
        foreign: result.foreign,
        origin: name(result.origin.name),
        originStation: ledger.register({
          kind: "station",
          id: result.origin.stopPlaceId,
          label: name(result.origin.name),
        }),
        destination: name(result.destination.name),
        destinationStation: ledger.register({
          kind: "station",
          id: result.destination.stopPlaceId,
          label: name(result.destination.name),
        }),
        departure: berlinTime(result.departure),
        arrival: berlinTime(result.arrival),
        serviceDate: result.serviceDate,
      };
    case "line":
      return {
        kind: "line",
        line: ledger.register({
          kind: "line",
          id: result.id,
          label: name(result.line),
          category: result.category,
          ...lineKey(result.id, result.line),
        }),
        name: name(result.line),
        productName: shortOrNull(result.productName),
        category: result.category,
        operator: nameOrNull(result.operator),
        trainsToday: result.trainsToday,
      };
    case "place":
      return {
        kind: "place",
        place: ledger.register({
          kind: "place",
          id: result.id,
          label: name(result.name),
          landCode: result.landCode,
        }),
        type: result.type,
        name: name(result.name),
        region: nameOrNull(result.region),
        landCode: result.landCode,
        foundAs: result.foundAs === undefined ? null : name(result.foundAs),
      };
  }
}

export const find = defineTool({
  name: "find",
  description: [
    "Look up stations, trains, lines and places of today's timetable by name or number, in any of German, English or Polish spelling.",
    "Use it first whenever the user names a train, station, line or place: other tools take the handles it returns and never raw ids. T (a train run): train_status, stats with scope train, segment_profile, journey_reliability. S (a station): station, stats with scope station, journeys from, to and via. L (one line of one operator): stats with scope line. P (a place): stats with scope land, for the Land it lies in; a town abroad or without a Land has none.",
    "A train result is one run on one service day; a number can match runs of two days around midnight, so name the run you chose (its departure and service date) or ask which.",
    "Results come best first. limitReached true means more may exist: narrow the query or the kinds.",
    "Stations carry lines and trains of the day; journeysPossible false means the journey planner cannot start or end there.",
    "foundAs names the other-language name or spelling through which a station or place was found; say it when it is not what the user typed.",
    CATEGORY_TEXT,
    TIME_TEXT,
  ].join(" "),
  input: FindInput,
  data: FindData,
  budget: { typicalChars: 900, worstChars: 3_300, ceilingChars: 26_160 },
  sources: SOURCES.find,
  async run(input, scope) {
    const limit = input.limit ?? FIND_LIMIT_DEFAULT;
    const query = new URLSearchParams({ q: input.query.trim(), limit: String(limit) });
    if (input.kinds) query.set("kinds", [...new Set(input.kinds)].join(","));
    if (input.language) query.set("lang", input.language);
    const answer = await scope.read(SearchResponse, SEARCH_PATH, SEARCH_PATH, query);
    return {
      data: {
        query: asThirdParty(dataText(answer.query, SEARCH_QUERY_MAX)),
        serviceDate: answer.serviceDate,
        timetableVersion: answer.timetableVersion,
        limitReached: answer.results.length >= limit,
        results: answer.results.slice(0, limit).map((result) => resultOf(result, scope.ledger)),
      },
      source: { ...NO_SOURCES, ...blockSources(answer.sources, SOURCES.find) },
    };
  },
});

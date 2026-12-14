import { z } from "zod";
import { SEARCH_LOCALES, SEARCH_PATH, SEARCH_QUERY_MAX, searchLocaleFor } from "./constants.ts";
import { AnswerSources } from "./sources.ts";
import { TrainCategory, TrainPlace } from "./train-detail.ts";

export { SEARCH_LOCALES, SEARCH_PATH, SEARCH_QUERY_MAX, searchLocaleFor };

export const SEARCH_KINDS = ["station", "train", "line", "place"] as const;
export const SEARCH_LIMIT_DEFAULT = 10;
export const SEARCH_LIMIT_MAX = 20;
/** The line chips of a station: at most this many in all, and at most the second number of long-distance lines. */
export const STATION_LINE_CHIPS = 24;
export const STATION_LONG_DISTANCE_CHIPS = 16;

const label = z.string().trim().min(1);
const instant = z.iso.datetime();
const longitude = z.number().min(-180).max(180);
/** A DELFI stop id (DHID) of a parent station, as `stop_place.dhid` holds it and journeys take it. */
const DHID = /^[a-z]{2}:[0-9]{5}:[0-9A-Za-z_]+$/;
/** A stop id of the DELFI feed, a DHID or a foreign id such as `ch:1:sloid:10`, as journeys take it. */
export const STOP_ID_PATTERN = /^[\p{L}\p{N}:_.-]{1,128}$/u;
const latitude = z.number().min(-90).max(90);

/** West, south, east, north in degrees. */
export const SearchBox = z.tuple([longitude, latitude, longitude, latitude]);

export const SearchKind = z.enum(SEARCH_KINDS);
export const SearchLocale = z.enum(SEARCH_LOCALES);

export const SearchStation = z.object({
  kind: z.literal("station"),
  id: z.uuid(),
  name: label,
  lon: longitude,
  lat: latitude,
  eva: z.int().positive().nullable(),
  dhid: z
    .string()
    .regex(DHID)
    .nullable()
    .describe(
      "DHID of the station, null when DELFI has none (most stations abroad). The journeys API takes stopId",
    ),
  stopId: z
    .string()
    .regex(STOP_ID_PATTERN)
    .nullable()
    .optional()
    .describe(
      "Stop id of the station in the DELFI feed, the `from` and `to` of /api/v1/journeys: the DHID, else the feed's own id (ch:1:sloid:10 for Basel SBB); null when the feed has none",
    ),
  lines: z
    .array(label)
    .max(STATION_LINE_CHIPS)
    .describe(
      `Line chips of the station, long distance first: at most ${STATION_LINE_CHIPS}, of them at most ${STATION_LONG_DISTANCE_CHIPS} long-distance lines, the other places for regional and S-Bahn lines`,
    ),
  linesOmitted: z
    .int()
    .nonnegative()
    .optional()
    .describe(
      "How many chips (lines) of the station the cap of lines leaves out, 0 when none; absent from answers made before the field was added. Additive to v1",
    ),
  trainsToday: z.int().nonnegative(),
  foundAs: label
    .optional()
    .describe(
      "The alias, as stored, through which the station was found: a name of its town or region in another language or spelling (Monachium for a station of München), from Wikidata (CC0); not the text typed, absent when the station matched by its own names. Added by WP-13.5, additive to v1",
    ),
});

export const SearchTrain = z.object({
  kind: z.literal("train"),
  id: z.uuid(),
  title: label,
  productName: label.nullable(),
  trainNumber: label.nullable(),
  line: label.nullable(),
  category: TrainCategory,
  foreign: z.boolean(),
  operator: label.nullable(),
  origin: TrainPlace,
  destination: TrainPlace,
  departure: instant,
  arrival: instant,
  serviceDate: z.iso.date(),
});

export const SearchLine = z.object({
  kind: z.literal("line"),
  id: label,
  line: label,
  productName: label.nullable(),
  category: TrainCategory,
  operator: label.nullable(),
  trainsToday: z.int().nonnegative(),
  bbox: SearchBox,
});

export const SearchPlace = z.object({
  kind: z.literal("place"),
  id: label,
  type: z.enum(["land", "town"]),
  name: label,
  region: label.nullable(),
  landCode: z
    .string()
    .regex(/^DE-[A-Z]{2}$/)
    .nullable(),
  lon: longitude,
  lat: latitude,
  bbox: SearchBox.nullable(),
  foundAs: label
    .optional()
    .describe(
      "The alias, as stored, through which the place was found when it is not one of the place's own names in the three languages: a name in another language or spelling from Wikidata (CC0), such as Akwizgran for Aachen; not the text typed. Added by WP-13.5, additive to v1",
    ),
});

export const SearchResult = z.discriminatedUnion("kind", [
  SearchStation,
  SearchTrain,
  SearchLine,
  SearchPlace,
]);

/** What `GET /api/v1/search` answers: results ranked best first, every kind from a named source. */
export const SearchResponse = z.object({
  query: z.string(),
  serviceDate: z.iso.date(),
  timetableVersion: label,
  results: z.array(SearchResult).max(SEARCH_LIMIT_MAX),
  /** The sources this answer read, each with its licence and data time; absent in older answers. */
  sources: AnswerSources.optional(),
});

/** What `GET /api/v1/stations/{id}` answers: the station as search lists it, with the sources it was read from. */
export const StationAnswer = SearchStation.extend({
  /** The sources this answer read, each with its licence and data time; absent in older answers. */
  sources: AnswerSources.optional(),
});

export type SearchKind = z.infer<typeof SearchKind>;
export type SearchLocale = z.infer<typeof SearchLocale>;
export type SearchStation = z.infer<typeof SearchStation>;
export type SearchTrain = z.infer<typeof SearchTrain>;
export type SearchLine = z.infer<typeof SearchLine>;
export type SearchPlace = z.infer<typeof SearchPlace>;
export type SearchResult = z.infer<typeof SearchResult>;
export type SearchResponse = z.infer<typeof SearchResponse>;
export type StationAnswer = z.infer<typeof StationAnswer>;

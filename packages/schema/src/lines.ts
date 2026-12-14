import { z } from "zod";
import { SearchBox } from "./search.ts";
import { AnswerSources } from "./sources.ts";
import { TrainCategory, TrainPlace } from "./train-detail.ts";

/**
 * The lines people know: RE 1, S 3, ICE 11. A line is the trips of the timetable that carry one line name and
 * share their stops, whichever operators run them: the RE1 of the Rhine, of the Havel and of the Main are three lines,
 * line 20 of ICE and IC trains is one. Trips a feed names only by product (IC, EC, RJ) belong to no line.
 *
 * Line id: `<name>.<operator>` in lower case (`re1.national-express`, `11.db-fernverkehr-ag`), with the slug of a
 * stop behind it where one operator runs several lines of one name (`s1.db-regio-ag-suedost.dresden-hauptbahnhof`).
 * The same id names the line in the next timetable. `/api/v1/lines/{id}` also takes the line id of search
 * (`national-express:RE1`) and answers with the line's own id.
 */
export const LINES_PATH = "/api/v1/lines";
export const LINE_PATH = "/api/v1/lines/:id";

export function linePath(lineId: string): string {
  return `/api/v1/lines/${encodeURIComponent(lineId)}`;
}

/** `relevance`: long distance first, then by name, or by match with `q`. */
export const LINE_SORTS = ["relevance", "name", "trips", "length"] as const;
export const LINES_PAGE_DEFAULT = 50;
export const LINES_PAGE_MAX = 200;
export const LINE_QUERY_MAX = 80;

const label = z.string().trim().min(1);
const instant = z.iso.datetime();
const count = z.int().nonnegative();
const hex = z.string().regex(/^#[0-9a-f]{6}$/);
const landCode = z.string().regex(/^DE-[A-Z]{2}$/);
const direction = z.union([z.literal(0), z.literal(1)]);

export const LineId = z
  .string()
  .max(160)
  .regex(/^[a-z0-9][a-z0-9-]*\.[a-z0-9-]+(\.[a-z0-9-]+)?$/);

/** The line's colour in its network's plan; null when no source names one. */
export const LineColour = z.object({
  background: hex,
  text: hex,
  border: hex.nullable(),
  shape: label,
  sourceId: label,
});

export const LineOperator = z.object({
  id: label.nullable(),
  name: label.nullable(),
  tripsToday: count,
});

export const LineSummary = z.object({
  id: LineId,
  /** As people read it: `RE 1`, `S 3`, `ICE 11`, `IC 56`. */
  name: label,
  /** As the timetable writes it: `RE1`, `11`; the `line` of `/api/v1/stats/line`. */
  rawName: label,
  productName: label.nullable(),
  category: TrainCategory,
  foreign: z.boolean(),
  /** Most trips first; the first one is the `operator` of `/api/v1/stats/line`. */
  operators: z.array(LineOperator).min(1),
  /** The two ends most trips run between. */
  termini: z.tuple([TrainPlace, TrainPlace]),
  /** The Länder its stops lie in, by the number of stops; empty where the server has no Länder. */
  lands: z.array(landCode),
  colour: LineColour.nullable(),
  stops: count,
  /** Along the track of its main run; null without a measured shape. */
  lengthKm: z.number().positive().nullable(),
  tripsToday: count,
  /** First departure and last arrival of the service day; null on a day without trips. */
  firstDeparture: instant.nullable(),
  lastArrival: instant.nullable(),
  bbox: SearchBox,
});

export const LinesAnswer = z.object({
  at: instant,
  serviceDate: z.iso.date(),
  timetableVersion: label,
  /** Lines that match the filters; `lines` is one page of them. */
  total: count,
  lines: z.array(LineSummary).max(LINES_PAGE_MAX),
  nextCursor: label.nullable(),
  /** Counts over the lines that match every other filter, to write beside each choice. */
  facets: z.object({
    categories: z.array(z.object({ category: TrainCategory, lines: count })),
    lands: z.array(z.object({ land: landCode, lines: count })),
    operators: z.array(z.object({ id: label, name: label, lines: count })).max(40),
  }),
  sources: AnswerSources.optional(),
});

export const LineStop = z.object({
  stopPlaceId: z.uuid(),
  name: label,
  lon: z.number(),
  lat: z.number(),
  /** Metres along the direction's track; null without a measured shape. */
  distanceM: z.number().nonnegative().nullable(),
  /** Seconds after the first departure in the direction's most frequent run; null at the ends where there is none. */
  arrivalOffsetS: count.nullable(),
  departureOffsetS: count.nullable(),
  /** Share of the direction's trips of the day that call here; null on a day without trips. */
  share: z.number().min(0).max(1).nullable(),
});

/**
 * `measured`: the matched track. `straight`: no track could be matched and the shape joins the stops. `none`: no shape.
 */
export const LINE_GEOMETRY_KINDS = ["measured", "straight", "none"] as const;

export const LineDirection = z.object({
  direction,
  from: TrainPlace,
  to: TrainPlace,
  tripsToday: count,
  firstDeparture: instant.nullable(),
  lastDeparture: instant.nullable(),
  /** Median minutes between departures at the busiest stop from 6 to 20 o'clock; null below four departures. */
  headwayMinutes: z.number().positive().nullable(),
  /** The stops of the most frequent full run, in running order; stop `i` and `i + 1` bound profile section `i`. */
  stops: z.array(LineStop).min(2),
  lengthM: z.number().positive().nullable(),
  /** Simplified to about 20 m, longitude and latitude in degrees, in running order. */
  geometry: z.object({
    kind: z.enum(LINE_GEOMETRY_KINDS),
    coordinates: z.array(z.tuple([z.number(), z.number()])),
  }),
});

/** Runs that leave the main stops: another end, a branch, a short working. */
export const LineVariant = z.object({
  direction,
  from: TrainPlace,
  to: TrainPlace,
  stops: z.int().min(2),
  tripsToday: count,
  /** Stops of this variant the direction's main stops lack. */
  otherStops: z.array(TrainPlace),
});

export const LineDetail = z.object({
  line: LineSummary,
  at: instant,
  serviceDate: z.iso.date(),
  timetableVersion: label,
  /** One or two directions; a ring line has one. */
  directions: z.array(LineDirection).min(1).max(2),
  variants: z.array(LineVariant).max(40),
  sources: AnswerSources.optional(),
});

export type LineSort = (typeof LINE_SORTS)[number];
export type LineColour = z.infer<typeof LineColour>;
export type LineOperator = z.infer<typeof LineOperator>;
export type LineSummary = z.infer<typeof LineSummary>;
export type LinesAnswer = z.infer<typeof LinesAnswer>;
export type LineStop = z.infer<typeof LineStop>;
export type LineDirection = z.infer<typeof LineDirection>;
export type LineVariant = z.infer<typeof LineVariant>;
export type LineDetail = z.infer<typeof LineDetail>;

import { TRAIN_CATEGORIES } from "@gerlines/schema";
import {
  LINE_PROFILE_PATH,
  LINE_TRIPS_PATH,
  LineProfile,
  LineTrips,
  PROFILE_DAYS_DEFAULT,
  PROFILE_DAYS_MAX,
} from "@gerlines/schema/line-runs";
import {
  LINE_PATH,
  LINE_QUERY_MAX,
  LINE_SORTS,
  LINES_PAGE_DEFAULT,
  LINES_PAGE_MAX,
  LINES_PATH,
  LineDetail,
  LinesAnswer,
} from "@gerlines/schema/lines";
import { SECTION_FASTEST_PATH, SectionFastest } from "@gerlines/schema/section-speed";
import { StatsLandCode } from "@gerlines/schema/stats";
import type { Hono } from "hono";
import { z } from "zod";
import { type BoardHttp, cursorParameter, pageLimit, textParameter } from "../boards/http.ts";
import { stationId } from "../signals/http.ts";
import type { LineRunsService } from "./runs-service.ts";
import type { LinesService } from "./service.ts";

const LINE_CACHE = "public, max-age=300";
const PROFILE_CACHE = "public, max-age=60";

export const categoriesParameter = z
  .string()
  .transform((value) => value.split(",").map((part) => part.trim()))
  .pipe(z.array(z.enum(TRAIN_CATEGORIES)).min(1).max(TRAIN_CATEGORIES.length))
  .optional()
  .describe(`Comma list of ${TRAIN_CATEGORIES.join(", ")}`);

export const landParameter = z
  .string()
  .transform((value) => value.toUpperCase())
  .pipe(StatsLandCode)
  .optional()
  .describe("Code of a Land, such as DE-NW");

export const operatorParameter = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
  .optional()
  .describe("Operator id, as the answers name it");

/** A line id of ours, or the one search gives (`national-express:RE1`). */
export const lineIdParameter = z
  .string()
  .max(160)
  .regex(/^[\p{L}\p{N} .:+-]+$/u, "a line id");

export const linesQuery = z.object({
  q: textParameter(LINE_QUERY_MAX).describe(
    "Text to find a line by: its name, ends, operator or stops, with the typos search allows",
  ),
  category: categoriesParameter,
  land: landParameter,
  operator: operatorParameter,
  running: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional()
    .describe("true for the lines with a trip on the service day"),
  sort: z.enum(LINE_SORTS).default("relevance"),
  limit: pageLimit(LINES_PAGE_DEFAULT, LINES_PAGE_MAX),
  cursor: cursorParameter,
});

export const lineQuery = z.object({ id: lineIdParameter });

export const lineProfileQuery = z.object({
  id: lineIdParameter,
  days: pageLimit(PROFILE_DAYS_DEFAULT, PROFILE_DAYS_MAX).describe(
    "Service days up to the one of at, that day included",
  ),
  hours: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true")
    .describe("true adds the figures per hour of the day"),
});

export const sectionFastestQuery = z
  .object({
    from: stationId.describe("Stop place the trains leave"),
    to: stationId.describe("Stop place they reach next"),
  })
  .refine(({ from, to }) => from !== to, { path: ["to"], message: "from and to must differ" });

/**
 * `GET /api/v1/lines`, `/api/v1/lines/{id}` (packages/schema/src/lines.ts), `/api/v1/lines/{id}/profile` and
 * `/api/v1/lines/{id}/trips` (packages/schema/src/line-runs.ts), `/api/v1/sections/fastest` (section-speed.ts).
 */
export function registerLineRoutes(
  app: Hono,
  http: BoardHttp,
  service: LinesService | undefined,
  runs: LineRunsService | undefined,
): void {
  app.get(LINES_PATH, (context) =>
    http.handle(context, {
      configured: service !== undefined,
      query: linesQuery,
      contract: LinesAnswer,
      cache: LINE_CACHE,
      read: async ({ category, cursor, limit, ...filter }, at) =>
        (await service?.list(at, { ...filter, categories: category }, cursor, limit)) ?? null,
    }),
  );
  app.get(LINE_PATH, (context) =>
    http.handle(context, {
      configured: service !== undefined,
      query: lineQuery,
      contract: LineDetail,
      cache: LINE_CACHE,
      read: async ({ id }, at) => (await service?.detail(at, id)) ?? null,
    }),
  );
  app.get(LINE_PROFILE_PATH, (context) =>
    http.handle(context, {
      configured: runs !== undefined,
      query: lineProfileQuery,
      contract: LineProfile,
      cache: PROFILE_CACHE,
      read: async ({ id, days, hours }, at) => (await runs?.profile(at, id, days, hours)) ?? null,
    }),
  );
  app.get(LINE_TRIPS_PATH, (context) =>
    http.handle(context, {
      configured: runs !== undefined,
      query: lineQuery,
      contract: LineTrips,
      read: async ({ id }, at) => (await runs?.trips(at, id)) ?? null,
    }),
  );
  app.get(SECTION_FASTEST_PATH, (context) =>
    http.handle(context, {
      configured: runs !== undefined,
      query: sectionFastestQuery,
      contract: SectionFastest,
      cache: PROFILE_CACHE,
      read: async ({ from, to }, at) => (await runs?.fastest(at, from, to)) ?? null,
    }),
  );
}

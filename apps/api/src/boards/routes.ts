import {
  PICKER_PAGE_DEFAULT,
  PICKER_PAGE_MAX,
  RUNNING_SORTS,
  RUNNING_TRAINS_PATH,
  RunningTrains,
  STATION_SORTS,
  STATIONS_PATH,
  StationsAnswer,
} from "@gerlines/schema/pickers";
import {
  BOARD_DIRECTIONS,
  BOARD_FROM_HOURS_MAX,
  BOARD_MINUTES_DEFAULT,
  BOARD_MINUTES_MAX,
  BOARD_PAGE_DEFAULT,
  BOARD_PAGE_MAX,
  STATION_BOARD_PATH,
  StationBoard,
} from "@gerlines/schema/station-board";
import type { Hono } from "hono";
import { z } from "zod";
import { categoriesParameter, landParameter, operatorParameter } from "../lines/routes.ts";
import { stationId } from "../signals/http.ts";
import {
  type BoardHttp,
  cursorParameter,
  pageLimit,
  RefusedRequestError,
  textParameter,
} from "./http.ts";
import type { PickerService } from "./pickers.ts";
import type { BoardService } from "./service.ts";

export const stationBoardQuery = z.object({
  id: stationId,
  direction: z
    .enum(BOARD_DIRECTIONS)
    .default("departures")
    .describe("Trains that leave the station, or trains that reach it"),
  from: z.iso
    .datetime({ offset: true })
    .optional()
    .describe(
      `Start of the window, at most ${BOARD_FROM_HOURS_MAX} hours from at; at when left out. The rows stay as known at at`,
    ),
  minutes: z
    .string()
    .regex(/^\d{1,4}$/, `minutes from at, 1 to ${BOARD_MINUTES_MAX}`)
    .transform(Number)
    .pipe(z.int().min(1).max(BOARD_MINUTES_MAX))
    .default(BOARD_MINUTES_DEFAULT)
    .describe("Length of the window, in minutes"),
  limit: pageLimit(BOARD_PAGE_DEFAULT, BOARD_PAGE_MAX).describe("Most rows in the answer"),
  cursor: cursorParameter.describe("nextCursor of the answer before, with the same at and from"),
});

const PICKER_QUERY_MAX = 80;
const STATIONS_CACHE = "public, max-age=300";

export const runningTrainsQuery = z.object({
  q: textParameter(PICKER_QUERY_MAX).describe("Train, number, line, first or last stop"),
  category: categoriesParameter,
  operator: operatorParameter,
  sort: z.enum(RUNNING_SORTS).default("category"),
  limit: pageLimit(PICKER_PAGE_DEFAULT, PICKER_PAGE_MAX),
  cursor: cursorParameter,
});

export const stationsQuery = z.object({
  q: textParameter(PICKER_QUERY_MAX).describe("Start of the words of a station name"),
  land: landParameter,
  sort: z.enum(STATION_SORTS).default("size"),
  limit: pageLimit(PICKER_PAGE_DEFAULT, PICKER_PAGE_MAX),
  cursor: cursorParameter,
});

/**
 * `GET /api/v1/trains/running` and `/api/v1/stations` (packages/schema/src/pickers.ts), registered before the routes
 * that take an id in the same place.
 */
export function registerPickerRoutes(
  app: Hono,
  http: BoardHttp,
  service: PickerService | undefined,
): void {
  app.get(RUNNING_TRAINS_PATH, (context) =>
    http.handle(context, {
      configured: service !== undefined,
      query: runningTrainsQuery,
      contract: RunningTrains,
      ...(service ? { holdsMinute: (at: number) => service.holdsMinute(at) } : {}),
      read: async ({ category, cursor, limit, ...filter }, at) =>
        (await service?.running(at, { ...filter, categories: category }, cursor, limit)) ?? null,
    }),
  );
  app.get(STATIONS_PATH, (context) =>
    http.handle(context, {
      configured: service !== undefined,
      query: stationsQuery,
      contract: StationsAnswer,
      cache: STATIONS_CACHE,
      read: async ({ cursor, limit, ...filter }, at) =>
        (await service?.stations(at, filter, cursor, limit)) ?? null,
    }),
  );
}

function windowStart(from: string, at: number): number {
  const start = Date.parse(from);
  if (Math.abs(start - at) > BOARD_FROM_HOURS_MAX * 3_600_000) {
    throw new RefusedRequestError("from", `at most ${BOARD_FROM_HOURS_MAX} hours from at`);
  }
  return start;
}

/** `GET /api/v1/stations/{id}/board` (packages/schema/src/station-board.ts). */
export function registerBoardRoutes(
  app: Hono,
  http: BoardHttp,
  service: Pick<BoardService, "board"> | undefined,
): void {
  app.get(STATION_BOARD_PATH, (context) =>
    http.handle(context, {
      configured: service !== undefined,
      query: stationBoardQuery,
      contract: StationBoard,
      read: async ({ id, direction, from, minutes, limit, cursor }, at) =>
        (await service?.board({
          ...(from === undefined ? {} : { from: windowStart(from, at) }),
          stationId: id,
          at,
          direction,
          minutes,
          limit,
          cursor: cursor ?? null,
        })) ?? null,
    }),
  );
}

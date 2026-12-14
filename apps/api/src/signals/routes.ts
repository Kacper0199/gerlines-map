import {
  AreaWarnings,
  STATION_FACILITIES_PATH,
  STATION_NOTICES_PATH,
  STATION_WARNINGS_PATH,
  StationFacilities,
  StationNotices,
  StationWarnings,
  TRAIN_NOTICES_PATH,
  TrainNotices,
  WARNINGS_PATH,
} from "@gerlines/schema/signals";
import type { Hono } from "hono";
import { z } from "zod";
import { readAt, type SignalRouteBase, signalHttp, stationId } from "./http.ts";
import {
  AREA_GEOMETRY_MAX,
  NOTICE_AHEAD_DEFAULT_MINUTES,
  NOTICE_AHEAD_MAX_MINUTES,
  type SignalsService,
} from "./service.ts";

const minutes = z
  .string()
  .regex(/^\d{1,3}$/)
  .transform(Number)
  .pipe(z.int().min(1).max(NOTICE_AHEAD_MAX_MINUTES))
  .optional();

const LANDS = [
  "DE-BB",
  "DE-BE",
  "DE-BW",
  "DE-BY",
  "DE-HB",
  "DE-HE",
  "DE-HH",
  "DE-MV",
  "DE-NI",
  "DE-NW",
  "DE-RP",
  "DE-SH",
  "DE-SL",
  "DE-SN",
  "DE-ST",
  "DE-TH",
] as const;

const land = z
  .string()
  .transform((value) => value.toUpperCase())
  .pipe(z.enum(LANDS, { message: "one of the 16 Land codes, such as DE-NW" }))
  .optional();

const DECIMAL = /^-?\d{1,3}(\.\d{1,10})?$/;

const bbox = z
  .string()
  .refine((value) => value.split(",").every((part) => DECIMAL.test(part)), {
    message: "four decimal numbers west,south,east,north",
  })
  .transform((value) => value.split(",").map(Number))
  .pipe(
    z
      .tuple([
        z.number().min(-180).max(180),
        z.number().min(-90).max(90),
        z.number().min(-180).max(180),
        z.number().min(-90).max(90),
      ])
      .refine(([west, south, east, north]) => west < east && south < north, {
        message: "west,south,east,north with west below east and south below north",
      }),
  )
  .optional();

const flag = z.enum(["true", "false"]).optional();

export interface SignalRouteDependencies extends SignalRouteBase {
  readonly service: SignalsService | undefined;
}

/**
 * `GET /api/v1/stations/{id}/warnings`, `/api/v1/warnings`, `/api/v1/stations/{id}/notices`,
 * `/api/v1/trains/{id}/notices` and `/api/v1/stations/{id}/facilities`: official warnings, notices and lift states
 * as known at `at` (default now), each with its sources and coverage (packages/schema/src/signals.ts). Read only,
 * 60 requests a minute per client, at most four reads at once in the process (503 signals_unavailable with
 * Retry-After past them), 503 not_configured without a database, every answer checked against its contract.
 */
export function registerSignalRoutes(app: Hono, deps: SignalRouteDependencies): void {
  const { service } = deps;
  const http = signalHttp(deps);

  app.get(STATION_WARNINGS_PATH, async (context) => {
    const over = http.limited(context);
    if (over) return over;
    if (!service) return http.notConfigured(context);
    const id = stationId.safeParse(context.req.param("id"));
    if (!id.success) return http.invalid(context, [{ path: "id", message: "a station UUID" }]);
    const at = readAt(context.req.query("at"), http.now());
    if (Array.isArray(at)) return http.invalid(context, at);
    return http.answer(context, () => service.stationWarnings(id.data, at), StationWarnings);
  });

  app.get(WARNINGS_PATH, async (context) => {
    const over = http.limited(context);
    if (over) return over;
    if (!service) return http.notConfigured(context);
    const query = z
      .object({ land, bbox, geometry: flag, at: z.string().optional() })
      .safeParse(context.req.query());
    if (!query.success) {
      return http.invalid(
        context,
        query.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      );
    }
    const { data } = query;
    if (data.land === undefined && data.bbox === undefined) {
      return http.invalid(context, [{ path: "land", message: "give land, bbox or both" }]);
    }
    const at = readAt(data.at, http.now());
    if (Array.isArray(at)) return http.invalid(context, at);
    const geometry = data.geometry === "true";
    const bboxValue = data.bbox ? ([...data.bbox] as [number, number, number, number]) : null;
    return http.answer(
      context,
      () => service.areaWarnings(at, data.land ?? null, bboxValue, geometry),
      AreaWarnings,
      (answer) =>
        geometry && answer.size.truncated
          ? [
              {
                path: "geometry",
                message: `geometry is given for at most ${AREA_GEOMETRY_MAX} areas, this answer has ${answer.size.total}: narrow the bbox`,
              },
            ]
          : null,
    );
  });

  app.get(STATION_NOTICES_PATH, async (context) => {
    const over = http.limited(context);
    if (over) return over;
    if (!service) return http.notConfigured(context);
    const id = stationId.safeParse(context.req.param("id"));
    if (!id.success) return http.invalid(context, [{ path: "id", message: "a station UUID" }]);
    const ahead = minutes.safeParse(context.req.query("minutes"));
    if (!ahead.success) {
      return http.invalid(context, [
        { path: "minutes", message: `minutes ahead of at, 1 to ${NOTICE_AHEAD_MAX_MINUTES}` },
      ]);
    }
    const at = readAt(context.req.query("at"), http.now());
    if (Array.isArray(at)) return http.invalid(context, at);
    return http.answer(
      context,
      () => service.stationNotices(id.data, at, ahead.data ?? NOTICE_AHEAD_DEFAULT_MINUTES),
      StationNotices,
    );
  });

  app.get(TRAIN_NOTICES_PATH, async (context) => {
    const over = http.limited(context);
    if (over) return over;
    if (!service) return http.notConfigured(context);
    const id = stationId.safeParse(context.req.param("id"));
    if (!id.success)
      return http.invalid(context, [{ path: "id", message: "a trip instance UUID" }]);
    const at = readAt(context.req.query("at"), http.now());
    if (Array.isArray(at)) return http.invalid(context, at);
    return http.answer(context, () => service.trainNotices(id.data, at), TrainNotices);
  });

  app.get(STATION_FACILITIES_PATH, async (context) => {
    const over = http.limited(context);
    if (over) return over;
    if (!service) return http.notConfigured(context);
    const id = stationId.safeParse(context.req.param("id"));
    if (!id.success) return http.invalid(context, [{ path: "id", message: "a station UUID" }]);
    const at = readAt(context.req.query("at"), http.now());
    if (Array.isArray(at)) return http.invalid(context, at);
    return http.answer(context, () => service.stationFacilities(id.data, at), StationFacilities);
  });
}

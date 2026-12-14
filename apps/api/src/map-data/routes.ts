import {
  MAP_STATIONS_PATH,
  MAP_WARNINGS_PATH,
  MAP_WEATHER_PATH,
  MAP_WORKS_PATH,
  MapStations,
  MapWarnings,
  MapWeather,
  MapWorks,
  STATION_TIERS,
} from "@gerlines/schema/map-data";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { readAt, type SignalRouteBase, signalHttp } from "../signals/http.ts";
import { READ_WAIT_MS, readGate } from "../stats/reads.ts";
import type { MapDataService } from "./service.ts";
import type { WorksService } from "./works.ts";

/** The tiers change with a timetable version, once a week. */
export const STATIONS_CACHE = "public, max-age=3600, stale-while-revalidate=86400";
const READS_AT_ONCE = 4;
/** The four station tiers of a first view fill the shared gate, so the works read has one of its own. */
const WORKS_READS_AT_ONCE = 2;

const tierOf = z.string().regex(/^\d$/).transform(Number).pipe(z.literal(STATION_TIERS));

export interface MapDataRouteDependencies extends Omit<SignalRouteBase, "reads"> {
  readonly service: Pick<MapDataService, "stations" | "warnings" | "weather"> | undefined;
  readonly works?: Pick<WorksService, "works"> | undefined;
}

/**
 * `GET /api/v1/map/stations/{tier}`, `/api/v1/map/warnings`, `/api/v1/map/weather` and
 * `/api/v1/map/works`: what the map layers draw for
 * the whole country, each for the instant `at` (default now). Read only, 60 requests a minute per client together
 * with the signal routes' own limiter, four reads at once, every answer checked against its contract.
 */
export function registerMapDataRoutes(app: Hono, deps: MapDataRouteDependencies): void {
  const { service, works } = deps;
  const http = signalHttp({ ...deps, reads: readGate(READS_AT_ONCE, { waitMs: READ_WAIT_MS }) });
  const worksHttp = signalHttp({
    ...deps,
    reads: readGate(WORKS_READS_AT_ONCE, { waitMs: READ_WAIT_MS }),
  });

  const at = (context: Context) => readAt(context.req.query("at"), http.now());

  app.get(MAP_STATIONS_PATH, async (context) => {
    const over = http.limited(context);
    if (over) return over;
    if (!service) return http.notConfigured(context);
    const tier = tierOf.safeParse(context.req.param("tier"));
    if (!tier.success) return http.invalid(context, [{ path: "tier", message: "1, 2, 3 or 4" }]);
    const instant = at(context);
    if (Array.isArray(instant)) return http.invalid(context, instant);
    const answer = await http.answer(
      context,
      () => service.stations(tier.data, instant),
      MapStations,
    );
    if (answer.status === 200) answer.headers.set("Cache-Control", STATIONS_CACHE);
    return answer;
  });

  app.get(MAP_WARNINGS_PATH, async (context) => {
    const over = http.limited(context);
    if (over) return over;
    if (!service) return http.notConfigured(context);
    const instant = at(context);
    if (Array.isArray(instant)) return http.invalid(context, instant);
    return http.answer(context, () => service.warnings(instant), MapWarnings);
  });

  app.get(MAP_WEATHER_PATH, async (context) => {
    const over = http.limited(context);
    if (over) return over;
    if (!service) return http.notConfigured(context);
    const instant = at(context);
    if (Array.isArray(instant)) return http.invalid(context, instant);
    return http.answer(context, () => service.weather(instant), MapWeather);
  });

  app.get(MAP_WORKS_PATH, async (context) => {
    const over = http.limited(context);
    if (over) return over;
    if (!works) return http.notConfigured(context);
    const instant = at(context);
    if (Array.isArray(instant)) return http.invalid(context, instant);
    return worksHttp.answer(context, () => works.works(instant), MapWorks);
  });
}

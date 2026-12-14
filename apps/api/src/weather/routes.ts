import {
  FORECAST_HOURS_DEFAULT,
  FORECAST_HOURS_MAX,
  STATION_FORECAST_PATH,
  STATION_WEATHER_PATH,
  StationForecast,
  StationWeather,
} from "@gerlines/schema/signals";
import type { Hono } from "hono";
import { z } from "zod";
import {
  type Issues,
  readAt,
  type SignalRouteBase,
  signalHttp,
  stationId,
} from "../signals/http.ts";
import type { SignalsService } from "../signals/service.ts";
import { stationForecast } from "./forecast.ts";
import type { MosmixClient } from "./mosmix-client.ts";
import { stationWeather } from "./service.ts";

const HOUR_MS = 3_600_000;
const instant = z.iso.datetime({ offset: true });

/** The DWD hour asked: a whole hour at or before `at`, else the last whole hour at or before `at`. */
export function readHour(text: string | undefined, at: Date): Date | Issues {
  if (text === undefined) return new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS);
  const parsed = instant.safeParse(text);
  const value = parsed.success ? Date.parse(parsed.data) : Number.NaN;
  if (Number.isNaN(value) || value % HOUR_MS !== 0) {
    return [
      {
        path: "hour",
        message: "a whole hour in ISO 8601, the end of the DWD hour, such as 2026-11-10T12:00:00Z",
      },
    ];
  }
  if (value > at.getTime()) return [{ path: "hour", message: "an hour at or before at" }];
  return new Date(value);
}

/** How many forecast hours: 1 to 240, default 48. */
export function readHours(text: string | undefined): number | Issues {
  if (text === undefined) return FORECAST_HOURS_DEFAULT;
  const value = /^\d{1,3}$/.test(text) ? Number(text) : Number.NaN;
  if (!(value >= 1 && value <= FORECAST_HOURS_MAX)) {
    return [{ path: "hours", message: `a whole number of hours from 1 to ${FORECAST_HOURS_MAX}` }];
  }
  return value;
}

export interface WeatherRouteDependencies extends SignalRouteBase {
  readonly service: SignalsService | undefined;
  readonly mosmix?: Pick<MosmixClient, "read"> | undefined;
}

/**
 * `GET /api/v1/stations/{id}/weather?hour=&at=`: temperature, precipitation, gusts and snow depth of one DWD hour
 * (`hour`, the end of the hour in UTC; default the last whole hour at or before `at`) at the station's band or
 * nearest DWD site, as known at `at` (without `at`: every file held), each with its status, site, role, distance and height difference. A value
 * that is not a plain DWD value (missing, not measured, suspect, no reference) carries no number.
 */
export function registerWeatherRoutes(app: Hono, deps: WeatherRouteDependencies): void {
  const { service, mosmix } = deps;
  const http = signalHttp(deps);
  app.get(STATION_WEATHER_PATH, async (context) => {
    const over = http.limited(context);
    if (over) return over;
    if (!service) return http.notConfigured(context);
    const id = stationId.safeParse(context.req.param("id"));
    if (!id.success) return http.invalid(context, [{ path: "id", message: "a station UUID" }]);
    const at = readAt(context.req.query("at"), http.now());
    if (Array.isArray(at)) return http.invalid(context, at);
    const hour = readHour(context.req.query("hour"), at);
    if (Array.isArray(hour)) return http.invalid(context, hour);
    const knownBy = context.req.query("at") === undefined ? null : at;
    return http.answer(
      context,
      () => stationWeather(service.store, id.data, hour, at, knownBy),
      StationWeather,
    );
  });

  /**
   * `GET /api/v1/stations/{id}/weather/forecast?hours=`: DWD's MOSMIX_L forecast at the station's point (the band or
   * nearest MOSMIX point within 30 km), from the first step at or after now, as of the run's issue time. The file is read from DWD
   * on request and held until a newer run can exist; no database slot is held while DWD answers. The 30 requests a
   * minute to DWD are shared by every client of the process, so one client walking through station ids can use them
   * up for a minute (then `unavailable` for points not held, `stale` for due ones); the per-client limit does not
   * prevent it (accepted: each point is asked at most every 15 minutes once held).
   */
  app.get(STATION_FORECAST_PATH, async (context) => {
    const over = http.limited(context);
    if (over) return over;
    if (!service || !mosmix) return http.notConfigured(context);
    const id = stationId.safeParse(context.req.param("id"));
    if (!id.success) return http.invalid(context, [{ path: "id", message: "a station UUID" }]);
    const hours = readHours(context.req.query("hours"));
    if (Array.isArray(hours)) return http.invalid(context, hours);
    const store = {
      station: (station: string) => http.gated(() => service.store.station(station)),
      stationPlace: (station: string) => http.gated(() => service.store.stationPlace(station)),
    };
    return http.answerOpen(
      context,
      () => stationForecast(store, mosmix, id.data, hours, new Date(http.now())),
      StationForecast,
    );
  });
}

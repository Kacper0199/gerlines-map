import {
  FORECAST_MODELS_PATH,
  ForecastModels,
  TRACK_RECORD_PATH,
  TrackRecord,
  WEATHER_DELAY_PATH,
  WeatherDelay,
} from "@gerlines/schema/forecasts";
import {
  DISRUPTION_DURATION_PATH,
  DisruptionDuration,
  NETWORK_OUTLOOK_PATH,
  NetworkOutlook,
  OUTLOOK_GROUPS,
  PUNCTUALITY_LINES_PATH,
  PUNCTUALITY_OUTLOOK_PATH,
  PunctualityLines,
  PunctualityOutlook,
  STATION_SIZES,
  TRANSFER_SUCCESS_PATH,
  TransferSuccess,
} from "@gerlines/schema/outlooks";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { type ClientSource, clientKeyOf, refuseOverLimit } from "../client-limit.ts";
import { monotonicNow } from "../monotonic.ts";
import { fixedWindowLimiter, type RateLimiter } from "../search/rate-limit.ts";
import { readAt } from "../signals/http.ts";
import { throttledLog } from "../throttled-log.ts";
import type { ThirdTrainScope, TransferQuestion } from "./outlooks.ts";
import type { ForecastService } from "./service.ts";

const At = z.iso.datetime({ offset: true });
const Eva = z.string().regex(/^[0-9]{1,9}$/);
const LineKey = z.string().min(1).max(80);
const TransferQuery = z
  .strictObject({
    planned: z.string().regex(/^[0-9]{1,3}$/),
    from: z.enum(OUTLOOK_GROUPS),
    to: z.enum(OUTLOOK_GROUPS),
    size: z.enum(STATION_SIZES).optional(),
    station: Eva.optional(),
    stop: z.string().min(1).max(120).optional(),
  })
  .refine(
    ({ size, station, stop }) =>
      [size, station, stop].filter((of) => of !== undefined).length === 1,
  );

/**
 * The instant of `at`: null without the parameter, undefined when it is not an ISO instant with an offset or lies
 * outside 2000 to seven days ahead of `now` (`readAt`, the rule of every other route).
 */
export function instantOf(value: string | undefined, now: number): Date | null | undefined {
  if (value === undefined) return null;
  if (!At.safeParse(value).success) return undefined;
  const at = readAt(value, now);
  return Array.isArray(at) ? undefined : at;
}

/** The EVA number of the station a timetable stop id belongs to, null when it is not known. */
export type EvaOfStop = (stopId: string) => number | null;

/**
 * The question of a transfer request: null when it asks none, undefined when it is malformed, `unknown_stop` when its
 * stop id leads to no EVA number (the table would otherwise read it as a small station).
 */
export function transferQuestionOf(
  query: Record<string, string>,
  evaOfStop: EvaOfStop = () => null,
): TransferQuestion | null | undefined | "unknown_stop" {
  if (Object.keys(query).length === 0) return null;
  const parsed = TransferQuery.safeParse(query);
  if (!parsed.success) return undefined;
  const { planned, from, to, size, station, stop } = parsed.data;
  const eva = stop === undefined ? station : evaOfStop(stop);
  if (eva === null) return "unknown_stop";
  return {
    planned: Number(planned),
    from,
    to,
    size: size ?? null,
    station: eva === undefined ? null : Number(eva),
  };
}

const DurationQuery = z
  .strictObject({ third_train: z.literal("other_stations").optional(), station: Eva.optional() })
  .refine((query) => query.third_train === undefined || query.station === undefined);

/** The scope a duration request names for the third train's reading; undefined when it is malformed. */
export function thirdTrainScopeOf(query: Record<string, string>): ThirdTrainScope | undefined {
  const parsed = DurationQuery.safeParse(query);
  if (!parsed.success) return undefined;
  if (parsed.data.station !== undefined) return Number(parsed.data.station);
  return parsed.data.third_train ?? null;
}

/** Forecast requests one client may make a minute, as many as the statistics routes allow. */
export const FORECASTS_RATE_LIMIT = 60;
export const FORECASTS_CACHE = "public, max-age=300";
export const FORECASTS_UNAVAILABLE_CACHE = "public, max-age=30";

export interface ForecastRouteDependencies extends ClientSource {
  readonly service: ForecastService;
  readonly evaOfStop?: EvaOfStop | undefined;
  readonly logger: { error(line: string): void };
  readonly now?: () => number;
  readonly elapsed?: () => number;
  readonly limiter?: RateLimiter;
}

/**
 * `GET /api/v1/weather-delay` and `GET /api/v1/forecasts/track-record` (packages/schema/src/forecasts.ts). Read
 * only, from the model registry and the served artefact folder; 60 requests a minute per client; every answer is
 * checked against its contract before it leaves. The weather route answers 503 not_configured without
 * `FORECAST_ARTEFACTS_DIR`; the track record needs no folder.
 */
export function registerForecastRoutes(app: Hono, deps: ForecastRouteDependencies): void {
  const {
    service,
    logger,
    now = Date.now,
    elapsed = monotonicNow,
    trustedProxies,
    peerAddress,
  } = deps;
  const limiter =
    deps.limiter ??
    fixedWindowLimiter({ limit: FORECASTS_RATE_LIMIT, windowMs: 60_000, now: elapsed });
  const clientKey = clientKeyOf({ trustedProxies, peerAddress });
  const log = throttledLog((line) => logger.error(line), elapsed);
  const nameOf = (error: unknown) => (error instanceof Error ? error.name : "Error");

  const refuse = (context: Context, status: 400 | 404 | 500 | 503, error: string) => {
    context.header("Cache-Control", "no-store");
    return context.json({ error }, status);
  };
  const send = (context: Context, body: object, contract: { parse(value: unknown): unknown }) => {
    try {
      contract.parse(body);
    } catch (error) {
      log(`forecast answer broke its contract: ${nameOf(error)}`);
      return refuse(context, 500, "internal_error");
    }
    const available = !("available" in body) || body.available === true;
    context.header("Cache-Control", available ? FORECASTS_CACHE : FORECASTS_UNAVAILABLE_CACHE);
    return context.json(body);
  };

  app.get(WEATHER_DELAY_PATH, async (context) => {
    const over = refuseOverLimit(context, limiter, clientKey(context));
    if (over) return over;
    if (!service.configured) return refuse(context, 503, "not_configured");
    let body: WeatherDelay | null;
    try {
      body = await service.weatherDelay();
    } catch (error) {
      log(`weather-delay request failed: ${nameOf(error)}`);
      return refuse(context, 503, "forecasts_unavailable");
    }
    if (body === null) return refuse(context, 503, "not_configured");
    return send(context, body, WeatherDelay);
  });

  const outlook = (
    path: string,
    contract: { parse(value: unknown): unknown },
    answer: (context: Context) => Promise<object | { refused: 400 | 404; error: string }>,
  ) => {
    app.get(path, async (context) => {
      const over = refuseOverLimit(context, limiter, clientKey(context));
      if (over) return over;
      if (!service.outlooks.configured) return refuse(context, 503, "not_configured");
      let body: object | { refused: 400 | 404; error: string };
      try {
        body = await answer(context);
      } catch (error) {
        log(`${path} request failed: ${nameOf(error)}`);
        return refuse(context, 503, "forecasts_unavailable");
      }
      if ("refused" in body) return refuse(context, body.refused, body.error);
      return send(context, body, contract);
    });
  };

  outlook(NETWORK_OUTLOOK_PATH, NetworkOutlook, async (context) => {
    const at = instantOf(context.req.query("at"), now());
    if (at === undefined) return { refused: 400, error: "invalid_at" };
    return service.outlooks.network(at, new Date(now()));
  });

  outlook(PUNCTUALITY_LINES_PATH, PunctualityLines, () => service.outlooks.punctualityLines());

  outlook(PUNCTUALITY_OUTLOOK_PATH, PunctualityOutlook, async (context) => {
    const station = Eva.safeParse(context.req.query("station"));
    const line = LineKey.safeParse(context.req.query("line"));
    if (station.success === line.success) return { refused: 400, error: "invalid_query" };
    const answer = station.success
      ? await service.outlooks.punctuality("station", String(Number(station.data)))
      : await service.outlooks.punctuality("line", line.data ?? "");
    return answer === "unknown" ? { refused: 404, error: "unknown_entity" } : answer;
  });

  outlook(TRANSFER_SUCCESS_PATH, TransferSuccess, async (context) => {
    const question = transferQuestionOf(context.req.query(), deps.evaOfStop);
    if (question === undefined) return { refused: 400, error: "invalid_query" };
    if (question === "unknown_stop") return { refused: 404, error: "unknown_stop" };
    return service.outlooks.transfer(question);
  });

  outlook(DISRUPTION_DURATION_PATH, DisruptionDuration, async (context) => {
    const scope = thirdTrainScopeOf(context.req.query());
    if (scope === undefined) return { refused: 400, error: "invalid_query" };
    return service.outlooks.durations(scope);
  });

  app.get(FORECAST_MODELS_PATH, (context) => {
    const over = refuseOverLimit(context, limiter, clientKey(context));
    if (over) return over;
    return send(context, service.models(), ForecastModels);
  });

  app.get(TRACK_RECORD_PATH, (context) => {
    const over = refuseOverLimit(context, limiter, clientKey(context));
    if (over) return over;
    const body = service.trackRecord();
    if (body === null) return refuse(context, 503, "not_available");
    return send(context, body, TrackRecord);
  });
}

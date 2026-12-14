import type { TrainDetail, TrainForecast, TrainPhoto, VehicleIdentity } from "@gerlines/schema";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { type ClientSource, clientKeyOf, refuseOverLimit } from "../client-limit.ts";
import { errorName } from "../errors.ts";
import {
  BOARD_NEW_DAY_RATE_LIMIT,
  LIVE_KEY_RATE_LIMIT,
  TRAIN_DETAIL_RATE_LIMIT,
} from "../limits.ts";
import { monotonicNow } from "../monotonic.ts";
import { fixedWindowLimiter, type RateLimiter } from "../search/rate-limit.ts";
import { NoTimetableError } from "../search/timetable-source.ts";
import { type ReadGate, readGate } from "../stats/reads.ts";
import { composeDetail, etagOf, matchesEtag } from "./compose.ts";
import { LiveStoreUnavailableError, type TrainDetailReader } from "./reader.ts";
import type { RecordedTrainReader } from "./recorded.ts";

export { LIVE_KEY_RATE_LIMIT, TRAIN_DETAIL_RATE_LIMIT } from "../limits.ts";

export const TRAIN_DETAIL_PATH = "/api/v1/trains/:id";
export const LIVE_KEY_PATH = "/api/v1/live/keys/:key";

const DETAIL_CACHE = "public, max-age=5";
/** A recorded detail of a past instant changes only when history is replayed again. */
const RECORDED_CACHE = "public, max-age=60";
/** An answer without the vehicle yet is asked for again before the 5 s are over. */
const PENDING_CACHE = "no-store";
const cacheOf = (detail: TrainDetail) =>
  detail.vehiclePending === true ? PENDING_CACHE : DETAIL_CACHE;
const KEY_CACHE = "public, max-age=3600";
const RETRY_AFTER_S = 5;
const MAX_FRAME_KEY = 0xffff_ffff;
const RATE_WINDOW_MS = 60_000;
/** Vehicle identity reads (two vehicle database queries each) run at once in this process. */
export const IDENTITY_READS_MAX = 4;
/** Recorded details (about eight history queries each) built at once in this process; more answer busy. */
export const RECORDED_READS_MAX = 4;
/** A recorded instant may lie this far ahead of the server's now (clocks of browser and server differ a little). */
export const RECORDED_AHEAD_MS = 60_000;
/** How far back a recorded instant may lie: the seven days a playback reaches, and a day of slack. */
export const RECORDED_BEHIND_MS = 8 * 86_400_000;
const DAY_MS = 86_400_000;
const instant = z.iso.datetime({ offset: true });

/** The detail waits this long for the vehicle identity, then answers with `vehicle: null` and `vehiclePending`. */
export const IDENTITY_DEADLINE_MS = 150;

/** The detail waits this long for the photo of the identified series, then answers with `photo: null`. */
export const PHOTO_DEADLINE_MS = 150;

const tripInstanceId = z.uuid();
const frameKey = z
  .string()
  .regex(/^(0|[1-9]\d{0,9})$/)
  .transform(Number)
  .pipe(z.int().max(MAX_FRAME_KEY));

export interface TrainRouteDependencies extends ClientSource {
  readonly reader: TrainDetailReader | undefined;
  readonly logger: { error(line: string): void };
  readonly now?: () => number;
  readonly elapsed?: () => number;
  readonly identity?:
    | { identify(detail: TrainDetail, client?: string): Promise<VehicleIdentity | null> }
    | undefined;
  readonly identityDeadlineMs?: number;
  readonly photos?: { forSeries(seriesId: string): Promise<TrainPhoto | null> } | undefined;
  readonly photoDeadlineMs?: number;
  readonly predictions?: { forecast(detail: TrainDetail): TrainForecast | null } | undefined;
  readonly detailLimiter?: RateLimiter | undefined;
  readonly keyLimiter?: RateLimiter | undefined;
  readonly identityReads?: ReadGate | undefined;
  /** Details rebuilt from the recorded history for `?at=`; the query answers not_configured without it. */
  readonly recorded?: RecordedTrainReader | undefined;
  readonly recordedReads?: ReadGate | undefined;
  /** Whether the server holds the service day of an instant in memory; a day it does not is charged as a new day. */
  readonly recordedHoldsDay?: ((at: number) => boolean) | undefined;
  readonly recordedDayLimiter?: RateLimiter | undefined;
}

const LATE = Symbol("late");

async function withinDeadline<T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<typeof LATE>((resolve) => {
    timer = setTimeout(() => resolve(LATE), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** At most one "live store unavailable" line per this many ms; the rest are counted into the next. */
export const UNAVAILABLE_LOG_INTERVAL_MS = 10_000;

/** Logs the first line, then at most one line per interval with the number of lines it held back. */
export function throttledLog(
  logger: TrainRouteDependencies["logger"],
  now: () => number = monotonicNow,
  intervalMs = UNAVAILABLE_LOG_INTERVAL_MS,
): (line: string) => void {
  let lastAt = Number.NEGATIVE_INFINITY;
  let held = 0;
  return (line) => {
    const at = now();
    if (at - lastAt < intervalMs) {
      held += 1;
      return;
    }
    logger.error(held > 0 ? `${line} (${held} more since the last report)` : line);
    lastAt = at;
    held = 0;
  };
}

/** A live engine that has not confirmed for this long is treated as down. */
export const LIVE_SILENCE_MS = 30_000;

function silent(confirmed: string | null, now: number): boolean {
  const at = confirmed === null ? Number.NaN : Date.parse(confirmed);
  return Number.isNaN(at) || now - at > LIVE_SILENCE_MS;
}

function unavailable(
  context: Context,
  error: unknown,
  logger: TrainRouteDependencies["logger"],
  logUnavailable: (line: string) => void,
) {
  context.header("Cache-Control", "no-store");
  if (error instanceof LiveStoreUnavailableError) {
    logUnavailable(`live store unavailable: ${error.message}`);
    context.header("Retry-After", String(RETRY_AFTER_S));
    return context.json({ error: "live_unavailable" }, 503);
  }
  logger.error(`train detail failed: ${errorName(error)}`);
  return context.json({ error: "internal_error" }, 500);
}

function notConfigured(context: Context) {
  context.header("Cache-Control", "no-store");
  return context.json({ error: "not_configured" }, 503);
}

function invalid(context: Context, message: string) {
  context.header("Cache-Control", "no-store");
  return context.json({ error: "invalid_request", message }, 400);
}

function notFound(context: Context, cache = DETAIL_CACHE) {
  context.header("Cache-Control", cache);
  return context.json({ error: "not_found" }, 404);
}

function busy(context: Context) {
  context.header("Cache-Control", "no-store");
  context.header("Retry-After", String(RETRY_AFTER_S));
  return context.json({ error: "busy" }, 503);
}

/** `at` as epoch ms, or a message when it is no ISO 8601 instant from eight days back up to a minute after now. */
function recordedInstant(value: string, now: number): number | string {
  const parsed = instant.safeParse(value);
  const at = parsed.success ? Date.parse(parsed.data) : Number.NaN;
  if (Number.isNaN(at)) return "at must be an ISO 8601 instant with its offset.";
  if (at < now - RECORDED_BEHIND_MS || at > now + RECORDED_AHEAD_MS) {
    return "at must lie within the last eight days.";
  }
  return at;
}

/**
 * `GET /api/v1/trains/{id}`: the train detail the live engine keeps for a running or recent trip
 * instance (404 otherwise, 503 while the engine has not confirmed for 30 s), cached for 5 s with a strong ETag over the body. `GET
 * /api/v1/live/keys/{key}`: the trip instance a frame key stands for; cached for an hour, since a
 * frame key can name another instance after the live store is reset. Each client may ask 120
 * details and 120 keys a minute; at most four vehicle identity reads run at once, a detail past
 * them answers with `vehicle: null`.
 */
export function registerTrainRoutes(
  app: Hono,
  {
    reader,
    logger,
    now = Date.now,
    elapsed = monotonicNow,
    identity,
    identityDeadlineMs = IDENTITY_DEADLINE_MS,
    photos,
    photoDeadlineMs = PHOTO_DEADLINE_MS,
    predictions,
    detailLimiter = fixedWindowLimiter({
      limit: TRAIN_DETAIL_RATE_LIMIT,
      windowMs: RATE_WINDOW_MS,
      now: elapsed,
    }),
    keyLimiter = fixedWindowLimiter({
      limit: LIVE_KEY_RATE_LIMIT,
      windowMs: RATE_WINDOW_MS,
      now: elapsed,
    }),
    identityReads = readGate(IDENTITY_READS_MAX),
    recorded,
    recordedReads = readGate(RECORDED_READS_MAX),
    recordedHoldsDay = () => true,
    recordedDayLimiter = fixedWindowLimiter({
      limit: BOARD_NEW_DAY_RATE_LIMIT,
      windowMs: RATE_WINDOW_MS,
      now: elapsed,
    }),
    trustedProxies,
    peerAddress,
  }: TrainRouteDependencies,
): void {
  const clientKey = clientKeyOf({ trustedProxies, peerAddress });
  const logUnavailable = throttledLog(logger, elapsed);
  const logIdentity = throttledLog(logger, elapsed);
  const logPhoto = throttledLog(logger, elapsed);
  const logForecast = throttledLog(logger, elapsed);
  const withForecast = (detail: TrainDetail): TrainDetail => {
    if (!predictions) return { ...detail, forecast: detail.forecast ?? null };
    try {
      return { ...detail, forecast: predictions.forecast(detail) };
    } catch (error) {
      logForecast(`forecast failed: ${errorName(error)}`);
      return { ...detail, forecast: null };
    }
  };
  const withPhoto = async (detail: TrainDetail): Promise<TrainDetail> => {
    if (!photos || detail.vehicle === null || detail.photo !== null) return detail;
    try {
      const photo = await withinDeadline(
        photos.forSeries(detail.vehicle.seriesId),
        photoDeadlineMs,
      );
      if (photo === LATE) {
        logPhoto(`vehicle photo took longer than ${photoDeadlineMs} ms`);
        return detail;
      }
      return { ...detail, photo };
    } catch (error) {
      logPhoto(`vehicle photo failed: ${errorName(error)}`);
      return detail;
    }
  };
  const withVehicle = async (detail: TrainDetail, client: string): Promise<TrainDetail> => {
    if (!identity || detail.vehicle !== null) return detail;
    const pending = { ...detail, vehiclePending: true };
    if (!identityReads.tryEnter()) {
      logIdentity(`vehicle identity skipped: ${identityReads.inFlight()} reads in flight`);
      return pending;
    }
    const leave = () => identityReads.leave();
    const work = Promise.resolve().then(() => identity.identify(detail, client));
    work.then(leave, leave);
    try {
      const vehicle = await withinDeadline(work, identityDeadlineMs);
      if (vehicle === LATE) {
        logIdentity(`vehicle identity took longer than ${identityDeadlineMs} ms`);
        return pending;
      }
      return { ...detail, vehicle };
    } catch (error) {
      logIdentity(`vehicle identity failed: ${errorName(error)}`);
      return pending;
    }
  };
  const served = (context: Context, body: string, cache: string) => {
    const etag = etagOf(body);
    context.header("ETag", etag);
    context.header("Cache-Control", cache);
    if (matchesEtag(context.req.header("If-None-Match"), etag)) return context.body(null, 304);
    context.header("Content-Type", "application/json; charset=utf-8");
    return context.body(body);
  };
  /** The refusal of a recorded read before it starts, else its instant. */
  const recordedRefusal = (context: Context, atText: string, client: string) => {
    const at = recordedInstant(atText, now());
    if (typeof at === "string") return invalid(context, at);
    if (!recorded) return notConfigured(context);
    const held = recordedHoldsDay(at) && recordedHoldsDay(at - DAY_MS);
    return (held ? null : refuseOverLimit(context, recordedDayLimiter, client)) ?? at;
  };
  const recordedDetailOf = (id: string, at: number) =>
    (recorded?.detail(id, at) ?? Promise.resolve(null)).catch((error: unknown) => {
      if (error instanceof NoTimetableError) return null;
      throw error;
    });
  const recordedAnswer = async (context: Context, id: string, atText: string, client: string) => {
    const at = recordedRefusal(context, atText, client);
    if (typeof at !== "number") return at;
    if (!(await recordedReads.enter(1, { client }))) return busy(context);
    let body: string;
    let cache: string;
    try {
      const detail = await recordedDetailOf(id, at);
      if (detail === null) return notFound(context, RECORDED_CACHE);
      const identified = await withVehicle(detail, client);
      cache = identified.vehiclePending === true ? PENDING_CACHE : RECORDED_CACHE;
      body = JSON.stringify(withForecast(await withPhoto(identified)));
    } catch (error) {
      return unavailable(context, error, logger, logUnavailable);
    } finally {
      recordedReads.leave();
    }
    return served(context, body, cache);
  };
  app.get(TRAIN_DETAIL_PATH, async (context) => {
    const client = clientKey(context);
    const refused = refuseOverLimit(context, detailLimiter, client);
    if (refused) return refused;
    const id = tripInstanceId.safeParse(context.req.param("id").toLowerCase());
    if (!id.success) return invalid(context, "The train id must be a UUID.");
    const atText = context.req.query("at");
    if (atText !== undefined) return recordedAnswer(context, id.data, atText, client);
    if (!reader) return notConfigured(context);
    let body: string;
    let cache: string;
    try {
      const snapshot = await reader.train(id.data);
      const detail = composeDetail(snapshot);
      if (detail === null) return notFound(context);
      if (silent(snapshot.confirmed, now())) {
        throw new LiveStoreUnavailableError(`live engine silent since ${snapshot.confirmed}`);
      }
      const identified = await withVehicle(detail, client);
      cache = cacheOf(identified);
      body = JSON.stringify(withForecast(await withPhoto(identified)));
    } catch (error) {
      return unavailable(context, error, logger, logUnavailable);
    }
    return served(context, body, cache);
  });

  app.get(LIVE_KEY_PATH, async (context) => {
    const refused = refuseOverLimit(context, keyLimiter, clientKey(context));
    if (refused) return refused;
    const key = frameKey.safeParse(context.req.param("key"));
    if (!key.success) return invalid(context, "The key must be an integer from 0 to 4294967295.");
    if (!reader) return notConfigured(context);
    let stored: string | null;
    try {
      stored = await reader.instanceOfKey(key.data);
    } catch (error) {
      return unavailable(context, error, logger, logUnavailable);
    }
    const id = tripInstanceId.safeParse(stored);
    if (!id.success) return notFound(context);
    context.header("Cache-Control", KEY_CACHE);
    return context.json({ tripInstanceId: id.data });
  });
}

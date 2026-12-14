import type { Context } from "hono";
import { z } from "zod";
import {
  type ClientSource,
  classedLimiter,
  clientKeyOf,
  refuseOverLimit,
} from "../client-limit.ts";
import {
  BOARD_NEW_DAY_RATE_LIMIT,
  BOARD_NEW_MINUTE_RATE_LIMIT,
  BOARD_RATE_LIMIT,
} from "../limits.ts";
import { monotonicNow } from "../monotonic.ts";
import { fixedWindowLimiter, type RateLimiter } from "../search/rate-limit.ts";
import { NoTimetableError } from "../search/timetable-source.ts";
import { type Issues, issuesOf, readAt } from "../signals/http.ts";
import { singleFlight } from "../single-flight.ts";
import { gated, READ_WAIT_MS, type ReadGate, readGate, StatsBusyError } from "../stats/reads.ts";
import { throttledLog } from "../throttled-log.ts";

/** Board, line and picker answers built at once in this process; more are told to come back. */
export const BOARD_READS_MAX = 8;
export const BOARD_CACHE = "public, max-age=15";
const RETRY_AFTER_S = 3;
const RATE_WINDOW_MS = 60_000;

export interface BoardRouteBase extends ClientSource {
  readonly logger: { error(line: string): void };
  readonly now?: () => number;
  readonly elapsed?: () => number;
  readonly limiter?: RateLimiter | undefined;
  readonly reads?: ReadGate | undefined;
  /** Whether the trips of the service day of an instant are in memory; every day counts as held without it. */
  readonly holdsDay?: ((at: number) => boolean) | undefined;
}

/** A request the service refuses after reading it (a cursor of another list). */
export class RefusedRequestError extends Error {
  override readonly name = "RefusedRequestError";
  readonly path: string;

  constructor(path: string, message: string) {
    super(message);
    this.path = path;
  }
}

export const pageLimit = (fallback: number, max: number) =>
  z
    .string()
    .regex(/^\d{1,4}$/)
    .transform(Number)
    .pipe(z.int().min(1).max(max))
    .default(fallback);

export const cursorParameter = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,400}$/)
  .optional();

const CONTROL = /[\p{Cc}\p{Cf}]/gu;

export const textParameter = (max: number) =>
  z
    .string()
    .transform((value) => value.replace(CONTROL, "").trim())
    .pipe(z.string().max(max))
    .transform((value) => (value === "" ? undefined : value))
    .optional();

/** Limits, refusals and error answers shared by the board, line and picker routes. */
export function boardHttp({
  logger,
  now = Date.now,
  elapsed = monotonicNow,
  limiter = fixedWindowLimiter({ limit: BOARD_RATE_LIMIT, windowMs: RATE_WINDOW_MS, now: elapsed }),
  reads = readGate(BOARD_READS_MAX, { waitMs: READ_WAIT_MS }),
  holdsDay = () => true,
  trustedProxies,
  peerAddress,
  classes,
}: BoardRouteBase) {
  const clientKey = clientKeyOf({ trustedProxies, peerAddress, classes });
  const budget = classedLimiter(limiter, classes, "boards", RATE_WINDOW_MS, elapsed);
  const uncached = (name: "boardsNewDay" | "boardsNewMinute", limit: number) =>
    classedLimiter(
      fixedWindowLimiter({ limit, windowMs: RATE_WINDOW_MS, now: elapsed }),
      classes,
      name,
      RATE_WINDOW_MS,
      elapsed,
    );
  const newDays = uncached("boardsNewDay", BOARD_NEW_DAY_RATE_LIMIT);
  const newMinutes = uncached("boardsNewMinute", BOARD_NEW_MINUTE_RATE_LIMIT);
  const log = throttledLog((line) => logger.error(line), elapsed);
  const shared = singleFlight();

  const invalid = (context: Context, issues: Issues) => {
    context.header("Cache-Control", "no-store");
    return context.json({ error: "invalid_request", issues }, 400);
  };
  const failed = (context: Context, error: unknown) => {
    if (error instanceof RefusedRequestError) {
      return invalid(context, [{ path: error.path, message: error.message }]);
    }
    context.header("Cache-Control", "no-store");
    if (error instanceof NoTimetableError) return context.json({ error: "no_timetable" }, 404);
    if (!(error instanceof StatsBusyError)) {
      log(`board read failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    context.header("Retry-After", String(RETRY_AFTER_S));
    return context.json({ error: "boards_unavailable" }, 503);
  };

  const refuseUncached = (
    context: Context,
    client: string,
    at: number,
    holdsMinute: (at: number) => boolean = () => true,
    holdsReadDay: (at: number) => boolean = holdsDay,
  ): Response | null => {
    const overDays = holdsReadDay(at) ? null : refuseOverLimit(context, newDays, client);
    if (overDays) return overDays;
    return holdsMinute(at) ? null : refuseOverLimit(context, newMinutes, client);
  };

  const answered = <T>(
    context: Context,
    body: T | null,
    contract: z.ZodType<T>,
    cache = BOARD_CACHE,
  ): Response => {
    if (body === null) {
      context.header("Cache-Control", "no-store");
      return context.json({ error: "not_found" }, 404);
    }
    context.header("Cache-Control", cache);
    const checked = contract.safeParse(body);
    if (checked.success) return context.json(body);
    const issue = checked.error.issues[0];
    log(`board answer broke its contract at ${issue?.path.join(".")}: ${issue?.message}`);
    context.header("Cache-Control", "no-store");
    return context.json({ error: "internal_error" }, 500);
  };

  return {
    /**
     * Charges the client of a request one day the server does not hold, for a read it starts on that client's behalf
     * later: true when its new-day budget allowed it. The client is named now, the charge is made when called.
     */
    newDayCharge(context: Context): () => boolean {
      const client = clientKey(context);
      return () => newDays.hit(client).allowed;
    },
    /** Counts the request, reads its query and `at`, runs the read in the gate and checks the answer's contract. */
    async handle<Q extends z.ZodType, T>(
      context: Context,
      options: {
        readonly configured: boolean;
        readonly query: Q;
        readonly contract: z.ZodType<T>;
        readonly cache?: string;
        /** Whether the minute of `at` is in memory, for a route that reads the whole network of a minute. */
        readonly holdsMinute?: (at: number) => boolean;
        /** Whether the day the route reads is in memory, for a route that reads another day than that of `at`. */
        readonly holdsDay?: (at: number) => boolean;
        readonly read: (query: z.output<Q>, at: number) => Promise<T | null>;
      },
    ): Promise<Response> {
      const client = clientKey(context);
      const over = refuseOverLimit(context, budget, client);
      if (over) return over;
      if (!options.configured) {
        context.header("Cache-Control", "no-store");
        return context.json({ error: "not_configured" }, 503);
      }
      const { at: instant, ...rest } = context.req.query();
      const query = options.query.safeParse({ ...context.req.param(), ...rest });
      if (!query.success) return invalid(context, issuesOf(query.error));
      const at = readAt(instant, now());
      if (Array.isArray(at)) return invalid(context, at);
      const instantMs = at.getTime();
      const overUncached = refuseUncached(
        context,
        client,
        instantMs,
        options.holdsMinute,
        options.holdsDay,
      );
      if (overUncached) return overUncached;
      let body: T | null;
      try {
        const key = JSON.stringify([context.req.path, query.data, instant ?? null]);
        body = await shared.run(key, () =>
          gated(reads, () => options.read(query.data, instantMs), 1, { client }),
        );
      } catch (error) {
        return failed(context, error);
      }
      return answered(context, body, options.contract, options.cache);
    },
  };
}

export type BoardHttp = ReturnType<typeof boardHttp>;

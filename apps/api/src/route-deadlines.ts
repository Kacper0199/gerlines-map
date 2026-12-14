import type { Context, MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import { BOARDS_CONNECTION_TIMEOUT_MS, BOARDS_STATEMENT_TIMEOUT_MS } from "./boards/config.ts";
import {
  RELIABILITY_ROUTE_DEADLINE_MS,
  RELIABILITY_SORT_DEADLINE_MS,
} from "./journeys/reliability.ts";
import { REALTIME_DEADLINE_MS } from "./journeys/routes.ts";
import { FILL_BUDGET_MS } from "./journeys/service.ts";
import { REACH_TURN_WAIT_MS } from "./reach/turns.ts";
import { HEALTH_TIMEOUT_MS, PLAN_TIMEOUT_MS, REACH_TIMEOUT_MS } from "./router/motis.ts";
import { SIGNALS_CONNECTION_TIMEOUT_MS, SIGNALS_STATEMENT_TIMEOUT_MS } from "./signals/config.ts";
import { STATS_CONNECTION_TIMEOUT_MS, STATS_STATEMENT_TIMEOUT_MS } from "./stats/config.ts";
import { READ_WAIT_MS } from "./stats/reads.ts";
import { STATUS_STATEMENT_TIMEOUT_MS } from "./status/config.ts";
import { throttledLog } from "./throttled-log.ts";
import { TIMEOUT_MS as MOSMIX_TIMEOUT_MS } from "./weather/mosmix-client.ts";

/** Retry-After of a late answer: at least this, and at least the longest single wait the route may still hold. */
const RETRY_AFTER_MIN_S = 5;
/** Room above the bounds a route's own waits add up to: the deadline is a backstop, never the answer's usual time. */
const MARGIN_MS = 5_000;
const STATUS_CONNECTION_TIMEOUT_MS = 2_000;
const PHOTO_DATABASE_MS = 1_000 + 3_000;
const VALKEY_MS = 2_000 + 1_000;

export interface RouteDeadline {
  readonly deadlineMs: number;
  readonly retryAfterS: number;
}

/** A route that answers from memory or a local file. */
const MEMORY: RouteDeadline = { deadlineMs: 2_000, retryAfterS: RETRY_AFTER_MIN_S };

const within = (...waits: number[]): RouteDeadline => ({
  deadlineMs: waits.reduce((sum, wait) => sum + wait, MARGIN_MS),
  retryAfterS: Math.max(RETRY_AFTER_MIN_S, Math.ceil(Math.max(...waits) / 1000)),
});

const SIGNALS_WAITS = [READ_WAIT_MS, SIGNALS_CONNECTION_TIMEOUT_MS, SIGNALS_STATEMENT_TIMEOUT_MS];
const STATS_MS = within(READ_WAIT_MS, STATS_CONNECTION_TIMEOUT_MS, STATS_STATEMENT_TIMEOUT_MS);
const BOARDS_MS = within(READ_WAIT_MS, BOARDS_CONNECTION_TIMEOUT_MS, BOARDS_STATEMENT_TIMEOUT_MS);
const SIGNALS_MS = within(...SIGNALS_WAITS);
const FILES_MS = within(MEMORY.deadlineMs);

/**
 * The longest each route of the API may take before it answers, by method and path as registered: the sum of the waits
 * of its own (a turn in a read gate, a pooled connection, a statement, a router call) and a margin. Past it the
 * request is answered 503 by `routeDeadlines`, whatever the route still waits for; the slots it holds are given back by
 * the route's own bounds. A route without an entry fails the route registry test.
 */
export const ROUTE_DEADLINES: Readonly<Record<string, RouteDeadline>> = {
  "GET /api/health": MEMORY,
  "GET /api/v1/openapi.json": MEMORY,
  "GET /api/v1/journeys": within(
    PLAN_TIMEOUT_MS,
    FILL_BUDGET_MS,
    RELIABILITY_SORT_DEADLINE_MS,
    REALTIME_DEADLINE_MS,
  ),
  "GET /api/v1/reach": within(REACH_TURN_WAIT_MS, REACH_TIMEOUT_MS),
  "GET /api/v1/journeys/reliability": within(RELIABILITY_ROUTE_DEADLINE_MS),
  "GET /api/v1/router/health": within(HEALTH_TIMEOUT_MS),
  "GET /api/v1/search": MEMORY,
  "GET /api/v1/stations/:id": MEMORY,
  "GET /api/v1/trains/running": BOARDS_MS,
  "GET /api/v1/stations": BOARDS_MS,
  "GET /api/v1/stations/:id/board": BOARDS_MS,
  "GET /api/v1/lines": BOARDS_MS,
  "GET /api/v1/lines/:id": BOARDS_MS,
  "GET /api/v1/lines/:id/profile": BOARDS_MS,
  "GET /api/v1/lines/:id/trips": BOARDS_MS,
  "GET /api/v1/sections/fastest": BOARDS_MS,
  "GET /api/v1/stats/day-ribbon": BOARDS_MS,
  "GET /api/v1/trains/:id": BOARDS_MS,
  "GET /api/v1/live/keys/:key": within(VALKEY_MS),
  "GET /api/v1/photos": within(PHOTO_DATABASE_MS),
  "GET /api/v1/photos/:file": within(PHOTO_DATABASE_MS),
  "GET /api/v1/stats/today": STATS_MS,
  "GET /api/v1/stats/period": STATS_MS,
  "GET /api/v1/stats/trains/:number": STATS_MS,
  "GET /api/v1/stats/trains/:number/segments": STATS_MS,
  "GET /api/v1/stats/lines/:line": STATS_MS,
  "GET /api/v1/stats/rhythm": STATS_MS,
  "GET /api/v1/stats/stations": STATS_MS,
  "GET /api/v1/stats/stations/:id": STATS_MS,
  "GET /api/v1/stats/lands/:code": STATS_MS,
  "GET /api/v1/status": within(STATUS_CONNECTION_TIMEOUT_MS, STATUS_STATEMENT_TIMEOUT_MS),
  "GET /api/v1/stations/:id/warnings": SIGNALS_MS,
  "GET /api/v1/warnings": SIGNALS_MS,
  "GET /api/v1/stations/:id/notices": SIGNALS_MS,
  "GET /api/v1/trains/:id/notices": SIGNALS_MS,
  "GET /api/v1/stations/:id/facilities": SIGNALS_MS,
  "GET /api/v1/stations/:id/weather": SIGNALS_MS,
  "GET /api/v1/stations/:id/weather/forecast": within(...SIGNALS_WAITS, MOSMIX_TIMEOUT_MS),
  "GET /api/v1/map/stations/:tier": SIGNALS_MS,
  "GET /api/v1/map/warnings": SIGNALS_MS,
  "GET /api/v1/map/weather": SIGNALS_MS,
  "GET /api/v1/map/works": SIGNALS_MS,
  "GET /api/v1/weather-delay": FILES_MS,
  "GET /api/v1/forecasts/outlook": FILES_MS,
  "GET /api/v1/forecasts/punctuality/lines": FILES_MS,
  "GET /api/v1/forecasts/punctuality": FILES_MS,
  "GET /api/v1/forecasts/transfer": FILES_MS,
  "GET /api/v1/forecasts/disruption-durations": FILES_MS,
  "GET /api/v1/forecasts/models": MEMORY,
  "GET /api/v1/forecasts/track-record": MEMORY,
};

export interface RouteDeadlineOptions {
  readonly deadlines?: Readonly<Record<string, RouteDeadline>> | undefined;
  /** Called with the registry key each request resolves to. */
  readonly observe?: ((route: string) => void) | undefined;
  readonly logger: { error(line: string): void };
  readonly elapsed: () => number;
}

const LATE = Symbol("late");
const lateRequests = new WeakSet<Context>();

/** Whether the request was already answered for passing its deadline: what its route does after that is not news. */
export function passedDeadline(context: Context): boolean {
  return lateRequests.has(context);
}

/** The registry key of the route that answers the request: the first matched handler, a HEAD request by its GET. */
export function routeKeyOf(context: Context): string | null {
  const route = matchedRoutes(context).find(({ method }) => method !== "ALL");
  return route ? `${route.method} ${route.path}` : null;
}

/**
 * Answers 503 `deadline_passed` when a route has not answered within its deadline, with a Retry-After no shorter than
 * the longest single wait the route may still hold; a route that is not listed answers as it would. At the deadline the
 * request's signal (`context.req.raw.signal`, which also aborts when the client goes away) aborts, so a route that
 * listens to it stops: a read still waiting in a read gate's line leaves it. Each late route is logged at most once a
 * minute: a route past its deadline means that one of its own bounds failed. The signal aborts once the late answer
 * has gone out, so nothing the route answers then can take its place.
 */
export function routeDeadlines({
  deadlines = ROUTE_DEADLINES,
  observe,
  logger,
  elapsed,
}: RouteDeadlineOptions): MiddlewareHandler {
  const log = throttledLog((line) => logger.error(line), elapsed);
  return async (context, next) => {
    const route = routeKeyOf(context);
    const deadline = route === null ? undefined : deadlines[route];
    if (route === null || deadline === undefined) return next();
    observe?.(route);
    const { deadlineMs, retryAfterS } = deadline;
    const stop = new AbortController();
    const raw = context.req.raw;
    context.req.raw = new Request(raw, { signal: AbortSignal.any([raw.signal, stop.signal]) });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<typeof LATE>((resolve) => {
      timer = setTimeout(() => resolve(LATE), deadlineMs);
    });
    const handled = next();
    try {
      if ((await Promise.race([handled, late])) !== LATE) return;
    } finally {
      clearTimeout(timer);
    }
    lateRequests.add(context);
    setTimeout(() => stop.abort(), 0);
    handled.catch(() => undefined);
    log(`${route} passed its deadline of ${deadlineMs} ms`);
    return new Response(JSON.stringify({ error: "deadline_passed" }), {
      status: 503,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Retry-After": String(retryAfterS),
      },
    });
  };
}

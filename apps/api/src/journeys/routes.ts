import {
  JOURNEY_RELIABILITY_PATH,
  JOURNEYS_PATH,
  type JourneyReliabilityResponse,
  ROUTER_HEALTH_PATH,
} from "@gerlines/schema/journeys";
import { REACH_PATH } from "@gerlines/schema/reach";
import type { AnswerSource } from "@gerlines/schema/sources";
import type { Context, Hono } from "hono";
import {
  type ClientClasses,
  classedLimiter,
  classOf,
  clientKeyOf,
  journeysInFlightOf,
} from "../client-limit.ts";
import {
  JOURNEY_RATE_LIMIT,
  JOURNEY_REALTIME_CLIENT_READS_MAX,
  JOURNEY_REALTIME_READS_MAX,
  REACH_ROUTER_COST,
  RELIABILITY_HTTP_CACHE_S,
  RELIABILITY_RATE_LIMIT,
} from "../limits.ts";
import { monotonicNow } from "../monotonic.ts";
import { type ReachQuery, readReachQuery } from "../reach/query.ts";
import { IndexLoadingError, type ReachContext, ReachService } from "../reach/service.ts";
import { type ReachTurn, ReachTurns } from "../reach/turns.ts";
import type { ExperimentalJourneyOption } from "../router/config.ts";
import {
  limitPlansInFlight,
  RouterBusyError,
  type RouterClient,
  RouterRejectedError,
  RouterUnavailableError,
} from "../router/motis.ts";
import { aggregateKey, type TrustedProxies } from "../search/client-address.ts";
import { fixedWindowLimiter, type RateDecision, type RateLimiter } from "../search/rate-limit.ts";
import {
  keptBriefly,
  SourcesLateError,
  type StatsCache,
  WITHOUT_SOURCES_CACHE_CONTROL,
} from "../stats/cache.ts";
import { gated } from "../stats/reads.ts";
import { throttledLog } from "../throttled-log.ts";
import { cachedRouterHealth } from "./health.ts";
import { optionNotices, unavailableOptions } from "./options.ts";
import { type JourneyQuery, journeyCost, journeyQuerySchema, restoreTimeOffset } from "./query.ts";
import type { JourneyRealtime } from "./realtime.ts";
import {
  reliabilityCache as createReliabilityCache,
  parseReliabilityRequest,
  RELIABILITY_ROUTE_DEADLINE_MS,
  RELIABILITY_SORT_DEADLINE_MS,
  type ReadGate,
  type ReliabilityContext,
  type ReliabilityKey,
  ReliabilityLateError,
  type ReliabilitySource,
  type RouteWait,
  readGate,
  StatsBusyError,
  trainReliability,
  trainReliabilityWithin,
  uncachedTrains,
} from "./reliability.ts";
import type { ReliabilityLookup } from "./reliable.ts";
import {
  type JourneyContext,
  type RealtimeLookup,
  type RoutableStop,
  type StationOf,
  type StopName,
  searchJourneys,
  type TrainRun,
  type TripProductOf,
} from "./service.ts";
import { type IndexSources, journeySources } from "./sources.ts";

export {
  JOURNEY_CLIENT_IN_FLIGHT_MAX,
  JOURNEY_RATE_LIMIT,
  RELIABILITY_HTTP_CACHE_S,
  RELIABILITY_RATE_LIMIT,
} from "../limits.ts";

export const DEFAULT_MAX_ROUTER_CALLS_IN_FLIGHT = 6;
/**
 * Journeys requests one IPv6 /48 may have running at once over all its /64 keys, so a host with a
 * routed prefix cannot take every router slot; an IPv4 key is its own network and keeps its cap.
 */
export const JOURNEY_NETWORK_IN_FLIGHT_MAX = 3;
export const JOURNEY_RATE_WINDOW_MS = 60_000;
/** Journeys wait this long for the realtime of their trains, then answer as planned (`realtime.state` unavailable). */
export const REALTIME_DEADLINE_MS = 2_500;
const RELIABILITY_CACHE_CONTROL = `public, max-age=${RELIABILITY_HTTP_CACHE_S}`;

/**
 * The reliability of the keys. A named client (the assistant) waits the whole deadline for the sources block and is
 * refused (`SourcesLateError`, 503) rather than given figures without their sources.
 */
function reliabilityAnswer(
  keys: readonly ReliabilityKey[],
  context: ReliabilityContext & RouteWait,
  named: boolean,
): Promise<JourneyReliabilityResponse> {
  return trainReliability(keys, { ...context, policy: named ? "deadline" : "grace" });
}

/** A busy gate, a block not read in time, or an answer past its deadline: answered 503 without a log line. */
function expectedRefusal(error: unknown): boolean {
  return (
    error instanceof StatsBusyError ||
    error instanceof SourcesLateError ||
    error instanceof ReliabilityLateError
  );
}

/** Five minutes, or 15 s for an answer without its sources block or with a stale one, as the statistics routes say. */
function reliabilityCacheControl(body: object): string {
  return keptBriefly(body) ? WITHOUT_SOURCES_CACHE_CONTROL : RELIABILITY_CACHE_CONTROL;
}
const REACH_CACHE_CONTROL = "public, max-age=300";
const STATS_RETRY_AFTER_S = 5;
const ROUTER_BUSY_RETRY_AFTER_S = 1;
const CLIENT_BUSY_RETRY_AFTER_S = 1;
const INDEX_RETRY_AFTER_S = 5;

/** Counts each client's running requests; a key leaves the map when its last request ends. */
function clientsInFlight(maxOf: (key: string) => number) {
  const counts = new Map<string, number>();
  return {
    enter(key: string): (() => void) | null {
      const count = counts.get(key) ?? 0;
      const max = maxOf(key);
      if (count >= max) return null;
      counts.set(key, count + 1);
      let left = false;
      return () => {
        if (left) return;
        left = true;
        const rest = (counts.get(key) ?? 1) - 1;
        if (rest > 0) counts.set(key, rest);
        else counts.delete(key);
      };
    },
  };
}

const REJECTION_MESSAGES = {
  stop_not_found: "A stop of this query is not in the timetable.",
  router_rejected:
    "The router cannot answer this query, for example for a time outside the timetable.",
} as const;

export interface RouterDependencies {
  readonly client: RouterClient;
  readonly datasetTag: string;
  readonly maxInFlight?: number | undefined;
  /** Options without enough timetable data that this server allows anyway; none by default. */
  readonly journeyOptions?: readonly ExperimentalJourneyOption[] | undefined;
}

export interface JourneyRouteDependencies {
  readonly router: RouterDependencies | undefined;
  readonly logger: { error(line: string): void };
  readonly now?: () => number;
  readonly elapsed?: () => number;
  readonly limiter?: RateLimiter;
  readonly reliability?: ReliabilitySource | undefined;
  readonly reliabilityLimiter?: RateLimiter;
  readonly reliabilityCache?: StatsCache;
  readonly reliabilityReads?: ReadGate;
  /** How long `sort=mostReliable` reads punctuality in all; RELIABILITY_SORT_DEADLINE_MS by default. */
  readonly reliabilityDeadlineMs?: number;
  readonly trustedProxies?: TrustedProxies;
  readonly peerAddress?: (context: Context) => string;
  /** Named client classes, each with its own journeys and reliability budgets and router calls in flight. */
  readonly classes?: ClientClasses | null | undefined;
  readonly stopName?: StopName | undefined;
  readonly trainRun?: TrainRun | undefined;
  readonly tripProduct?: TripProductOf | undefined;
  readonly routableStop?: RoutableStop | undefined;
  readonly stationOf?: StationOf | undefined;
  /** The rail station of a stop id with its place, for the reach answer, which needs one. */
  readonly placeOfStop?: ReachContext["placeOfStop"] | undefined;
  /** Whether the search index `placeOfStop` reads is loaded; without it a reach would name no station. */
  readonly indexLoaded?: (() => boolean) | undefined;
  /** What the search index of the moment was built from, for the sources block; null without one. */
  readonly indexSources?: (() => IndexSources | null) | undefined;
  /** The recorded realtime of the legs' trains; without it journeys are the timetable's. */
  readonly realtime?: Pick<JourneyRealtime, "enrich"> | undefined;
  readonly realtimeDeadlineMs?: number;
  /** The realtime reads running in this process; a late one leaves when it ends. */
  readonly realtimeReads?: ReadGate;
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function journeyFailure(
  error: unknown,
  logger: JourneyRouteDependencies["logger"],
  context: Context,
): Response {
  logger.error(`journeys request failed: ${describeError(error)}`);
  context.header("Cache-Control", "no-store");
  if (error instanceof IndexLoadingError) {
    context.header("Retry-After", String(INDEX_RETRY_AFTER_S));
    return context.json({ error: "search_unavailable" }, 503);
  }
  if (error instanceof RouterBusyError) {
    context.header("Retry-After", String(ROUTER_BUSY_RETRY_AFTER_S));
    return context.json({ error: "router_busy" }, 503);
  }
  if (error instanceof RouterRejectedError) {
    const code = error.status === 404 ? "stop_not_found" : "router_rejected";
    return context.json(
      { error: code, message: REJECTION_MESSAGES[code] },
      error.status === 404 ? 404 : 422,
    );
  }
  if (error instanceof RouterUnavailableError) {
    return context.json({ error: "router_unavailable" }, 503);
  }
  return context.json({ error: "internal_error" }, 500);
}

/** The request already paid one; each further train the statistics must read costs one more. */
function chargeReads(limiter: RateLimiter, key: string, extra: number): RateDecision {
  let decision: RateDecision = { allowed: true, retryAfterS: 0 };
  for (let paid = 0; paid < extra && decision.allowed; paid += 1) decision = limiter.hit(key);
  return decision;
}

/**
 * `GET /api/v1/journeys`: journeys from A to B over MOTIS with category, product and operator
 * filters, ranking and paging; `GET /api/v1/journeys/reliability`: punctuality of the legs' train
 * numbers over 30 days from the statistics rollups; `GET /api/v1/reach`: every station within a
 * time; `GET /api/v1/router/health`. At most six MOTIS
 * calls run at once (503 `router_busy` with Retry-After above), and each client has a request
 * budget per minute. The router health is asked at most once per five seconds and shared by every
 * request.
 */
export function registerJourneyRoutes(
  app: Hono,
  {
    router,
    logger,
    now = Date.now,
    elapsed = monotonicNow,
    limiter: publicLimiter = fixedWindowLimiter({
      limit: JOURNEY_RATE_LIMIT,
      windowMs: JOURNEY_RATE_WINDOW_MS,
      now: elapsed,
    }),
    reliability,
    reliabilityLimiter: publicReliabilityLimiter = fixedWindowLimiter({
      limit: RELIABILITY_RATE_LIMIT,
      windowMs: JOURNEY_RATE_WINDOW_MS,
      now: elapsed,
    }),
    reliabilityCache = createReliabilityCache(elapsed),
    reliabilityReads = readGate(),
    reliabilityDeadlineMs = RELIABILITY_SORT_DEADLINE_MS,
    trustedProxies,
    peerAddress,
    classes,
    stopName,
    trainRun,
    tripProduct,
    routableStop,
    stationOf,
    placeOfStop,
    indexLoaded = () => true,
    indexSources,
    realtime,
    realtimeDeadlineMs = REALTIME_DEADLINE_MS,
    realtimeReads = readGate(JOURNEY_REALTIME_READS_MAX),
  }: JourneyRouteDependencies,
): void {
  const limiter = classedLimiter(
    publicLimiter,
    classes,
    "journeys",
    JOURNEY_RATE_WINDOW_MS,
    elapsed,
  );
  const reliabilityLimiter = classedLimiter(
    publicReliabilityLimiter,
    classes,
    "reliability",
    JOURNEY_RATE_WINDOW_MS,
    elapsed,
  );
  const limited = router && {
    client: limitPlansInFlight(
      router.client,
      router.maxInFlight ?? DEFAULT_MAX_ROUTER_CALLS_IN_FLIGHT,
    ),
    datasetTag: router.datasetTag,
  };
  const clientKey = clientKeyOf({ trustedProxies, peerAddress, classes });
  const logReliabilityFailure = throttledLog((line) => logger.error(line), elapsed);

  /**
   * The punctuality `sort=mostReliable` ranks by, over the days before `at`, read like the reliability route: the same cache
   * and process-wide reads, each train the statistics must read charged to the client's
   * reliability budget, within `reliabilityDeadlineMs` in all and only while the client waits.
   * Over budget, busy or failing, the journeys answer without it; trains not read in time answer
   * `not_read`.
   */
  const reliabilityFor =
    (client: string, at: number, signal: AbortSignal): ReliabilityLookup =>
    async (keys) => {
      if (!reliability) return null;
      const reads = uncachedTrains(keys, reliabilityCache, at);
      if (!chargeReads(reliabilityLimiter, client, reads).allowed) return null;
      try {
        return await trainReliabilityWithin(keys, {
          source: reliability,
          now: () => at,
          cache: reliabilityCache,
          reads: reliabilityReads,
          deadlineMs: reliabilityDeadlineMs,
          signal,
          clock: elapsed,
        });
      } catch (error) {
        if (!(error instanceof StatsBusyError)) {
          logReliabilityFailure(`journey reliability for sorting failed: ${describeError(error)}`);
        }
        return null;
      }
    };

  const logRealtimeFailure = throttledLog((line) => logger.error(line), elapsed);

  const realtimeReaders = clientsInFlight(() => JOURNEY_REALTIME_CLIENT_READS_MAX);

  /** Runs `read` in the gate and the client's share of it, both held until the read itself ends. */
  async function realtimeRead<T>(client: string, read: () => Promise<T>): Promise<T> {
    const leave = realtimeReaders.enter(aggregateKey(client));
    if (leave === null) throw new StatsBusyError();
    try {
      return await gated(realtimeReads, read);
    } finally {
      leave();
    }
  }

  /** The realtime of the legs as known at `at`; a late, refused or failing read leaves the journeys as planned. */
  const realtimeAt =
    (
      client: string,
      at: number,
      take: (sources: readonly AnswerSource[]) => void,
    ): RealtimeLookup =>
    async (journeys) => {
      const none = { at: new Date(at).toISOString(), knownAt: null, legs: 0, legsWithRealtime: 0 };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("deadline passed")), realtimeDeadlineMs);
      });
      try {
        if (!realtime) throw new Error("no realtime");
        const read = realtimeRead(client, () =>
          realtime.enrich(journeys, at, (stopId) => stationOf?.(stopId) ?? null),
        );
        const found = await Promise.race([read, late]);
        take(found.sources);
        return {
          journeys: found.journeys,
          realtime: {
            ...none,
            state: "included",
            knownAt: found.knownAt === null ? null : new Date(found.knownAt).toISOString(),
            legs: found.legs,
            legsWithRealtime: found.legsWithRealtime,
          },
        };
      } catch (error) {
        logRealtimeFailure(`journey realtime failed: ${describeError(error)}`);
        return { journeys, realtime: { ...none, state: "unavailable" } };
      } finally {
        clearTimeout(timer);
      }
    };

  const running = clientsInFlight((key) => journeysInFlightOf(key, classes));
  const networks = clientsInFlight(() => JOURNEY_NETWORK_IN_FLIGHT_MAX);
  const reachTurns = new ReachTurns();

  function clientBusy(context: Context): Response {
    context.header("Retry-After", String(CLIENT_BUSY_RETRY_AFTER_S));
    return context.json({ error: "client_busy" }, 429);
  }

  /** A turn for the client's key and, for an IPv6 key, for its /48; null when either is full. */
  function enterTurn(client: string): (() => void) | null {
    const leaveClient = running.enter(client);
    if (leaveClient === null) return null;
    const network = aggregateKey(client);
    if (network === client) return leaveClient;
    const leaveNetwork = networks.enter(network);
    if (leaveNetwork === null) {
      leaveClient();
      return null;
    }
    return () => {
      leaveNetwork();
      leaveClient();
    };
  }

  /**
   * What a parsed query must pass before it reaches the router: the client's requests in flight,
   * then the rest of its cost (a via search costs 1 per via stop more, and 1 more past 120 minutes
   * of stay), so a request refused as busy spends no more than the 1 every request pays. A refusal,
   * or the function that ends this request's turn.
   */
  function admit(context: Context, client: string, query: JourneyQuery): Response | (() => void) {
    const leave = enterTurn(client);
    if (leave === null) {
      context.header("Retry-After", String(CLIENT_BUSY_RETRY_AFTER_S));
      return context.json({ error: "client_busy" }, 429);
    }
    const charged = chargeReads(limiter, client, journeyCost(query) - 1);
    if (!charged.allowed) {
      leave();
      context.header("Retry-After", String(charged.retryAfterS));
      return context.json({ error: "rate_limited" }, 429);
    }
    return leave;
  }

  app.get(JOURNEYS_PATH, async (context) => {
    context.header("Cache-Control", "no-store");
    const client = clientKey(context);
    const decision = limiter.hit(client);
    if (!decision.allowed) {
      context.header("Retry-After", String(decision.retryAfterS));
      return context.json({ error: "rate_limited" }, 429);
    }
    const parsed = journeyQuerySchema.safeParse(restoreTimeOffset(context.req.query()));
    if (!parsed.success) {
      return context.json(
        {
          error: "invalid_request",
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        400,
      );
    }
    const refused = unavailableOptions(parsed.data, router?.journeyOptions ?? []);
    if (refused.length > 0) {
      return context.json({ error: "option_unavailable", options: refused }, 400);
    }
    if (!limited) {
      return context.json({ error: "not_configured" }, 503);
    }
    const turn = admit(context, client, parsed.data);
    if (turn instanceof Response) return turn;
    try {
      return await answer(context, client, parsed.data, limited);
    } catch (error) {
      return journeyFailure(error, logger, context);
    } finally {
      turn();
    }
  });

  /** The journeys of an admitted query, with a notice for each allowed option the data lacks. */
  async function answer(
    context: Context,
    client: string,
    query: JourneyQuery,
    routed: Pick<JourneyContext, "client" | "datasetTag">,
  ): Promise<Response> {
    const named = {
      any: false,
      stopPlaceIds: new Set<string>(),
      productSources: new Set<string>(),
    };
    const indexName =
      stopName &&
      ((stopId: string) => {
        const name = stopName(stopId);
        if (name === null) return name;
        named.any = true;
        const place = stationOf?.(stopId);
        if (place) named.stopPlaceIds.add(place);
        return name;
      });
    const observed: AnswerSource[] = [];
    const at = Math.min(now(), query.at === undefined ? now() : Date.parse(query.at));
    const found = await searchJourneys(query, {
      ...routed,
      now,
      elapsed,
      signal: context.req.raw.signal,
      stopName: indexName,
      trainRun,
      tripProduct,
      productSource: (sourceId) => void named.productSources.add(sourceId),
      routableStop,
      stationOf,
      reliability: reliabilityFor(client, at, context.req.raw.signal),
      withRealtime: realtime && realtimeAt(client, at, (sources) => void observed.push(...sources)),
    });
    const notices = optionNotices(query);
    const sources = journeySources(routed.datasetTag, indexSources?.() ?? null, found, named);
    return context.json({
      ...found,
      ...(notices.length > 0 ? { notices } : {}),
      ...(sources ? { sources: [...sources, ...observed] } : {}),
    });
  }

  const reachCall = limited?.client.reach;
  const reach =
    limited && reachCall && placeOfStop
      ? new ReachService({
          ask: reachCall,
          datasetTag: limited.datasetTag,
          elapsed,
          placeOfStop,
          indexLoaded,
          routableStop: (stopId) => routableStop?.(stopId) ?? null,
          indexSources: () => indexSources?.() ?? null,
        })
      : null;

  /**
   * The client's turn for a reach. One the router must answer takes one of the router's reach calls for the client (or
   * its IPv6 /48), waiting in their short line when both are taken, then pays the rest of its cost: no client holds both
   * calls, and clients that keep asking again do not hold them against one that waits.
   */
  function admitReach(
    context: Context,
    client: string,
    asksRouter: boolean,
  ): Response | (() => void) | Promise<Response | (() => void)> {
    const leaveTurn = enterTurn(client);
    if (leaveTurn === null) return clientBusy(context);
    if (!asksRouter) return leaveTurn;
    const entered = reachTurns.enter(aggregateKey(client), context.req.raw.signal);
    return entered instanceof Promise
      ? entered.then((call) => withReachCall(context, client, leaveTurn, call))
      : withReachCall(context, client, leaveTurn, entered);
  }

  /** The turn of a reach the router must answer with its call, which then pays the rest of its cost; or the refusal. */
  function withReachCall(
    context: Context,
    client: string,
    leaveTurn: () => void,
    call: ReachTurn,
  ): Response | (() => void) {
    if (typeof call !== "function") {
      leaveTurn();
      if (call === "client_busy") return clientBusy(context);
      context.header("Retry-After", String(ROUTER_BUSY_RETRY_AFTER_S));
      return context.json({ error: "router_busy" }, 503);
    }
    const leave = () => {
      call();
      leaveTurn();
    };
    const charged = chargeReads(limiter, client, REACH_ROUTER_COST - 1);
    if (charged.allowed) return leave;
    leave();
    context.header("Retry-After", String(charged.retryAfterS));
    return context.json({ error: "rate_limited" }, 429);
  }

  app.get(REACH_PATH, async (context) => {
    context.header("Cache-Control", "no-store");
    const client = clientKey(context);
    const decision = limiter.hit(client);
    if (!decision.allowed) {
      context.header("Retry-After", String(decision.retryAfterS));
      return context.json({ error: "rate_limited" }, 429);
    }
    const query = readReachQuery(context.req.query(), now());
    if (Array.isArray(query)) {
      return context.json({ error: "invalid_request", issues: query }, 400);
    }
    if (!reach) return context.json({ error: "not_configured" }, 503);
    const admitted = admitReach(context, client, reach.asksRouter(query.from, query.atMs));
    const turn = admitted instanceof Promise ? await admitted : admitted;
    if (turn instanceof Response) return turn;
    return answerReach(context, reach, query, turn);
  });

  /** The reach of an admitted query; the turn ends with it. */
  async function answerReach(
    context: Context,
    service: ReachService,
    query: ReachQuery,
    turn: () => void,
  ): Promise<Response> {
    try {
      const body = await service.reach(query.from, query.atMs, query.maxMinutes);
      if (context.req.query("at") !== undefined && body.sources) {
        context.header("Cache-Control", REACH_CACHE_CONTROL);
      }
      return context.json(body);
    } catch (error) {
      return journeyFailure(error, logger, context);
    } finally {
      turn();
    }
  }

  app.get(JOURNEY_RELIABILITY_PATH, async (context) => {
    const decision = reliabilityLimiter.hit(clientKey(context));
    if (!decision.allowed) {
      context.header("Cache-Control", "no-store");
      context.header("Retry-After", String(decision.retryAfterS));
      return context.json({ error: "rate_limited" }, 429);
    }
    const parsed = parseReliabilityRequest(
      context.req.queries("train") ?? [],
      context.req.query("at"),
      now(),
    );
    if (!parsed.ok) {
      context.header("Cache-Control", "no-store");
      return context.json(
        { error: "invalid_request", issues: [{ path: parsed.path, message: parsed.message }] },
        400,
      );
    }
    if (!reliability) {
      context.header("Cache-Control", "no-store");
      return context.json({ error: "not_configured" }, 503);
    }
    const reads = uncachedTrains(parsed.trains, reliabilityCache, parsed.asOf);
    const charged = chargeReads(reliabilityLimiter, clientKey(context), reads - 1);
    if (!charged.allowed) {
      context.header("Cache-Control", "no-store");
      context.header("Retry-After", String(charged.retryAfterS));
      return context.json({ error: "rate_limited" }, 429);
    }
    try {
      const body = await reliabilityAnswer(
        parsed.trains,
        {
          source: reliability,
          now: () => parsed.asOf,
          cache: reliabilityCache,
          reads: reliabilityReads,
          deadlineMs: RELIABILITY_ROUTE_DEADLINE_MS,
          signal: context.req.raw.signal,
        },
        classOf(context, classes) !== null,
      );
      context.header("Cache-Control", reliabilityCacheControl(body));
      return context.json(body);
    } catch (error) {
      if (!expectedRefusal(error)) {
        logReliabilityFailure(`journey reliability request failed: ${describeError(error)}`);
      }
      context.header("Cache-Control", "no-store");
      context.header("Retry-After", String(STATS_RETRY_AFTER_S));
      return context.json({ error: "stats_unavailable" }, 503);
    }
  });

  const routerHealth = router && cachedRouterHealth(() => router.client.health(), elapsed);

  app.get(ROUTER_HEALTH_PATH, async (context) => {
    context.header("Cache-Control", "no-store");
    if (!routerHealth) {
      return context.json({ status: "not_configured" }, 503);
    }
    const health = await routerHealth().catch((error: unknown) => {
      logger.error(`router health failed: ${describeError(error)}`);
      return null;
    });
    if (!health) {
      return context.json({ status: "unavailable" }, 503);
    }
    return context.json(
      { status: health.ok ? "ok" : "unavailable", latencyMs: health.latencyMs },
      health.ok ? 200 : 503,
    );
  });
}

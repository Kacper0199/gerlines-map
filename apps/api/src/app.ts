import { type Context, Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { BoardServices } from "./boards/config.ts";
import { boardHttp } from "./boards/http.ts";
import { registerBoardRoutes, registerPickerRoutes } from "./boards/routes.ts";
import type { ClientClasses } from "./client-limit.ts";
import { registerForecastRoutes } from "./forecasts/routes.ts";
import { ForecastService } from "./forecasts/service.ts";
import { reliabilityCache } from "./journeys/reliability.ts";
import { type RouterDependencies, registerJourneyRoutes } from "./journeys/routes.ts";
import { registerLineRoutes } from "./lines/routes.ts";
import { registerMapDataRoutes } from "./map-data/routes.ts";
import type { MapDataService } from "./map-data/service.ts";
import type { WorksService } from "./map-data/works.ts";
import { monotonicNow } from "./monotonic.ts";
import { registerPhotoRoutes } from "./photos/routes.ts";
import type { PhotoService } from "./photos/service.ts";
import type { Forecaster } from "./predictions/config.ts";
import { registerRibbonRoute } from "./ribbon/routes.ts";
import { passedDeadline, type RouteDeadlineOptions, routeDeadlines } from "./route-deadlines.ts";
import type { TrustedProxies } from "./search/client-address.ts";
import { HEALTH_PATH, registerOpenApiRoute } from "./search/openapi.ts";
import type { RateLimiter } from "./search/rate-limit.ts";
import { registerSearchRoutes } from "./search/routes.ts";
import type { SearchService } from "./search/service.ts";
import { registerSignalRoutes } from "./signals/routes.ts";
import type { SignalsService } from "./signals/service.ts";
import { READ_WAIT_MS, type ReadGate, readGate } from "./stats/reads.ts";
import { registerStatsRoutes } from "./stats/routes.ts";
import type { StatsService } from "./stats/service.ts";
import { registerStatusRoutes } from "./status/routes.ts";
import type { StatusService } from "./status/service.ts";
import type { TrainDetailReader } from "./trains/reader.ts";
import type { RecordedTrainReader } from "./trains/recorded.ts";
import { registerTrainRoutes, type TrainRouteDependencies } from "./trains/routes.ts";
import type { MosmixClient } from "./weather/mosmix-client.ts";
import { registerWeatherRoutes } from "./weather/routes.ts";

export { JOURNEYS_PATH, ROUTER_HEALTH_PATH } from "@gerlines/schema/journeys";
export {
  DEFAULT_MAX_ROUTER_CALLS_IN_FLIGHT,
  type RouterDependencies,
} from "./journeys/routes.ts";

export interface Logger {
  error(line: string): void;
}

export interface AppDependencies {
  readonly router?: RouterDependencies | undefined;
  readonly trains?: TrainDetailReader | undefined;
  /** Past train details (`?at=`); the query answers not_configured without them. */
  readonly recordedTrains?: RecordedTrainReader | undefined;
  readonly recordedReads?: ReadGate | undefined;
  readonly recordedHoldsDay?: ((at: number) => boolean) | undefined;
  readonly identity?: TrainRouteDependencies["identity"];
  readonly photos?: Pick<PhotoService, "forSeries" | "credits" | "file"> | undefined;
  readonly predictions?: Forecaster | undefined;
  readonly search?: SearchService | undefined;
  readonly searchLimiter?: RateLimiter;
  readonly stats?: StatsService | undefined;
  readonly statsLimiter?: RateLimiter;
  readonly status?: Pick<StatusService, "status"> | undefined;
  readonly statusLimiter?: RateLimiter;
  readonly journeyLimiter?: RateLimiter;
  readonly trainDetailLimiter?: RateLimiter;
  readonly liveKeyLimiter?: RateLimiter;
  readonly photoFileLimiter?: RateLimiter;
  readonly signals?: SignalsService | undefined;
  /** Reads DWD's MOSMIX_L files for the station forecast; the route answers not_configured without it. */
  readonly mosmix?: Pick<MosmixClient, "read"> | undefined;
  readonly signalsLimiter?: RateLimiter;
  readonly mapData?: Pick<MapDataService, "stations" | "warnings" | "weather"> | undefined;
  readonly mapWorks?: Pick<WorksService, "works"> | undefined;
  /** The boards, lines and pickers over one database. */
  readonly boards?: BoardServices | undefined;
  readonly boardsLimiter?: RateLimiter;
  readonly forecasts?: ForecastService | undefined;
  readonly forecastsLimiter?: RateLimiter;
  readonly identityReads?: ReadGate;
  readonly statsReads?: ReadGate;
  /** Reads again the answers Statistics asks first at the live hour this often; never without it. */
  readonly statsWarmEveryMs?: number;
  readonly trustedProxies?: TrustedProxies;
  /** Named client classes with budgets of their own (the assistant service); none by default. */
  readonly clientClasses?: ClientClasses | null | undefined;
  readonly peerAddress?: (context: Context) => string;
  readonly version?: string;
  /** Another deadline table, and an observer of the key each request resolves to; the registry's by default. */
  readonly routeDeadlines?: Pick<RouteDeadlineOptions, "deadlines" | "observe">;
  readonly logger?: Logger;
  readonly now?: () => number;
  /** For limits, cache lifetimes and throttled logs; `monotonicNow` by default. */
  readonly elapsed?: () => number;
}

const stderrLogger: Logger = {
  error: (line) => void process.stderr.write(`${line}\n`),
};

/** The EVA number behind a stop id of a journey, from the search index of the moment. */
function evaLookup(search: SearchService) {
  return (stopId: string): number | null => {
    const index = search.current();
    const station = index?.stationIdOfStop(stopId);
    const eva = station ? index?.station(station)?.eva : null;
    return eva ? Number(eva) : null;
  };
}

/** What the journeys routes read from the search index of the moment; nothing without one. */
function journeyLookups(search: SearchService | undefined) {
  if (!search) return {};
  return {
    stopName: (stopId: string) => search.current()?.stationNameOfStop(stopId) ?? null,
    routableStop: (stopId: string) => search.current()?.routableStopOf(stopId) ?? null,
    stationOf: (stopId: string) => search.current()?.stationIdOfStop(stopId) ?? null,
    placeOfStop: (stopId: string) => {
      const index = search.current();
      const id = index?.stationIdOfStop(stopId);
      return id ? (index?.station(id) ?? null) : null;
    },
    trainRun: (serviceDate: string, tripKey: string) =>
      search.current()?.runOfTrip(serviceDate, tripKey) ?? null,
    tripProduct: (tripKey: string) => search.current()?.productOfTrip(tripKey) ?? null,
    indexLoaded: () => search.current() !== null,
    indexSources: () => {
      const index = search.current();
      const data = index && search.sourcesOf(index);
      return index && data ? { data, serviceDate: index.serviceDate } : null;
    },
  };
}

function keepWarm(warm: () => Promise<void>, everyMs: number | undefined): void {
  if (everyMs === undefined) return;
  void warm();
  setInterval(() => void warm(), everyMs).unref();
}

export function createApp({
  router,
  trains,
  recordedTrains,
  recordedReads,
  recordedHoldsDay,
  identity,
  photos,
  predictions,
  search,
  searchLimiter,
  stats,
  statsLimiter,
  status,
  statusLimiter,
  journeyLimiter,
  trainDetailLimiter,
  liveKeyLimiter,
  photoFileLimiter,
  signals,
  signalsLimiter,
  mapData,
  mapWorks,
  mosmix,
  boards,
  boardsLimiter,
  forecasts = new ForecastService({ artefacts: undefined }),
  forecastsLimiter,
  identityReads,
  statsReads = readGate(undefined, { waitMs: READ_WAIT_MS }),
  statsWarmEveryMs,
  trustedProxies,
  peerAddress,
  clientClasses,
  version = "0.0.0",
  routeDeadlines: deadlineOptions = {},
  logger = stderrLogger,
  now = Date.now,
  elapsed = monotonicNow,
}: AppDependencies = {}): Hono {
  const app = new Hono();
  app.use("*", secureHeaders());
  app.use("*", routeDeadlines({ ...deadlineOptions, logger, elapsed }));
  app.notFound((context) => context.json({ error: "not_found" }, 404));
  app.onError((error, context) => {
    if (!passedDeadline(context)) logger.error(`unhandled: ${error.name}`);
    context.header("Cache-Control", "no-store");
    return context.json({ error: "internal_error" }, 500);
  });

  app.get(HEALTH_PATH, (context) => context.json({ status: "ok" }));

  registerJourneyRoutes(app, {
    router,
    reliability: stats,
    reliabilityReads: statsReads,
    reliabilityCache: reliabilityCache(elapsed),
    logger,
    now,
    elapsed,
    ...journeyLookups(search),
    realtime: boards?.journeyRealtime,
    ...(journeyLimiter ? { limiter: journeyLimiter } : {}),
    ...(trustedProxies ? { trustedProxies } : {}),
    ...(peerAddress ? { peerAddress } : {}),
    classes: clientClasses,
  });
  const boardRoutes = boardHttp({
    logger,
    now,
    elapsed,
    limiter: boardsLimiter,
    reads: boards?.reads,
    holdsDay: boards?.holdsDay,
    trustedProxies,
    peerAddress,
    classes: clientClasses,
  });
  registerPickerRoutes(app, boardRoutes, boards?.pickers);
  registerBoardRoutes(app, boardRoutes, boards?.boards);
  registerLineRoutes(app, boardRoutes, boards?.lines, boards?.lineRuns);
  registerRibbonRoute(app, boardRoutes, boards?.ribbon);
  registerTrainRoutes(app, {
    reader: trains,
    logger,
    now,
    elapsed,
    identity,
    photos,
    detailLimiter: trainDetailLimiter,
    keyLimiter: liveKeyLimiter,
    identityReads,
    recorded: recordedTrains,
    recordedReads,
    recordedHoldsDay,
    trustedProxies,
    peerAddress,
    predictions,
  });
  registerPhotoRoutes(app, {
    service: photos,
    logger,
    elapsed,
    fileLimiter: photoFileLimiter,
    trustedProxies,
    peerAddress,
  });
  registerSearchRoutes(app, {
    service: search,
    logger,
    now,
    elapsed,
    ...(searchLimiter ? { limiter: searchLimiter } : {}),
    ...(trustedProxies ? { trustedProxies } : {}),
    ...(peerAddress ? { peerAddress } : {}),
    classes: clientClasses,
  });
  const statsRoutes = registerStatsRoutes(app, {
    service: stats,
    reads: statsReads,
    logger,
    now,
    elapsed,
    ...(statsLimiter ? { limiter: statsLimiter } : {}),
    ...(trustedProxies ? { trustedProxies } : {}),
    ...(peerAddress ? { peerAddress } : {}),
    classes: clientClasses,
  });
  keepWarm(statsRoutes.warmLive, statsWarmEveryMs);
  registerStatusRoutes(app, {
    service: status,
    logger,
    elapsed,
    ...(statusLimiter ? { limiter: statusLimiter } : {}),
    ...(trustedProxies ? { trustedProxies } : {}),
    ...(peerAddress ? { peerAddress } : {}),
    classes: clientClasses,
  });
  const signalRoutes = {
    service: signals,
    logger,
    now,
    elapsed,
    ...(signalsLimiter ? { limiter: signalsLimiter } : {}),
    trustedProxies,
    peerAddress,
  };
  registerSignalRoutes(app, signalRoutes);
  registerWeatherRoutes(app, { ...signalRoutes, mosmix });
  registerMapDataRoutes(app, { ...signalRoutes, service: mapData, works: mapWorks });
  registerForecastRoutes(app, {
    service: forecasts,
    ...(search ? { evaOfStop: evaLookup(search) } : {}),
    logger,
    now,
    elapsed,
    ...(forecastsLimiter ? { limiter: forecastsLimiter } : {}),
    trustedProxies,
    peerAddress,
  });
  registerOpenApiRoute(app, version);

  return app;
}

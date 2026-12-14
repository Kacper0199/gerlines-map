import { TrainCategory } from "@gerlines/schema";
import { addDays, localDate } from "@gerlines/schema/service-day";
import {
  STATS_BASE_PATH,
  STATS_MAX_DAYS,
  STATS_RHYTHM_MAX_DAYS,
  StatsLandCode,
  StatsLineName,
  StatsTrainNumber,
} from "@gerlines/schema/stats";
import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  type ClientClasses,
  classedLimiter,
  classOf,
  clientKeyOf,
  refuseOverLimit,
} from "../client-limit.ts";
import { errorName } from "../errors.ts";
import { STATS_LONG_RATE_LIMIT, STATS_RATE_LIMIT } from "../limits.ts";
import { monotonicNow } from "../monotonic.ts";
import type { TrustedProxies } from "../search/client-address.ts";
import { fixedWindowLimiter, type RateLimiter } from "../search/rate-limit.ts";
import { readAt } from "../signals/http.ts";
import { throttledLog } from "../throttled-log.ts";
import {
  keptBriefly,
  SourcesLateError,
  StatsCache,
  WITHOUT_SOURCES_CACHE_CONTROL,
  WITHOUT_SOURCES_TTL_MS,
} from "./cache.ts";
import { QueuedReads } from "./queued-reads.ts";
import { cutRange } from "./range.ts";
import { gated, type ReadGate, readGate, STATS_READ_QUERIES, StatsBusyError } from "./reads.ts";
import {
  type AnswerOptions,
  daysIn,
  type RhythmTarget,
  type SourcesPolicy,
  type StatsRange,
  type StatsService,
} from "./service.ts";

export { STATS_LONG_RATE_LIMIT, STATS_RATE_LIMIT } from "../limits.ts";

export const STATS_RATE_WINDOW_MS = 60_000;
/** Periods longer than this also count against the long-period limit. */
export const STATS_LONG_PERIOD_DAYS = 31;
export const STATS_FIRST_DAY = "2000-01-01";
export const STATS_LAST_DAY = "2100-12-31";
const RECENT_TTL_MS = 60_000;
const SETTLED_TTL_MS = 3_600_000;
const RETRY_AFTER_S = 5;
const RECENT_CACHE = "public, max-age=60";
const SETTLED_CACHE = "public, max-age=3600";
/** Days this far back can still change: late finals and the level-1 window reach two days ahead of them. */
const SETTLING_DAYS = 2;
/**
 * How often the answers Statistics asks first at the live hour are read again, and how long each is held: the rollups
 * they come from are refreshed every 30 minutes, so this adds little to the lag the answers state.
 */
export const STATS_WARM_EVERY_MS = 5 * 60_000;

const categoryList = z
  .string()
  .transform((value) => [...new Set(value.split(",").map((item) => item.trim()))])
  .pipe(z.array(TrainCategory).min(1))
  .optional()
  .describe(
    "Comma list of hsr, ld, night, rfast, reg, sbahn, urban, bus, other; all when left out",
  );

const atParameter = z
  .string()
  .optional()
  .describe(
    "ISO 8601 instant with its offset that the figures are for, now when left out; today is its Berlin service day, stops planned from its whole hour on are not counted, and the answer names that hour in `before`",
  );

export const statsTodayQuerySchema = z.object({ category: categoryList, at: atParameter });

export const statsPeriodQuerySchema = z.object({
  from: z.iso
    .date()
    .optional()
    .describe("First Berlin service day (YYYY-MM-DD); the same as to when left out"),
  to: z.iso.date().optional().describe("Last Berlin service day, inclusive; today when left out"),
  category: categoryList,
  at: atParameter,
});

const operatorId = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,79}$/, "an operator id such as db-fernverkehr-ag")
  .optional()
  .describe("Operator id, to tell apart trains or lines of the same name");

export const statsRunQuerySchema = statsPeriodQuerySchema.extend({ operator: operatorId });

const landCode = z
  .string()
  .transform((value) => value.toUpperCase())
  .pipe(StatsLandCode)
  .optional()
  .describe("Land code such as DE-BY; all of Germany when left out");

export const statsStationsQuerySchema = statsPeriodQuerySchema.extend({ land: landCode });

export const statsRhythmQuerySchema = statsStationsQuerySchema
  .extend({
    station: z
      .string()
      .transform((value) => value.toLowerCase())
      .pipe(z.uuid())
      .optional()
      .describe("Stop place id, instead of a Land"),
  })
  .refine((query) => query.land === undefined || query.station === undefined, {
    path: ["station"],
    message: "either a Land or a station",
  });

export interface StatsRouteDependencies {
  readonly service: StatsService | undefined;
  readonly logger: { error(line: string): void };
  readonly now?: () => number;
  readonly elapsed?: () => number;
  readonly limiter?: RateLimiter;
  readonly longLimiter?: RateLimiter;
  readonly cache?: StatsCache;
  readonly reads?: ReadGate;
  readonly trustedProxies?: TrustedProxies;
  readonly peerAddress?: (context: Context) => string;
  readonly classes?: ClientClasses | null | undefined;
}

type Issues = { path: string; message: string }[];

/**
 * How long an answer is kept: 15 s when it went out without its sources block or with one built from days known to
 * have changed (`keptBriefly`), else as its period says.
 */
function cacheControlOf(cache: StatsCache, key: string, body: object, recent: boolean): string {
  if (!keptBriefly(body)) return recent ? RECENT_CACHE : SETTLED_CACHE;
  cache.shorten(key, WITHOUT_SOURCES_TTL_MS);
  return WITHOUT_SOURCES_CACHE_CONTROL;
}

function invalid(context: Context, issues: Issues) {
  context.header("Cache-Control", "no-store");
  return context.json({ error: "invalid_request", issues }, 400);
}

function issuesOf(error: z.ZodError): Issues {
  return error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
}

function cacheKey(subject: string, range: StatsRange): string {
  return [
    subject,
    range.from,
    range.to,
    [...(range.categories ?? [])].sort().join(),
    range.before ? `${range.before.day}T${range.before.hour}` : "",
  ].join("|");
}

/** The service days asked for, defaulting to today in Berlin, or the reason they are refused. */
export function resolveRange(
  query: {
    from?: string | undefined;
    to?: string | undefined;
    category?: TrainCategory[] | undefined;
  },
  today: string,
): StatsRange | Issues {
  const to = query.to ?? (query.from && query.from > today ? query.from : today);
  const from = query.from ?? to;
  for (const [path, day] of [
    ["from", from],
    ["to", to],
  ] as const) {
    if (day < STATS_FIRST_DAY || day > STATS_LAST_DAY) {
      return [{ path, message: "a day between 2000-01-01 and 2100-12-31" }];
    }
  }
  if (from > to) return [{ path: "from", message: "from must not be after to" }];
  if (daysIn(from, to) > STATS_MAX_DAYS) {
    return [{ path: "to", message: `a period covers at most ${STATS_MAX_DAYS} days` }];
  }
  return { from, to, ...(query.category ? { categories: query.category } : {}) };
}

interface LiveOpening {
  readonly queries: number;
  readonly run: (stats: StatsService, options: AnswerOptions) => Promise<object | null>;
}

/** What Statistics asks first, keyed as the routes cache it. */
function liveOpenings(range: StatsRange): Record<string, LiveOpening> {
  return {
    network: {
      queries: STATS_READ_QUERIES.network,
      run: (stats, options) => stats.network(range, options),
    },
    "rhythm|": {
      queries: STATS_READ_QUERIES.rhythm,
      run: (stats, options) => stats.rhythm({ kind: "network" }, range, options),
    },
    "stations|": {
      queries: STATS_READ_QUERIES.stations,
      run: (stats, options) => stats.stations(null, range, options),
    },
  };
}

/**
 * `GET /api/v1/stats/...`: punctuality, cancellations and delays from the WP-2.7 rollups for
 * today, a period, a train, a line, a station and a Land, and the segment profile of a train. Read-only, cached, limited per client;
 * at most six queries run at once in the process (shared with the reliability route), each read
 * counted by the queries it runs at once; a read past them answers 503 stats_unavailable with
 * Retry-After. A failing read is logged at most once a minute.
 */
export function registerStatsRoutes(
  app: Hono,
  {
    service,
    logger,
    now = Date.now,
    elapsed = monotonicNow,
    limiter = fixedWindowLimiter({
      limit: STATS_RATE_LIMIT,
      windowMs: STATS_RATE_WINDOW_MS,
      now: elapsed,
    }),
    longLimiter = fixedWindowLimiter({
      limit: STATS_LONG_RATE_LIMIT,
      windowMs: STATS_RATE_WINDOW_MS,
      now: elapsed,
    }),
    cache = new StatsCache({ now: elapsed }),
    reads = readGate(),
    trustedProxies,
    peerAddress,
    classes,
  }: StatsRouteDependencies,
): { readonly warmLive: () => Promise<void> } {
  const clientKey = clientKeyOf({ trustedProxies, peerAddress, classes });
  const budget = classedLimiter(limiter, classes, "stats", STATS_RATE_WINDOW_MS, elapsed);
  const longBudget = classedLimiter(
    longLimiter,
    classes,
    "statsLong",
    STATS_RATE_WINDOW_MS,
    elapsed,
  );
  const limited = (context: Context, using: RateLimiter = budget) =>
    refuseOverLimit(context, using, clientKey(context));

  const logFailure = throttledLog((line) => logger.error(line), elapsed);
  const unavailable = (context: Context, error: unknown) => {
    if (!(error instanceof StatsBusyError || error instanceof SourcesLateError))
      logFailure(
        `stats request failed: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
      );
    context.header("Cache-Control", "no-store");
    context.header("Retry-After", String(RETRY_AFTER_S));
    return context.json({ error: "stats_unavailable" }, 503);
  };

  /**
   * A named client (the assistant) waits the whole deadline for the sources block and never takes a held answer
   * without it; when even that one goes without the block, it is refused (503) rather than given figures without
   * their sources.
   */
  const read = async <T extends object>(
    context: Context,
    key: string,
    ttlMs: number,
    load: (policy: SourcesPolicy) => Promise<T | null>,
  ): Promise<T | null> => {
    if (!classOf(context, classes)) return cache.read(key, ttlMs, () => load("grace"));
    let loaded = false;
    const own = () => {
      loaded = true;
      return load("deadline");
    };
    const held = await cache.read(key, ttlMs, own);
    return held === null || "sources" in held || loaded ? held : cache.reload(key, ttlMs, own);
  };

  /** Reads waiting in the line of the statistics reads, left only when every request sharing one has given up. */
  const queued = new QueuedReads();

  /** Clients with an uncached period over 31 days being read: one such read per client at a time. */
  const longReading = new Set<string>();
  const oneLongAtOnce = (context: Context) => {
    context.header("Cache-Control", "no-store");
    context.header("Retry-After", String(RETRY_AFTER_S));
    return context.json({ error: "rate_limited" }, 429);
  };
  /** For an uncached long period: the refusal, or the client now marked as reading one; null for any other read. */
  const admitLong = (
    context: Context,
    key: string,
    range: StatsRange,
  ): Response | string | null => {
    if (daysIn(range.from, range.to) <= STATS_LONG_PERIOD_DAYS || cache.holds(key)) return null;
    const client = clientKey(context);
    if (longReading.has(client)) return oneLongAtOnce(context);
    const refused = limited(context, longBudget);
    if (refused) return refused;
    longReading.add(client);
    return client;
  };

  const answer = async <T extends object>(
    context: Context,
    subject: string,
    range: StatsRange,
    queries: number,
    run: (stats: StatsService, options: AnswerOptions) => Promise<T | null>,
  ) => {
    if (!service) {
      context.header("Cache-Control", "no-store");
      return context.json({ error: "not_configured" }, 503);
    }
    const key = cacheKey(subject, range);
    const long = admitLong(context, key, range);
    if (long instanceof Response) return long;
    const longRead = long;
    const recent = range.to >= addDays(localDate(now()), -SETTLING_DAYS);
    try {
      let joined = false;
      const pending = read(context, key, recent ? RECENT_TTL_MS : SETTLED_TTL_MS, (policy) => {
        const signal = queued.open(key);
        queued.join(key, context.req.raw.signal);
        joined = true;
        const started = <W>(work: () => Promise<W>) => {
          queued.started(key, signal);
          return work();
        };
        return run(service, {
          policy,
          gate: (work) =>
            gated(reads, () => started(work), queries, { client: clientKey(context), signal }),
        }).finally(() => queued.started(key, signal));
      });
      if (!joined) queued.join(key, context.req.raw.signal);
      const body = await pending;
      if (body === null) {
        context.header("Cache-Control", "no-store");
        return context.json({ error: "not_found" }, 404);
      }
      context.header("Cache-Control", cacheControlOf(cache, key, body as object, recent));
      return context.json(body as object);
    } catch (error) {
      return unavailable(context, error);
    } finally {
      if (longRead !== null) longReading.delete(longRead);
    }
  };

  const periodOf = <S extends z.ZodType>(context: Context, schema: S) => {
    const parsed = schema.safeParse(context.req.query());
    if (!parsed.success) return { issues: issuesOf(parsed.error) };
    const query = parsed.data as z.infer<typeof statsRunQuerySchema>;
    const at = readAt(query.at, now());
    if (Array.isArray(at)) return { issues: at };
    const resolved = resolveRange(query, localDate(at.getTime()));
    if (Array.isArray(resolved)) return { issues: resolved };
    const range = query.at === undefined ? resolved : cutRange(resolved, at.getTime());
    return { range, operator: query.operator ?? null };
  };

  app.get(`${STATS_BASE_PATH}/today`, async (context) => {
    const refused = limited(context);
    if (refused) return refused;
    const parsed = statsTodayQuerySchema.safeParse(context.req.query());
    if (!parsed.success) return invalid(context, issuesOf(parsed.error));
    const at = readAt(parsed.data.at, now());
    if (Array.isArray(at)) return invalid(context, at);
    const today = localDate(at.getTime());
    const whole: StatsRange = {
      from: today,
      to: today,
      ...(parsed.data.category ? { categories: parsed.data.category } : {}),
    };
    const range = parsed.data.at === undefined ? whole : cutRange(whole, at.getTime());
    return answer(context, "network", range, STATS_READ_QUERIES.network, (stats, options) =>
      stats.network(range, options),
    );
  });

  app.get(`${STATS_BASE_PATH}/period`, async (context) => {
    const refused = limited(context);
    if (refused) return refused;
    const resolved = periodOf(context, statsPeriodQuerySchema);
    if ("issues" in resolved) return invalid(context, resolved.issues);
    return answer(
      context,
      "network",
      resolved.range,
      STATS_READ_QUERIES.network,
      (stats, options) => stats.network(resolved.range, options),
    );
  });

  app.get(`${STATS_BASE_PATH}/trains/:number`, async (context) => {
    const refused = limited(context);
    if (refused) return refused;
    const number = StatsTrainNumber.safeParse(context.req.param("number"));
    if (!number.success)
      return invalid(context, [{ path: "number", message: "letters and digits, at most 12" }]);
    const resolved = periodOf(context, statsRunQuerySchema);
    if ("issues" in resolved) return invalid(context, resolved.issues);
    return answer(
      context,
      `train|${number.data}|${resolved.operator ?? ""}`,
      resolved.range,
      STATS_READ_QUERIES.train,
      (stats, options) => stats.train(number.data, resolved.operator, resolved.range, options),
    );
  });

  app.get(`${STATS_BASE_PATH}/trains/:number/segments`, async (context) => {
    const refused = limited(context);
    if (refused) return refused;
    const number = StatsTrainNumber.safeParse(context.req.param("number"));
    if (!number.success)
      return invalid(context, [{ path: "number", message: "letters and digits, at most 12" }]);
    const resolved = periodOf(context, statsRunQuerySchema);
    if ("issues" in resolved) return invalid(context, resolved.issues);
    return answer(
      context,
      `segments|${number.data}|${resolved.operator ?? ""}`,
      resolved.range,
      STATS_READ_QUERIES.segments,
      (stats, options) =>
        stats.trainSegments(number.data, resolved.operator, resolved.range, options),
    );
  });

  app.get(`${STATS_BASE_PATH}/lines/:line`, async (context) => {
    const refused = limited(context);
    if (refused) return refused;
    const line = StatsLineName.safeParse(context.req.param("line"));
    if (!line.success) {
      return invalid(context, [
        { path: "line", message: "letters, digits, spaces, plus and hyphen, at most 16" },
      ]);
    }
    const resolved = periodOf(context, statsRunQuerySchema);
    if ("issues" in resolved) return invalid(context, resolved.issues);
    return answer(
      context,
      `line|${line.data}|${resolved.operator ?? ""}`,
      resolved.range,
      STATS_READ_QUERIES.line,
      (stats, options) => stats.line(line.data, resolved.operator, resolved.range, options),
    );
  });

  /** A period of a route that answers a row per day and hour or per station, at most `STATS_RHYTHM_MAX_DAYS` long. */
  const shortPeriodOf = <S extends z.ZodType>(context: Context, schema: S) => {
    const resolved = periodOf(context, schema);
    if ("issues" in resolved) return { issues: resolved.issues ?? [] };
    if (daysIn(resolved.range.from, resolved.range.to) <= STATS_RHYTHM_MAX_DAYS) {
      return { range: resolved.range, query: schema.parse(context.req.query()) };
    }
    const message = `a period covers at most ${STATS_RHYTHM_MAX_DAYS} days`;
    return { issues: [{ path: "to", message }] };
  };

  app.get(`${STATS_BASE_PATH}/rhythm`, async (context) => {
    const refused = limited(context);
    if (refused) return refused;
    const resolved = shortPeriodOf(context, statsRhythmQuerySchema);
    if ("issues" in resolved) return invalid(context, resolved.issues);
    const { land, station } = resolved.query;
    const target: RhythmTarget = station
      ? { kind: "station", stopPlaceId: station }
      : land
        ? { kind: "land", landCode: land }
        : { kind: "network" };
    return answer(
      context,
      `rhythm|${station ?? land ?? ""}`,
      resolved.range,
      STATS_READ_QUERIES.rhythm,
      (stats, options) => stats.rhythm(target, resolved.range, options),
    );
  });

  app.get(`${STATS_BASE_PATH}/stations`, async (context) => {
    const refused = limited(context);
    if (refused) return refused;
    const resolved = shortPeriodOf(context, statsStationsQuerySchema);
    if ("issues" in resolved) return invalid(context, resolved.issues);
    const land = resolved.query.land ?? null;
    return answer(
      context,
      `stations|${land ?? ""}`,
      resolved.range,
      STATS_READ_QUERIES.stations,
      (stats, options) => stats.stations(land, resolved.range, options),
    );
  });

  app.get(`${STATS_BASE_PATH}/stations/:id`, async (context) => {
    const refused = limited(context);
    if (refused) return refused;
    const id = z.uuid().safeParse(context.req.param("id").toLowerCase());
    if (!id.success)
      return invalid(context, [{ path: "id", message: "The station id must be a UUID." }]);
    const resolved = periodOf(context, statsPeriodQuerySchema);
    if ("issues" in resolved) return invalid(context, resolved.issues);
    return answer(
      context,
      `station|${id.data}`,
      resolved.range,
      STATS_READ_QUERIES.station,
      (stats, options) => stats.station(id.data, resolved.range, options),
    );
  });

  app.get(`${STATS_BASE_PATH}/lands/:code`, async (context) => {
    const refused = limited(context);
    if (refused) return refused;
    const code = StatsLandCode.safeParse(context.req.param("code").toUpperCase());
    if (!code.success)
      return invalid(context, [{ path: "code", message: "a Land code such as DE-BY" }]);
    const resolved = periodOf(context, statsPeriodQuerySchema);
    if ("issues" in resolved) return invalid(context, resolved.issues);
    return answer(
      context,
      `land|${code.data}`,
      resolved.range,
      STATS_READ_QUERIES.land,
      (stats, options) => stats.land(code.data, resolved.range, options),
    );
  });

  /** The gate taken only when it has room now: a warming never waits in line before a visitor. */
  const atOnce =
    (queries: number) =>
    async <T>(work: () => Promise<T>): Promise<T> => {
      if (!reads.tryEnter(queries)) throw new StatsBusyError();
      try {
        return await work();
      } finally {
        reads.leave(queries);
      }
    };

  /** Reads one answer and holds it in place of the old one only when the read succeeded. */
  const warmOne = async (subject: string, range: StatsRange, opening: LiveOpening) => {
    if (!service) return;
    const key = cacheKey(subject, range);
    try {
      const body = await opening.run(service, { policy: "grace", gate: atOnce(opening.queries) });
      await cache.reload(key, STATS_WARM_EVERY_MS, async () => body);
      if (body !== null && keptBriefly(body)) cache.shorten(key, WITHOUT_SOURCES_TTL_MS);
    } catch (error) {
      if (error instanceof StatsBusyError || error instanceof SourcesLateError) return;
      logFailure(`stats warm up failed: ${errorName(error)}`);
    }
  };

  /**
   * Reads the network figures, the rhythm and the stations of today up to the live hour, the answers Statistics asks
   * first, and holds them `STATS_WARM_EVERY_MS`, one after another and only where the gate has room.
   */
  const warmLive = async (): Promise<void> => {
    const at = now();
    const today = localDate(at);
    const range = cutRange({ from: today, to: today }, at);
    for (const [subject, opening] of Object.entries(liveOpenings(range))) {
      await warmOne(subject, range, opening);
    }
  };
  return { warmLive };
}

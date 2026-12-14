import {
  SEARCH_KINDS,
  SEARCH_LIMIT_DEFAULT,
  SEARCH_LIMIT_MAX,
  SEARCH_PATH,
  SEARCH_QUERY_MAX,
  SearchKind,
  SearchLocale,
  type SearchResponse,
  type SearchResult,
  type StationAnswer,
} from "@gerlines/schema/search";
import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  type ClientClasses,
  classedLimiter,
  clientKeyOf,
  refuseOverLimit,
} from "../client-limit.ts";
import { SEARCH_RATE_LIMIT } from "../limits.ts";
import { monotonicNow } from "../monotonic.ts";
import { readAt } from "../signals/http.ts";
import { throttledLog } from "../throttled-log.ts";
import type { TrustedProxies } from "./client-address.ts";
import { fixedWindowLimiter, type RateLimiter } from "./rate-limit.ts";
import type { SearchIndex } from "./search-index.ts";
import type { SearchService } from "./service.ts";
import { searchSources } from "./sources.ts";

export { SEARCH_RATE_LIMIT } from "../limits.ts";

const RESULT_CACHE = "public, max-age=60";
const RETRY_AFTER_S = 5;
const CONTROL = /[\p{Cc}\p{Cf}]/gu;
export const STATION_PATH = "/api/v1/stations/:id";
const STATION_CACHE = "public, max-age=300";
export const SEARCH_RATE_WINDOW_MS = 60_000;

export const searchQuerySchema = z.object({
  q: z
    .string()
    .transform((value) => value.replace(CONTROL, "").trim())
    .pipe(z.string().min(1).max(SEARCH_QUERY_MAX))
    .describe("What the visitor typed: a train number, a line, a station or a place"),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(SEARCH_LIMIT_MAX)
    .default(SEARCH_LIMIT_DEFAULT)
    .describe("Most results in the answer"),
  kinds: z
    .string()
    .transform((value) => value.split(",").map((kind) => kind.trim()))
    .pipe(z.array(SearchKind).min(1).max(SEARCH_KINDS.length))
    .optional()
    .describe("Comma list of station, train, line, place; all when left out"),
  lang: SearchLocale.default("en").describe("Language of place names"),
  at: z
    .string()
    .optional()
    .describe(
      "ISO 8601 instant with its offset that running and coming trains are ranked for, now when left out",
    ),
});

export interface SearchRouteDependencies {
  readonly service: SearchService | undefined;
  readonly logger: { error(line: string): void };
  readonly now?: () => number;
  readonly elapsed?: () => number;
  readonly limiter?: RateLimiter;
  readonly trustedProxies?: TrustedProxies;
  readonly peerAddress?: (context: Context) => string;
  readonly classes?: ClientClasses | null | undefined;
}

export { remoteAddress } from "../client-limit.ts";

/**
 * `GET /api/v1/search`: stations, trains and lines of today's timetable and places of the geo
 * base for a typed text, ranked best first. Read-only, cached for a minute, limited per client.
 */
export function registerSearchRoutes(
  app: Hono,
  {
    service,
    logger,
    now = Date.now,
    elapsed = monotonicNow,
    limiter = fixedWindowLimiter({
      limit: SEARCH_RATE_LIMIT,
      windowMs: SEARCH_RATE_WINDOW_MS,
      now: elapsed,
    }),
    trustedProxies,
    peerAddress,
    classes,
  }: SearchRouteDependencies,
): void {
  const clientKey = clientKeyOf({ trustedProxies, peerAddress, classes });
  const budget = classedLimiter(limiter, classes, "search", SEARCH_RATE_WINDOW_MS, elapsed);
  const limited = (context: Context) => refuseOverLimit(context, budget, clientKey(context));
  const logSources = throttledLog((line) => logger.error(line), elapsed);
  /** The block of an answer from `index`; none, and a line in the log, when a source cannot be named. */
  const blockOf = (results: readonly SearchResult[], index: SearchIndex, locale: SearchLocale) => {
    try {
      return searchSources(results, service?.sourcesOf(index) ?? null, {
        serviceDate: index.serviceDate,
        locale,
        place: (id) => index.place(id),
        lineSources: (id) => index.lineSourcesOf(id),
      });
    } catch (error) {
      logSources(
        `search sources block failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  };
  const unavailable = (context: Context) => {
    context.header("Cache-Control", "no-store");
    if (!service) return context.json({ error: "not_configured" }, 503);
    context.header("Retry-After", String(RETRY_AFTER_S));
    return context.json({ error: "search_unavailable" }, 503);
  };

  app.get(STATION_PATH, (context) => {
    const refused = limited(context);
    if (refused) return refused;
    const id = z.uuid().safeParse(context.req.param("id").toLowerCase());
    if (!id.success) {
      context.header("Cache-Control", "no-store");
      return context.json(
        {
          error: "invalid_request",
          issues: [{ path: "id", message: "The station id must be a UUID." }],
        },
        400,
      );
    }
    const index = service?.current();
    if (!index) return unavailable(context);
    const station = index.station(id.data);
    context.header("Cache-Control", STATION_CACHE);
    if (!station) return context.json({ error: "not_found" }, 404);
    const sources = blockOf([station], index, "de");
    const body: StationAnswer = { ...station, ...(sources ? { sources } : {}) };
    return context.json(body);
  });

  app.get(SEARCH_PATH, (context) => {
    const refused = limited(context);
    if (refused) return refused;
    const parsed = searchQuerySchema.safeParse(context.req.query());
    if (!parsed.success) {
      context.header("Cache-Control", "no-store");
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
    const index = service?.current();
    if (!index) return unavailable(context);
    const { q, limit, kinds, lang } = parsed.data;
    const at = readAt(parsed.data.at, now());
    if (Array.isArray(at)) {
      context.header("Cache-Control", "no-store");
      return context.json({ error: "invalid_request", issues: at }, 400);
    }
    const results = index.search(q, {
      limit,
      locale: lang,
      nowMs: at.getTime(),
      ...(kinds ? { kinds } : {}),
    });
    const sources = blockOf(results, index, lang);
    const body: SearchResponse = {
      query: q,
      serviceDate: index.serviceDate,
      timetableVersion: index.timetableVersion,
      results,
      ...(sources ? { sources } : {}),
    };
    context.header("Cache-Control", RESULT_CACHE);
    return context.json(body);
  });
}

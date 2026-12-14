import type { Context } from "hono";
import { z } from "zod";
import { type ClientSource, clientKeyOf, refuseOverLimit } from "../client-limit.ts";
import { monotonicNow } from "../monotonic.ts";
import { fixedWindowLimiter, type RateLimiter } from "../search/rate-limit.ts";
import { singleFlight } from "../single-flight.ts";
import { gated, READ_WAIT_MS, type ReadGate, readGate, StatsBusyError } from "../stats/reads.ts";
import { throttledLog } from "../throttled-log.ts";
import { SIGNALS_MAX_CONNECTIONS } from "./config.ts";

/** Signal and weather requests one client may make a minute, as many as the statistics routes allow. */
export const SIGNALS_RATE_LIMIT = 60;
export const SIGNALS_CACHE = "public, max-age=30";
const RETRY_AFTER_S = 5;
const EARLIEST = Date.parse("2000-01-01T00:00:00Z");
/** How far ahead `at` may lie: a warning in force tomorrow, as known now. */
export const AT_AHEAD_MAX_MS = 7 * 24 * 3_600_000;

export const stationId = z
  .string()
  .transform((value) => value.toLowerCase())
  .pipe(z.uuid());

const instant = z.iso.datetime({ offset: true });

export type Issues = { path: string; message: string }[];

export function issuesOf(error: z.ZodError): Issues {
  return error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
}

/** The instant of the answer: `at` as given, now when left out; refused before 2000 or more than 7 days ahead. */
export function readAt(value: string | undefined, now: number): Date | Issues {
  if (value === undefined) return new Date(now);
  const parsed = instant.safeParse(value);
  if (!parsed.success) {
    return [
      { path: "at", message: "an ISO 8601 instant with its offset, such as 2026-11-12T18:00:00Z" },
    ];
  }
  const at = Date.parse(parsed.data);
  if (at < EARLIEST || at > now + AT_AHEAD_MAX_MS) {
    return [{ path: "at", message: "an instant from 2000 to seven days ahead" }];
  }
  return new Date(at);
}

export interface SignalRouteBase extends ClientSource {
  readonly logger: { error(line: string): void };
  readonly now?: () => number;
  readonly elapsed?: () => number;
  readonly limiter?: RateLimiter;
  readonly reads?: ReadGate;
}

/** Limits, refusals and the read gate shared by the signal and weather routes. */
export function signalHttp({
  logger,
  now = Date.now,
  elapsed = monotonicNow,
  limiter = fixedWindowLimiter({ limit: SIGNALS_RATE_LIMIT, windowMs: 60_000, now: elapsed }),
  reads = readGate(SIGNALS_MAX_CONNECTIONS, { waitMs: READ_WAIT_MS }),
  trustedProxies,
  peerAddress,
}: SignalRouteBase) {
  const clientKey = clientKeyOf({ trustedProxies, peerAddress });
  const log = throttledLog((line) => logger.error(line), elapsed);
  const shared = singleFlight();
  const requestKey = (context: Context) => {
    const search = new URL(context.req.url).searchParams;
    search.sort();
    return `${context.req.path}?${search.toString()}`;
  };
  const nameOf = (error: unknown) => (error instanceof Error ? error.name : "Error");
  const unavailable = (context: Context, error: unknown) => {
    if (!(error instanceof StatsBusyError)) log(`signals request failed: ${nameOf(error)}`);
    context.header("Cache-Control", "no-store");
    context.header("Retry-After", String(RETRY_AFTER_S));
    return context.json({ error: "signals_unavailable" }, 503);
  };
  const broken = (context: Context, error: unknown) => {
    log(`signals answer broke its contract: ${nameOf(error)}`);
    context.header("Cache-Control", "no-store");
    return context.json({ error: "internal_error" }, 500);
  };
  const respond = <T>(
    context: Context,
    body: T | null,
    contract: { parse(value: unknown): unknown },
    refuse: (body: T) => Issues | null,
  ) => {
    if (body === null) {
      context.header("Cache-Control", SIGNALS_CACHE);
      return context.json({ error: "not_found" }, 404);
    }
    const refused = refuse(body);
    if (refused) {
      context.header("Cache-Control", "no-store");
      return context.json({ error: "invalid_request", issues: refused }, 400);
    }
    try {
      contract.parse(body);
    } catch (error) {
      return broken(context, error);
    }
    context.header("Cache-Control", SIGNALS_CACHE);
    return context.json(body as object);
  };
  return {
    now,
    limited: (context: Context) => refuseOverLimit(context, limiter, clientKey(context)),
    invalid(context: Context, issues: Issues) {
      context.header("Cache-Control", "no-store");
      return context.json({ error: "invalid_request", issues }, 400);
    },
    notConfigured(context: Context) {
      context.header("Cache-Control", "no-store");
      return context.json({ error: "not_configured" }, 503);
    },
    notFound(context: Context) {
      context.header("Cache-Control", SIGNALS_CACHE);
      return context.json({ error: "not_found" }, 404);
    },
    /** Runs the read inside the gate; a full gate or a failing database answers 503 with Retry-After. */
    async answer<T>(
      context: Context,
      read: () => Promise<T | null>,
      contract: { parse(value: unknown): unknown },
      refuse: (body: T) => Issues | null = () => null,
    ) {
      let body: T | null;
      try {
        body = await shared.run(requestKey(context), () =>
          gated(reads, read, 1, { client: clientKey(context) }),
        );
      } catch (error) {
        return unavailable(context, error);
      }
      return respond(context, body, contract, refuse);
    },
    /** A database read inside the gate, for a route whose answer also waits on another server (`answerOpen`). */
    gated: <T>(read: () => Promise<T>) => gated(reads, read),
    /** As `answer` for a read that gates its own database reads with `gated`, so no slot is held while it waits elsewhere. */
    async answerOpen<T>(
      context: Context,
      read: () => Promise<T | null>,
      contract: { parse(value: unknown): unknown },
    ) {
      let body: T | null;
      try {
        body = await read();
      } catch (error) {
        return unavailable(context, error);
      }
      return respond(context, body, contract, () => null);
    },
  };
}

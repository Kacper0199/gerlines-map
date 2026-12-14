import { z } from "zod";
import { nodeHttpFetch } from "./http-fetch.ts";

const placeSchema = z.object({
  name: z.string(),
  stopId: z.string().optional(),
  /** Read for via stops only; a malformed one is dropped rather than failing the answer. */
  parentId: z.string().optional().catch(undefined),
  lat: z.number(),
  lon: z.number(),
  arrival: z.string().optional(),
  departure: z.string().optional(),
  scheduledArrival: z.string().optional(),
  scheduledDeparture: z.string().optional(),
  track: z.string().optional(),
  scheduledTrack: z.string().optional(),
  cancelled: z.boolean().optional(),
});

/**
 * The stops a train calls at within a leg, read only to place a via stop: a stop that does not
 * parse is left out and a list that is not one reads as none, so no v1 answer fails on them.
 */
const lenientStops = z
  .array(z.unknown())
  .nullish()
  .catch(null)
  .transform((stops) =>
    stops == null
      ? stops
      : stops.flatMap((stop) => {
          const parsed = placeSchema.safeParse(stop);
          return parsed.success ? [parsed.data] : [];
        }),
  );

const legSchema = z.object({
  mode: z.string(),
  from: placeSchema,
  to: placeSchema,
  duration: z.number(),
  startTime: z.string(),
  endTime: z.string(),
  scheduledStartTime: z.string(),
  scheduledEndTime: z.string(),
  realTime: z.boolean(),
  headsign: z.string().optional(),
  tripTo: placeSchema.optional(),
  routeType: z.number().int().optional(),
  routeId: z.string().optional(),
  agencyName: z.string().optional(),
  tripId: z.string().optional(),
  routeShortName: z.string().optional(),
  tripShortName: z.string().optional(),
  displayName: z.string().optional(),
  cancelled: z.boolean().optional(),
  interlineWithPreviousLeg: z.boolean().optional(),
  distance: z.number().optional(),
  intermediateStops: lenientStops.optional(),
  legGeometry: z
    .object({ points: z.string(), precision: z.number().int(), length: z.number().int() })
    .optional(),
});

const itinerarySchema = z.object({
  duration: z.number(),
  startTime: z.string(),
  endTime: z.string(),
  transfers: z.number().int(),
  legs: z.array(legSchema),
});

export const planResponseSchema = z.object({
  itineraries: z.array(itinerarySchema),
  previousPageCursor: z.string().optional(),
  nextPageCursor: z.string().optional(),
});

/** Only what the reach answer uses of each of the tens of thousands of places. */
const reachableSchema = z.object({
  all: z.array(
    z.object({
      place: z.object({ stopId: z.string().optional() }),
      duration: z.number().int(),
      k: z.number().int(),
    }),
  ),
});

export type MotisReachable = z.infer<typeof reachableSchema>;
export type MotisPlace = z.infer<typeof placeSchema>;
export type MotisLeg = z.infer<typeof legSchema>;
export type MotisItinerary = z.infer<typeof itinerarySchema>;
export type PlanResponse = z.infer<typeof planResponseSchema>;

export interface PlanRequest {
  readonly fromPlace: string;
  readonly toPlace: string;
  readonly time: string;
  readonly arriveBy: boolean;
  readonly transitModes?: readonly string[] | undefined;
  readonly numItineraries: number;
  readonly maxTransfers?: number | undefined;
  readonly pageCursor?: string | undefined;
  /** Asks MOTIS for each transit leg's line on the track; transfer lines stay empty. */
  readonly detailedLegs?: boolean | undefined;
  /** Stops the journey must pass, in order, at most two, each with its stay in minutes. */
  readonly via?: readonly string[] | undefined;
  readonly viaMinimumStay?: readonly number[] | undefined;
  /** Minutes added to every change. */
  readonly additionalTransferTime?: number | undefined;
  readonly pedestrianProfile?: "FOOT" | "WHEELCHAIR" | undefined;
  readonly requireBikeTransport?: boolean | undefined;
  /** Gives up sooner than the client's plan timeout; never sent to MOTIS. */
  readonly timeoutMs?: number | undefined;
  /** Aborts the call when the caller goes away, beside the timeout; never sent to MOTIS. */
  readonly signal?: AbortSignal | undefined;
}

export interface ReachRequest {
  readonly place: string;
  readonly time: string;
  readonly maxMinutes: number;
  readonly transitModes: readonly string[];
  /** Gives up sooner than REACH_TIMEOUT_MS; never sent to MOTIS. */
  readonly timeoutMs?: number | undefined;
}

export interface RouterHealth {
  readonly ok: boolean;
  readonly latencyMs: number;
}

export interface RouterClient {
  plan(request: PlanRequest): Promise<PlanResponse>;
  /** Every stop reached from one place within a time (MOTIS one-to-all); a client without it answers no reach. */
  reach?(request: ReachRequest): Promise<MotisReachable>;
  health(): Promise<RouterHealth>;
}

export class RouterUnavailableError extends Error {
  override readonly name = "RouterUnavailableError";
}

export class RouterBusyError extends Error {
  override readonly name = "RouterBusyError";
}

export class RouterRejectedError extends Error {
  override readonly name = "RouterRejectedError";
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface RouterClientOptions {
  readonly baseUrl: string;
  readonly userAgent: string;
  readonly fetch?: typeof fetch;
  readonly planTimeoutMs?: number;
  readonly healthTimeoutMs?: number;
  readonly now?: () => number;
}

/** How long the router may take for one reach in all (every call it makes), one plan and one health check. */
export const REACH_TIMEOUT_MS = 10_000;
export const PLAN_TIMEOUT_MS = 20_000;
export const HEALTH_TIMEOUT_MS = 3_000;

const errorBodySchema = z.object({ error: z.string() });

function planUrl(baseUrl: string, request: PlanRequest): URL {
  const url = new URL("/api/v6/plan", baseUrl);
  const params = url.searchParams;
  params.set("fromPlace", request.fromPlace);
  params.set("toPlace", request.toPlace);
  params.set("time", request.time);
  params.set("arriveBy", String(request.arriveBy));
  if (request.transitModes) {
    params.set("transitModes", request.transitModes.join(","));
  }
  params.set("directModes", "");
  params.set("numItineraries", String(request.numItineraries));
  if (request.maxTransfers !== undefined) {
    params.set("maxTransfers", String(request.maxTransfers));
  }
  params.set("detailedLegs", String(request.detailedLegs ?? false));
  if (request.detailedLegs) {
    params.set("detailedTransfers", "false");
  }
  params.set("joinInterlinedLegs", "false");
  if (request.pageCursor) {
    params.set("pageCursor", request.pageCursor);
  }
  if (request.via && request.via.length > 0) {
    params.set("via", request.via.join(","));
    params.set("viaMinimumStay", (request.viaMinimumStay ?? request.via.map(() => 0)).join(","));
  }
  if (request.additionalTransferTime !== undefined) {
    params.set("additionalTransferTime", String(request.additionalTransferTime));
  }
  if (request.pedestrianProfile !== undefined) {
    params.set("pedestrianProfile", request.pedestrianProfile);
  }
  if (request.requireBikeTransport !== undefined) {
    params.set("requireBikeTransport", String(request.requireBikeTransport));
  }
  return url;
}

function reachUrl(baseUrl: string, request: ReachRequest): URL {
  const url = new URL("/api/v1/one-to-all", baseUrl);
  url.searchParams.set("one", request.place);
  url.searchParams.set("time", request.time);
  url.searchParams.set("maxTravelTime", String(request.maxMinutes));
  url.searchParams.set("transitModes", request.transitModes.join(","));
  return url;
}

async function rejection(response: Response): Promise<RouterRejectedError> {
  const parsed = errorBodySchema.safeParse(await response.json().catch(() => undefined));
  const message = parsed.success ? parsed.data.error : `MOTIS answered ${response.status}`;
  return new RouterRejectedError(response.status, message);
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const code = (error as { code?: unknown }).code;
  const text = `${error.name}${typeof code === "string" ? ` ${code}` : ""}: ${error.message}`;
  return error.cause === undefined ? text : `${text} (cause ${describe(error.cause)})`;
}

export function createRouterClient({
  baseUrl,
  userAgent,
  fetch: fetchImpl = nodeHttpFetch as typeof fetch,
  planTimeoutMs = PLAN_TIMEOUT_MS,
  healthTimeoutMs = HEALTH_TIMEOUT_MS,
  now = performance.now.bind(performance),
}: RouterClientOptions): RouterClient {
  const headers = { Accept: "application/json", "User-Agent": userAgent };

  async function get(url: URL, timeoutMs: number, caller?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = caller ? AbortSignal.any([timeout, caller]) : timeout;
    try {
      return await fetchImpl(url, { headers, signal });
    } catch (error) {
      throw new RouterUnavailableError(`MOTIS did not answer: ${describe(error)}`);
    }
  }

  async function read<T>(
    url: URL,
    schema: z.ZodType<T>,
    timeoutMs: number,
    caller?: AbortSignal,
  ): Promise<T> {
    const response = await get(url, timeoutMs, caller);
    if (response.status >= 400 && response.status < 500) {
      throw await rejection(response);
    }
    if (!response.ok) {
      throw new RouterUnavailableError(`MOTIS answered ${response.status}`);
    }
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) {
      throw new RouterUnavailableError(
        `MOTIS ${url.pathname.split("/").at(-1)} answer has an unexpected shape: ${parsed.error.message}`,
      );
    }
    return parsed.data;
  }

  return {
    plan(request) {
      const timeoutMs = Math.min(request.timeoutMs ?? planTimeoutMs, planTimeoutMs);
      return read(planUrl(baseUrl, request), planResponseSchema, timeoutMs, request.signal);
    },

    reach: (request) =>
      read(
        reachUrl(baseUrl, request),
        reachableSchema,
        Math.min(request.timeoutMs ?? REACH_TIMEOUT_MS, REACH_TIMEOUT_MS),
      ),

    async health() {
      const started = now();
      try {
        const response = await get(new URL("/api/v1/health", baseUrl), healthTimeoutMs);
        await response.body?.cancel();
        return { ok: response.ok, latencyMs: Math.round(now() - started) };
      } catch {
        return { ok: false, latencyMs: Math.round(now() - started) };
      }
    },
  };
}

export const MAX_REACH_CALLS_IN_FLIGHT = 2;

/** Reach calls take the slots of the plan calls, at most two of them at once. */
export function limitPlansInFlight(client: RouterClient, maxInFlight: number): RouterClient {
  let inFlight = 0;
  let reaching = 0;
  async function inSlot<T>(call: () => Promise<T>): Promise<T> {
    if (inFlight >= maxInFlight) {
      throw new RouterBusyError(
        `${inFlight} MOTIS plan calls in flight, the limit is ${maxInFlight}`,
      );
    }
    inFlight += 1;
    try {
      return await call();
    } finally {
      inFlight -= 1;
    }
  }
  const limited: RouterClient = {
    plan: (request) => inSlot(() => client.plan(request)),
    health: () => client.health(),
  };
  const { reach } = client;
  if (!reach) return limited;
  return {
    ...limited,
    async reach(request) {
      if (reaching >= MAX_REACH_CALLS_IN_FLIGHT) {
        throw new RouterBusyError(`${reaching} MOTIS reach calls in flight`);
      }
      reaching += 1;
      try {
        return await inSlot(() => reach(request));
      } finally {
        reaching -= 1;
      }
    },
  };
}

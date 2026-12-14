import {
  JOURNEY_RELIABILITY_PATH,
  JOURNEY_RELIABILITY_TRAINS_MAX,
  JOURNEYS_PATH,
} from "@gerlines/schema/constants";
import type {
  JourneyReliabilityResponse,
  JourneysResponse,
  TransitLeg,
} from "@gerlines/schema/journeys";
import { loadJourneysSchema } from "../schema-loaders.ts";
import type { FetchLike } from "../search/search-client.ts";
import {
  PLANNER_CATEGORIES,
  type PlannerCategory,
  type PlannerPreset,
  type TransferBuffer,
} from "./planner-url.ts";

export interface JourneySearch {
  readonly from: string;
  readonly to: string;
  /** An ISO instant; the API answers for now when it is null. */
  readonly time: string | null;
  /** The instant the map shows: the realtime of the trains is known at it and nothing later is used. */
  readonly at?: string | null;
  readonly arriveBy: boolean;
  /** Null for every kind of train; buses in place of trains always come along, other buses and coaches never. */
  readonly categories: readonly PlannerCategory[] | null;
  readonly operator: string | null;
  /** The stop id of one stop on the way, and the minutes to stay there at least. */
  readonly via?: string | null;
  readonly viaStay?: number;
  readonly preset?: PlannerPreset;
  readonly transferBuffer?: TransferBuffer;
  readonly maxChanges?: number;
  readonly cursor?: string | undefined;
}

export const JOURNEY_RESULTS = 5;

export type JourneyError = "busy" | "stop" | "rejected" | "limited" | "invalid" | "unavailable";

export type JourneysFetch =
  | { readonly kind: "ok"; readonly response: JourneysResponse }
  | {
      readonly kind: "error";
      readonly error: JourneyError;
      /** Set when the API asks this client to wait (429 client_busy): worth one more try. */
      readonly retryAfterS?: number;
    };

export type ReliabilityFetch =
  | { readonly kind: "ok"; readonly response: JourneyReliabilityResponse }
  | { readonly kind: "error" };

export function journeysUrl(search: JourneySearch): string {
  const params = new URLSearchParams({ from: search.from, to: search.to });
  if (search.cursor) {
    params.set("cursor", search.cursor);
  } else if (search.time) {
    params.set("time", search.time);
  }
  if (search.at) params.set("at", search.at);
  if (search.arriveBy) params.set("arriveBy", "true");
  params.set("categories", (search.categories ?? PLANNER_CATEGORIES).join(","));
  params.set("replacementBuses", "true");
  if (search.operator) params.set("operators", search.operator);
  if (search.via) {
    params.set("via", search.via);
    params.set("viaStay", String(search.viaStay ?? 0));
  }
  if (search.preset && search.preset !== "all") params.set("preset", search.preset);
  if (search.transferBuffer) params.set("transferBuffer", String(search.transferBuffer));
  if (search.maxChanges !== undefined) params.set("maxChanges", String(search.maxChanges));
  params.set("results", String(JOURNEY_RESULTS));
  params.set("geometry", "true");
  return `${JOURNEYS_PATH}?${params}`;
}

const ERRORS_BY_STATUS: Readonly<Record<number, JourneyError>> = {
  400: "invalid",
  404: "stop",
  422: "rejected",
  429: "limited",
};

async function getJson(
  fetch: FetchLike,
  url: string,
  signal: AbortSignal | undefined,
): Promise<{
  status: number;
  body: unknown;
  code: string | null;
  retryAfterS: number | null;
} | null> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
  const body: unknown = await response.json().catch(() => null);
  const code =
    typeof body === "object" &&
    body !== null &&
    typeof (body as { error?: unknown }).error === "string"
      ? (body as { error: string }).error
      : null;
  const wait = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
  return {
    status: response.status,
    body,
    code,
    retryAfterS: Number.isFinite(wait) && wait >= 0 ? wait : null,
  };
}

export async function fetchJourneys(
  search: JourneySearch,
  { fetch, signal }: { fetch: FetchLike; signal?: AbortSignal },
): Promise<JourneysFetch> {
  const schema = loadJourneysSchema().catch(() => null);
  const answer = await getJson(fetch, journeysUrl(search), signal);
  if (answer === null) return { kind: "error", error: "unavailable" };
  if (answer.status === 200) {
    const loaded = await schema;
    if (loaded === null) return { kind: "error", error: "unavailable" };
    const parsed = loaded.JourneysResponse.safeParse(answer.body);
    return parsed.success
      ? { kind: "ok", response: parsed.data }
      : { kind: "error", error: "unavailable" };
  }
  if (answer.status === 503 && answer.code === "router_busy")
    return { kind: "error", error: "busy" };
  if (answer.status === 429 && answer.code === "client_busy")
    return { kind: "error", error: "busy", retryAfterS: answer.retryAfterS ?? 1 };
  return { kind: "error", error: ERRORS_BY_STATUS[answer.status] ?? "unavailable" };
}

const TRAIN_NUMBER = /^[0-9A-Za-z]{1,12}$/;
const OPERATOR_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,&()'+-]{0,79}$/u;

/** The reliability key of a leg (category~number~operator), or null when it has no usable number. */
export function reliabilityKeyOf(leg: TransitLeg): string | null {
  if (!(leg.tripNumber && TRAIN_NUMBER.test(leg.tripNumber))) return null;
  const operator = leg.operator?.trim() ?? "";
  const named = operator !== "" && OPERATOR_NAME.test(operator) ? `~${operator}` : "";
  return `${leg.category}~${leg.tripNumber}${named}`;
}

/** The punctuality of the trains over the 30 days up to `at`, the instant the map shows; up to now without it. */
export function reliabilityUrl(keys: readonly string[], at: string | null = null): string {
  const params = new URLSearchParams();
  for (const key of keys.slice(0, JOURNEY_RELIABILITY_TRAINS_MAX)) params.append("train", key);
  if (at !== null) params.set("at", at);
  return `${JOURNEY_RELIABILITY_PATH}?${params}`;
}

export async function fetchReliability(
  keys: readonly string[],
  { fetch, signal, at = null }: { fetch: FetchLike; signal?: AbortSignal; at?: string | null },
): Promise<ReliabilityFetch> {
  const schema = loadJourneysSchema().catch(() => null);
  const answer = await getJson(fetch, reliabilityUrl(keys, at), signal).catch(() => null);
  if (answer === null || answer.status !== 200) return { kind: "error" };
  const loaded = await schema;
  if (loaded === null) return { kind: "error" };
  const parsed = loaded.JourneyReliabilityResponse.safeParse(answer.body);
  return parsed.success ? { kind: "ok", response: parsed.data } : { kind: "error" };
}

/** Paths and limits the page needs before any answer is parsed; this module imports no schema library. */

export const SEARCH_QUERY_MAX = 80;
export const SEARCH_PATH = "/api/v1/search";
export const SEARCH_LOCALES = ["en", "de", "pl"] as const;
export type SearchLocaleCode = (typeof SEARCH_LOCALES)[number];

/** Place names and search aliases exist in English, German and Polish; every other interface language searches in English. */
export function searchLocaleFor(locale: string): SearchLocaleCode {
  return SEARCH_LOCALES.find((candidate) => candidate === locale) ?? "en";
}

export const JOURNEYS_PATH = "/api/v1/journeys";
export const JOURNEY_RELIABILITY_PATH = "/api/v1/journeys/reliability";
export const JOURNEY_OPERATOR_TERMS_MAX = 5;
export const JOURNEY_OPERATOR_TERM_MIN = 2;
export const JOURNEY_OPERATOR_TERM_MAX = 40;
export const JOURNEY_RELIABILITY_TRAINS_MAX = 30;

/** The longest travel time of a reach; the address of the page reads it. */
export const REACH_MAX_MINUTES = 360;

/** Longest period one request may cover, in service days. */
export const STATS_MAX_DAYS = 366;

/** The detail kept live, or with `atMs` the detail rebuilt from the recorded history as of that instant. */
export function trainDetailPath(tripInstanceId: string, atMs: number | null = null): string {
  const path = `/api/v1/trains/${encodeURIComponent(tripInstanceId)}`;
  return atMs === null ? path : `${path}?at=${encodeURIComponent(new Date(atMs).toISOString())}`;
}

export function liveKeyPath(frameKey: number): string {
  return `/api/v1/live/keys/${frameKey}`;
}

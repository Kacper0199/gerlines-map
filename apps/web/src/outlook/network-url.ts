import { NETWORK_OUTLOOK_PATH } from "@gerlines/schema/outlooks";

export const HOUR_MS = 3_600_000;

/** The outlook for the instant the map shows, asked again once an hour of that clock. */
export function networkUrl(shownAt: number | null): string {
  if (shownAt === null) return NETWORK_OUTLOOK_PATH;
  return `${NETWORK_OUTLOOK_PATH}?${new URLSearchParams({ at: new Date(shownAt).toISOString() })}`;
}

/** `?at=2026-11-05T14:23:10Z`: the moment of a playback, in UTC to the second. */
export const AT_PARAM = "at";

/** How far back the playback service reaches and how long after its end an hour is played (its default limits). */
export const PLAYBACK_REACH = { maxAgeSeconds: 7 * 86_400, settleSeconds: 1_800 } as const;
const HOUR_S = 3_600;

export type MomentRefusal = "too_old";

/**
 * Whether the service would refuse the moment as too old, judged without asking it: its clock is never behind the
 * map's instant, so an hour older than the reach before that instant is too old. `undefined` until the map has an
 * instant. A moment too new to play is left to the service, which refuses it on its own clock (not settled): the
 * device's clock is not the world's.
 */
export function refusalOf(at: number, mapInstant: number | null): MomentRefusal | null | undefined {
  if (mapInstant === null) return undefined;
  const start = Math.floor(at / HOUR_S) * HOUR_S;
  return start < mapInstant - PLAYBACK_REACH.maxAgeSeconds ? "too_old" : null;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;

/** Unix seconds of an `at` value, null when it is not a real UTC moment in that form. */
export function parseAt(value: string | null): number | null {
  const match = value === null ? null : ISO.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const date = new Date(ms);
  const real =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second;
  return real && Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export function formatAt(seconds: number): string {
  return `${new Date(seconds * 1000).toISOString().slice(0, 19)}Z`;
}

export function atOf(search: string): number | null {
  return parseAt(new URLSearchParams(search).get(AT_PARAM));
}

/** The address search with the moment written in (or taken out), every other parameter as it was. */
export function writeAt(search: string, at: number | null): string {
  const params = new URLSearchParams(search);
  params.delete(AT_PARAM);
  const rest = params.toString();
  const moment = at === null ? "" : `${AT_PARAM}=${formatAt(at)}`;
  const query = [rest, moment].filter((part) => part !== "").join("&");
  return query === "" ? "" : `?${query}`;
}

/** The address search without the moment; every other parameter stays as it was written, in its place. */
export function withoutAt(search: string): string {
  const parts = search
    .replace(/^\?/, "")
    .split("&")
    .filter((part) => part !== "" && part.split("=")[0] !== AT_PARAM);
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

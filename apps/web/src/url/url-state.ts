import { REACH_MAX_MINUTES } from "@gerlines/schema/constants";
import { TRAIN_PARAM } from "../components/train/card/share.ts";
import { LINE_PARAM, parseLinesAddress } from "../lines/address.ts";
import { isLandCode, type LandCode } from "../map/style/map-styles.ts";
import { AT_PARAM, atOf } from "../playback/playback-url.ts";
import { REACH_STEP_MINUTES } from "../reach/steps.ts";
import type { Camera } from "../state/place-store.ts";

export const URL_PARAMS = {
  train: TRAIN_PARAM,
  station: "station",
  land: "land",
  map: "map",
  reach: "reach",
} as const;

/** The view and selection a link holds, next to the visit settings it leaves alone (lang, theme). */
export interface UrlView {
  readonly train: string | null;
  readonly station: string | null;
  readonly land: LandCode | null;
  readonly camera: Camera | null;
  /** Minutes of the station's open reach; absent while it is closed. */
  readonly reach?: number;
  /** A station the address names in a form no station has; the card says it is not found. */
  readonly unreadStation?: string;
}

export const EMPTY_VIEW: UrlView = { train: null, station: null, land: null, camera: null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MIN_ZOOM = 3.5;
const MAX_ZOOM = 17;

/** The id a train or station parameter holds, lowercased; null for anything that is not one. */
export function uuidOf(value: string | null): string | null {
  const lower = value?.trim().toLowerCase() ?? null;
  return lower !== null && UUID.test(lower) ? lower : null;
}

/** `map=<zoom>,<lat>,<lon>`; anything out of range or malformed reads as no camera. */
export function parseCamera(value: string | null): Camera | null {
  const parts = value?.split(",").map((part) => part.trim()) ?? [];
  if (parts.length !== 3 || parts.some((part) => !/^-?\d+(\.\d+)?$/.test(part))) return null;
  const [zoom, lat, lon] = parts.map(Number) as [number, number, number];
  const valid = zoom >= MIN_ZOOM && zoom <= MAX_ZOOM && Math.abs(lat) <= 85 && Math.abs(lon) <= 180;
  return valid ? { zoom, lat, lon } : null;
}

export function formatCamera(camera: Camera): string {
  return `${camera.zoom.toFixed(2)},${camera.lat.toFixed(5)},${camera.lon.toFixed(5)}`;
}

function parseReach(value: string | null): number | null {
  if (value === null || !/^\d{1,3}$/.test(value)) return null;
  const stepped = Math.round(Number(value) / REACH_STEP_MINUTES) * REACH_STEP_MINUTES;
  return Math.min(REACH_MAX_MINUTES, Math.max(REACH_STEP_MINUTES, stepped));
}

export function parseUrlView(search: string): UrlView {
  const params = new URLSearchParams(search);
  const land = params.get(URL_PARAMS.land)?.toUpperCase() ?? null;
  const train = uuidOf(params.get(URL_PARAMS.train));
  const station = train === null ? uuidOf(params.get(URL_PARAMS.station)) : null;
  const reach = station === null ? null : parseReach(params.get(URL_PARAMS.reach));
  const named = params.get(URL_PARAMS.station)?.trim() ?? "";
  const unread = !params.has(URL_PARAMS.train) && station === null && named !== "";
  return {
    train,
    station,
    land: isLandCode(land) ? land : null,
    camera: parseCamera(params.get(URL_PARAMS.map)),
    ...(reach === null ? {} : { reach }),
    ...(unread ? { unreadStation: named } : {}),
  };
}

/**
 * The address search without the view parameters it names but the app cannot read (a malformed train, station, Land,
 * camera, reach, moment or line); every other parameter stays as it was, in its place.
 */
export function readableSearch(search: string): string {
  const params = new URLSearchParams(search);
  const view = parseUrlView(search);
  const unreadable = [
    view.train === null && URL_PARAMS.train,
    view.station === null && URL_PARAMS.station,
    view.land === null && URL_PARAMS.land,
    view.camera === null && URL_PARAMS.map,
    view.reach === undefined && URL_PARAMS.reach,
    atOf(search) === null && AT_PARAM,
    parseLinesAddress(search).lineId === null && LINE_PARAM,
  ].filter((name): name is string => name !== false && params.has(name));
  if (unreadable.length === 0) return search;
  for (const name of unreadable) params.delete(name);
  const query = params.toString();
  return query === "" ? "" : `?${query}`;
}

/** The address search with this view written in; every other parameter stays as it was. */
export function writeUrlView(search: string, view: UrlView): string {
  const params = new URLSearchParams(search);
  for (const name of Object.values(URL_PARAMS)) params.delete(name);
  if (view.train !== null) params.set(URL_PARAMS.train, view.train);
  else if (view.station !== null) {
    params.set(URL_PARAMS.station, view.station);
    if (view.reach !== undefined) params.set(URL_PARAMS.reach, String(view.reach));
  }
  if (view.land !== null) params.set(URL_PARAMS.land, view.land);
  const rest = params.toString();
  const map = view.camera === null ? "" : `${URL_PARAMS.map}=${formatCamera(view.camera)}`;
  const query = [rest, map].filter((part) => part !== "").join("&");
  return query === "" ? "" : `?${query}`;
}

export function sameSelection(a: UrlView, b: UrlView): boolean {
  return (
    a.train === b.train &&
    a.station === b.station &&
    a.land === b.land &&
    (a.reach === undefined) === (b.reach === undefined)
  );
}

import {
  JOURNEY_OPERATOR_TERM_MAX,
  JOURNEY_OPERATOR_TERM_MIN,
  JOURNEY_OPERATOR_TERMS_MAX,
} from "@gerlines/schema/constants";
import { isBerlinLocal } from "./berlin-time.ts";
import { JOURNEY_ORDERS, type JourneyOrder } from "./reliable-order.ts";

export const PLANNER_CATEGORIES = ["hsr", "ld", "night", "rfast", "reg", "sbahn"] as const;
export type PlannerCategory = (typeof PLANNER_CATEGORIES)[number];

/** The presets and transfer buffers of the journeys API, and the stays the form steps through in minutes. */
export const PLANNER_PRESETS = ["all", "regional", "fast"] as const;
export type PlannerPreset = (typeof PLANNER_PRESETS)[number];
export const TRANSFER_BUFFERS = [0, 5, 10] as const;
export type TransferBuffer = (typeof TRANSFER_BUFFERS)[number];
export const VIA_STAYS = [0, 15, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720] as const;
export const VIA_STAY_MAX = 720;

export const PLANNER_PARAMS = {
  open: "plan",
  from: "jfrom",
  to: "jto",
  time: "jtime",
  arriveBy: "jarr",
  categories: "jcat",
  operator: "jop",
  via: "jvia",
  viaStay: "jstay",
  preset: "jpre",
  transferBuffer: "jbuf",
  order: "jsort",
  selected: "jsel",
} as const;

/** The planner a link holds: the stations by stop place id, the Berlin wall clock time, the filters, the shown journey. */
export interface PlannerUrl {
  readonly open: boolean;
  readonly from: string | null;
  readonly to: string | null;
  readonly time: string | null;
  readonly arriveBy: boolean;
  readonly categories: readonly PlannerCategory[] | null;
  readonly operator: string | null;
  /** One stop on the way by stop place id, and the minutes to stay there at least. */
  readonly via: string | null;
  readonly viaStay: number;
  readonly preset: PlannerPreset;
  readonly transferBuffer: TransferBuffer;
  /** How the found journeys are listed; like the shown journey it asks for no new search. */
  readonly order: JourneyOrder;
  readonly selected: string | null;
}

export const CLOSED_PLANNER: PlannerUrl = {
  open: false,
  from: null,
  to: null,
  time: null,
  arriveBy: false,
  categories: null,
  operator: null,
  via: null,
  viaStay: 0,
  preset: "all",
  transferBuffer: 0,
  order: "departure",
  selected: null,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const JOURNEY_ID = /^[0-9a-f]{16}$/;
const OPERATOR_TERM = new RegExp(
  `^[\\p{L}\\p{N}][\\p{L}\\p{N} .&-]{${JOURNEY_OPERATOR_TERM_MIN - 1},${JOURNEY_OPERATOR_TERM_MAX - 1}}$`,
  "u",
);

/** A comma list of operator names, read as the journeys API reads its `operators` parameter. */
function operatorOf(value: string | undefined): string | null {
  const text = value?.trim() ?? "";
  if (text === "") return null;
  const terms = text.split(",").map((term) => term.trim());
  return terms.length <= JOURNEY_OPERATOR_TERMS_MAX &&
    terms.every((term) => OPERATOR_TERM.test(term))
    ? text
    : null;
}
const CATEGORY_SET: ReadonlySet<string> = new Set(PLANNER_CATEGORIES);

function uuidOf(value: string | null): string | null {
  const lower = value?.trim().toLowerCase() ?? null;
  return lower !== null && UUID.test(lower) ? lower : null;
}

function categoriesOf(value: string | null): PlannerCategory[] | null {
  if (value === null) return null;
  const listed = PLANNER_CATEGORIES.filter((category) =>
    value.split(",").some((part) => part.trim() === category),
  );
  const unknown = value.split(",").some((part) => !CATEGORY_SET.has(part.trim()));
  return listed.length === 0 || unknown || listed.length === PLANNER_CATEGORIES.length
    ? null
    : listed;
}

function oneOf<T>(values: readonly T[], text: string | null, fallback: T): T {
  return values.find((value) => String(value) === text) ?? fallback;
}

function stayOf(text: string | null): number {
  const minutes = text !== null && /^\d{1,3}$/.test(text) ? Number(text) : 0;
  return minutes <= VIA_STAY_MAX ? minutes : 0;
}

/**
 * Reads the planner from an address. Without `plan=1` the planner is closed, and the other
 * parameters are a search another panel set aside, back when the planner opens.
 */
export function parsePlannerUrl(search: string): PlannerUrl {
  const params = new URLSearchParams(search);
  const time = params.get(PLANNER_PARAMS.time);
  const operator = operatorOf(params.get(PLANNER_PARAMS.operator) ?? undefined);
  const selected = params.get(PLANNER_PARAMS.selected);
  const via = uuidOf(params.get(PLANNER_PARAMS.via));
  return {
    open: params.get(PLANNER_PARAMS.open) === "1",
    from: uuidOf(params.get(PLANNER_PARAMS.from)),
    to: uuidOf(params.get(PLANNER_PARAMS.to)),
    time: time !== null && isBerlinLocal(time) ? time : null,
    arriveBy: params.get(PLANNER_PARAMS.arriveBy) === "1",
    categories: categoriesOf(params.get(PLANNER_PARAMS.categories)),
    operator,
    via,
    viaStay: via === null ? 0 : stayOf(params.get(PLANNER_PARAMS.viaStay)),
    preset: oneOf(PLANNER_PRESETS, params.get(PLANNER_PARAMS.preset), "all"),
    transferBuffer: oneOf(TRANSFER_BUFFERS, params.get(PLANNER_PARAMS.transferBuffer), 0),
    order: oneOf(JOURNEY_ORDERS, params.get(PLANNER_PARAMS.order), "departure"),
    selected: selected !== null && JOURNEY_ID.test(selected) ? selected : null,
  };
}

const FLAG = (text: string) => text === "1";
const READABLE: Readonly<Record<string, (text: string, params: URLSearchParams) => boolean>> = {
  [PLANNER_PARAMS.open]: FLAG,
  [PLANNER_PARAMS.from]: (text) => uuidOf(text) !== null,
  [PLANNER_PARAMS.to]: (text) => uuidOf(text) !== null,
  [PLANNER_PARAMS.time]: isBerlinLocal,
  [PLANNER_PARAMS.arriveBy]: FLAG,
  [PLANNER_PARAMS.categories]: (text) =>
    text.split(",").every((part) => CATEGORY_SET.has(part.trim())),
  [PLANNER_PARAMS.operator]: (text) => operatorOf(text) !== null,
  [PLANNER_PARAMS.via]: (text) => uuidOf(text) !== null,
  [PLANNER_PARAMS.viaStay]: (text, params) =>
    uuidOf(params.get(PLANNER_PARAMS.via)) !== null &&
    /^\d{1,3}$/.test(text) &&
    Number(text) <= VIA_STAY_MAX,
  [PLANNER_PARAMS.preset]: (text) => PLANNER_PRESETS.some((value) => value === text),
  [PLANNER_PARAMS.transferBuffer]: (text) =>
    TRANSFER_BUFFERS.some((value) => String(value) === text),
  [PLANNER_PARAMS.order]: (text) => JOURNEY_ORDERS.some((value) => value === text),
  [PLANNER_PARAMS.selected]: (text, params) =>
    JOURNEY_ID.test(text) &&
    uuidOf(params.get(PLANNER_PARAMS.from)) !== null &&
    uuidOf(params.get(PLANNER_PARAMS.to)) !== null,
};

/**
 * The address search without the planner parameters it holds in a form the planner cannot read, names in
 * `missing`, or repeats after the first it reads; every other parameter stays as it was, in its place.
 */
export function readablePlannerSearch(search: string, missing: readonly string[] = []): string {
  const params = new URLSearchParams(search);
  for (const name of missing) params.delete(name);
  const parts = search.replace(/^\?/, "").split("&");
  const seen = new Set<string>();
  const kept = parts.filter((part) => {
    if (part === "") return false;
    const [[name, value] = ["", ""]] = new URLSearchParams(part);
    const read = READABLE[name];
    if (read === undefined) return true;
    if (seen.has(name)) return false;
    seen.add(name);
    if (missing.includes(name)) return false;
    return read(value, params);
  });
  return kept.length === 0 ? "" : `?${kept.join("&")}`;
}

function plannerEntries(planner: PlannerUrl): [string, string | null][] {
  return [
    [PLANNER_PARAMS.open, planner.open ? "1" : null],
    [PLANNER_PARAMS.from, planner.from],
    [PLANNER_PARAMS.to, planner.to],
    [PLANNER_PARAMS.time, planner.time],
    [PLANNER_PARAMS.arriveBy, planner.arriveBy ? "1" : null],
    [PLANNER_PARAMS.categories, planner.categories?.join(",") ?? null],
    [PLANNER_PARAMS.operator, planner.operator],
    [PLANNER_PARAMS.via, planner.via],
    [PLANNER_PARAMS.viaStay, planner.via && planner.viaStay > 0 ? String(planner.viaStay) : null],
    [PLANNER_PARAMS.preset, planner.preset === "all" ? null : planner.preset],
    [PLANNER_PARAMS.transferBuffer, planner.transferBuffer ? String(planner.transferBuffer) : null],
    [PLANNER_PARAMS.order, planner.order === "departure" ? null : planner.order],
    [PLANNER_PARAMS.selected, planner.selected],
  ];
}

/** The address search with the planner written in; every other parameter stays as it was. */
export function writePlannerUrl(search: string, planner: PlannerUrl): string {
  const params = new URLSearchParams(search);
  for (const name of Object.values(PLANNER_PARAMS)) params.delete(name);
  for (const [name, value] of plannerEntries(planner)) {
    if (value) params.set(name, value);
  }
  const query = params.toString().replaceAll("%2C", ",").replaceAll("%3A", ":");
  return query === "" ? "" : `?${query}`;
}

/** Whether two planner states ask for the same search, open or set aside; the shown journey and the order do not count. */
export function sameSearch(a: PlannerUrl, b: PlannerUrl): boolean {
  return (
    a.open === b.open &&
    a.from === b.from &&
    a.to === b.to &&
    a.time === b.time &&
    a.arriveBy === b.arriveBy &&
    (a.categories ?? []).join() === (b.categories ?? []).join() &&
    a.operator === b.operator &&
    a.via === b.via &&
    a.viaStay === b.viaStay &&
    a.preset === b.preset &&
    a.transferBuffer === b.transferBuffer
  );
}

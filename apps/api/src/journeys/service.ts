import { createHash } from "node:crypto";
import { normalizeTrainNumber } from "@gerlines/schema/ids";
import type {
  Journey,
  JourneyLeg,
  JourneyRemovalReason,
  JourneyStop,
  JourneysResponse,
  LegRun,
} from "@gerlines/schema/journeys";
import { normalizePlatform } from "@gerlines/schema/platform";
import { routeProduct } from "@gerlines/schema/products";
import { serviceInstant } from "@gerlines/schema/service-day";
import {
  CATEGORY_CODES,
  type CategoryCode,
  categoryOfLeg,
  transitModesFor,
} from "../router/categories.ts";
import {
  type MotisItinerary,
  type MotisLeg,
  type MotisPlace,
  type PlanRequest,
  type PlanResponse,
  RouterBusyError,
  type RouterClient,
  RouterRejectedError,
  RouterUnavailableError,
} from "../router/motis.ts";
import { isReplacementBus } from "../router/replacement-bus.ts";
import type { TripProductMatch, TripRunMatch } from "../search/records.ts";
import { createJourneyFilter, isStreetLeg, type JourneyFilter } from "./filters.ts";
import { legGeometryOf } from "./geometry.ts";
import { preferFast, presetCategories, presetDroppedModes, presetTransitModes } from "./presets.ts";
import type { JourneyQuery } from "./query.ts";
import { defaultSort, RANKINGS, rankJourneys } from "./rank.ts";
import { type ReliabilityLookup, withReliability } from "./reliable.ts";
import { type ViaAsk, viaVisits } from "./via.ts";

const BASE_ITINERARIES = 5;
const FILTERED_ITINERARIES = 12;
export const MAX_ROUTER_CALLS = 3;
/**
 * A via search gives up after 8 s instead of the 20 s plan timeout: the slowest measured took 5 s
 * (two stays of 720 minutes), and a hung one must not hold a router slot for long.
 */
export const VIA_FIRST_PAGE_TIMEOUT_MS = 8_000;
export const FILL_BUDGET_MS = 4_000;
export const FILL_PAGE_MIN_TIMEOUT_MS = 1_000;

/** The display name of the station a DELFI stop id belongs to, null when unknown. */
export type StopName = (stopId: string) => string | null;

/**
 * A stops.txt row of the station a stop id belongs to, for a place the router does not
 * hold; null when there is none other than the id itself.
 */
export type RoutableStop = (stopId: string) => string | null;

/** The id of the station a DELFI stop id belongs to in the search index, null when unknown. */
export type StationOf = (stopId: string) => string | null;

/** The run of the train a timetable trip of a service day belongs to, null when unknown. */
export type TrainRun = (serviceDate: string, tripKey: string) => TripRunMatch | null;

/** The product of a timetable trip on any day the search index holds, with its train number; null when unknown. */
export type TripProductOf = (tripKey: string) => TripProductMatch | null;

export interface JourneyContext {
  readonly client: RouterClient;
  readonly datasetTag: string;
  readonly now: () => number;
  readonly elapsed?: () => number;
  /** The request's signal: when the client goes away, the router calls stop. */
  readonly signal?: AbortSignal | undefined;
  readonly stopName?: StopName | undefined;
  readonly trainRun?: TrainRun | undefined;
  readonly tripProduct?: TripProductOf | undefined;
  /** Told the source of each product a leg took from the search index, for the sources block. */
  readonly productSource?: ((sourceId: string) => void) | undefined;
  readonly routableStop?: RoutableStop | undefined;
  /** Matches a via stop to the journey's stops by station before any name. */
  readonly stationOf?: StationOf | undefined;
  /** Punctuality of trains for `sort=mostReliable`; without it every journey's is unavailable. */
  readonly reliability?: ReliabilityLookup | undefined;
  /** Puts the recorded realtime on the found journeys; without it they answer as the timetable plans them. */
  readonly withRealtime?: RealtimeLookup | undefined;
}

type Built = Omit<Journey, "tags">;

export type RealtimeLookup = (journeys: readonly Built[]) => Promise<{
  readonly journeys: readonly Built[];
  readonly realtime: NonNullable<JourneysResponse["realtime"]>;
}>;

type Direction = "EARLIER" | "LATER";

function stopIdWithoutTag(stopId: string | undefined, prefix: string): string | null {
  if (!stopId) {
    return null;
  }
  return stopId.startsWith(prefix) ? stopId.slice(prefix.length) : stopId;
}

function toStop(place: MotisPlace, naming: Naming, side: "from" | "to"): JourneyStop {
  const time = side === "from" ? place.departure : place.arrival;
  const scheduledTime = side === "from" ? place.scheduledDeparture : place.scheduledArrival;
  const stopId = present(stopIdWithoutTag(place.stopId, naming.prefix) ?? undefined);
  return {
    stopId,
    name: (stopId === null ? null : naming.stopName?.(stopId)) ?? place.name,
    lat: place.lat,
    lon: place.lon,
    time: time ?? null,
    scheduledTime: scheduledTime ?? null,
    track: normalizePlatform(place.track, stopId),
    scheduledTrack: normalizePlatform(place.scheduledTrack, stopId),
    cancelled: place.cancelled ?? false,
  };
}

function present(text: string | undefined): string | null {
  return text && text.trim() !== "" ? text : null;
}

interface Naming {
  readonly prefix: string;
  readonly stopName?: StopName | undefined;
  readonly trainRun?: TrainRun | undefined;
  readonly tripProduct?: TripProductOf | undefined;
  readonly productSource?: ((sourceId: string) => void) | undefined;
}

const TRIP_ID = /^(\d{4})(\d{2})(\d{2})_(\d{2,}):(\d{2})_(.+)$/u;

/**
 * Whether the index's run is the leg's train: DELFI trip ids belong to one feed version,
 * and the index may load a newer version than MOTIS routes on, where the same id can name another
 * trip. The run must start at the trip id's first departure, hold the leg's planned departure, and
 * carry the leg's train number when both have one.
 */
function sameTrain(run: TripRunMatch, leg: MotisLeg, firstDepartureMs: number): boolean {
  const from = Date.parse(run.departure);
  const to = Date.parse(run.arrival);
  const leaves = Date.parse(leg.scheduledStartTime);
  if (from !== firstDepartureMs || leaves < from || leaves > to) return false;
  const number = normalizeTrainNumber(leg.tripShortName);
  return number === null || run.trainNumber === null || number === run.trainNumber;
}

interface LegTrip {
  readonly serviceDate: string;
  readonly tripKey: string;
  /** The first departure the trip id names, in seconds after the start of the service day (whole minutes). */
  readonly firstDepartureS: number;
  readonly firstDepartureMs: number;
}

/**
 * The timetable trip of a leg: MOTIS names a GTFS trip `<service date>_<first departure>_<tag>_<trip id>`, and the
 * trip id of the DELFI timetable is our trip key. Null for a trip id of another shape or dataset.
 */
function tripOf(leg: MotisLeg, naming: Naming): LegTrip | null {
  const match = leg.tripId === undefined ? null : TRIP_ID.exec(leg.tripId);
  if (!match) return null;
  const [, year, month, day, hours = "", minutes = "", rest = ""] = match;
  if (!rest.startsWith(naming.prefix)) return null;
  const tripKey = rest.slice(naming.prefix.length);
  if (tripKey === "") return null;
  const serviceDate = `${year}-${month}-${day}`;
  const firstDepartureS = Number(hours) * 3600 + Number(minutes) * 60;
  return {
    serviceDate,
    tripKey,
    firstDepartureS,
    firstDepartureMs: serviceInstant(serviceDate, firstDepartureS),
  };
}

const MINUTE_S = 60;

/**
 * Whether a product the index holds under the leg's trip key is the leg's train: the same train number and the
 * first departure in the same minute as the trip id names, since one number can run as two products (2506 as IC
 * and as ICE in one version) and another version may give the key to another train.
 */
function sameTrip(held: TripProductMatch, trip: LegTrip, number: string | null): boolean {
  return (
    number !== null &&
    held.trainNumber === number &&
    Math.floor(held.firstDepartureS / MINUTE_S) === trip.firstDepartureS / MINUTE_S
  );
}

/** The index's run of a leg's train; null when the index lacks the trip or holds another train under its key. */
function runMatchOf(leg: MotisLeg, naming: Naming, trip: LegTrip | null): TripRunMatch | null {
  if (!trip || !naming.trainRun) return null;
  const found = naming.trainRun(trip.serviceDate, trip.tripKey);
  return found && sameTrain(found, leg, trip.firstDepartureMs) ? found : null;
}

function runOf(match: TripRunMatch | null): LegRun | null {
  return match === null
    ? null
    : { tripInstanceId: match.tripInstanceId, departure: match.departure, arrival: match.arrival };
}

/**
 * The product of a leg's train as the train detail names it: the product of its timetable trip, from the leg's own
 * run or, for a day the index does not hold, from the same trip key of the index's version when number and first
 * departure agree (`sameTrip`); else the product its line's name starts with, which the router's answer names. Never
 * from the category alone: on the timetable of 2026-11-02 high-speed trips of DB Fernverkehr ran as ICE, RJ, EC and
 * ECE.
 */
function productOf(
  leg: MotisLeg,
  naming: Naming,
  trip: LegTrip | null,
  match: TripRunMatch | null,
): string | null {
  const number = normalizeTrainNumber(leg.tripShortName);
  const held = trip && !match ? naming.tripProduct?.(trip.tripKey) : null;
  const product =
    match?.product ?? (held && trip && sameTrip(held, trip, number) ? held.product : null);
  if (product) {
    naming.productSource?.(product.sourceId);
    return product.name;
  }
  return routeProduct(present(leg.displayName) ?? present(leg.routeShortName));
}

/**
 * A headsign is a local name (Hauptbahnhof) that misleads on a national map, so a leg reads as
 * the display name of its trip's last stop, the way the train card names its destination. A
 * headsign that is the name of one of this leg's own stops reads as that stop. Without a last
 * stop the headsign stays as written.
 */
function headsignOf(leg: MotisLeg, naming: Naming): string | null {
  const { headsign } = leg;
  const own = [leg.tripTo, leg.to, leg.from].filter((place) => place !== undefined);
  const named = headsign === undefined ? undefined : own.find((stop) => stop.name === headsign);
  const place = named ?? leg.tripTo;
  return place ? toStop(place, naming, "to").name : (headsign ?? null);
}

function toLeg(leg: MotisLeg, naming: Naming, geometry: boolean): JourneyLeg {
  const from = toStop(leg.from, naming, "from");
  const to = toStop(leg.to, naming, "to");
  if (isStreetLeg(leg)) {
    return {
      kind: "walk",
      from,
      to,
      departure: leg.startTime,
      arrival: leg.endTime,
      durationS: leg.duration,
    };
  }
  const trip = tripOf(leg, naming);
  const match = runMatchOf(leg, naming, trip);
  return {
    kind: "transit",
    category: categoryOfLeg(leg),
    motisMode: leg.mode,
    ...(isReplacementBus(leg) ? { replacementBus: true as const } : {}),
    line: present(leg.displayName) ?? present(leg.routeShortName),
    tripNumber: present(leg.tripShortName),
    product: productOf(leg, naming, trip, match),
    headsign: headsignOf(leg, naming),
    operator: present(leg.agencyName),
    tripId: present(leg.tripId),
    run: runOf(match),
    realtime: leg.realTime,
    cancelled: leg.cancelled ?? false,
    staySeated: leg.interlineWithPreviousLeg ?? false,
    from,
    to,
    departure: leg.startTime,
    arrival: leg.endTime,
    scheduledDeparture: leg.scheduledStartTime,
    scheduledArrival: leg.scheduledEndTime,
    durationS: leg.duration,
    ...(geometry ? { geometry: legGeometryOf(leg.legGeometry) } : {}),
  };
}

/** Same trips between the same stops at the same times: one journey, whichever page it came on. */
export function itineraryKey(itinerary: MotisItinerary): string {
  const legs = itinerary.legs.map((leg) =>
    [
      isStreetLeg(leg) ? leg.mode : (leg.tripId ?? leg.displayName ?? ""),
      leg.from.stopId ?? leg.from.name,
      leg.to.stopId ?? leg.to.name,
      leg.startTime,
      leg.endTime,
    ].join("|"),
  );
  return [itinerary.startTime, itinerary.endTime, ...legs].join("\n");
}

function journeyId(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

function unique<T>(values: readonly (T | null)[]): T[] {
  return [...new Set(values.filter((value): value is T => value !== null))];
}

function toJourney(
  itinerary: MotisItinerary,
  naming: Naming,
  geometry: boolean,
): Omit<Journey, "tags"> {
  const legs = itinerary.legs.map((leg) => toLeg(leg, naming, geometry));
  const transit = legs.flatMap((leg) => (leg.kind === "transit" ? [leg] : []));
  return {
    id: journeyId(itineraryKey(itinerary)),
    departure: itinerary.startTime,
    arrival: itinerary.endTime,
    durationS: itinerary.duration,
    transfers: itinerary.transfers,
    categories: unique(transit.map((leg) => leg.category)),
    operators: unique(transit.map((leg) => leg.operator)),
    legs,
  };
}

function directionOf(query: JourneyQuery): Direction {
  if (query.cursor) {
    return query.cursor.startsWith("EARLIER") ? "EARLIER" : "LATER";
  }
  return query.arriveBy ? "EARLIER" : "LATER";
}

function isRouterError(error: unknown): boolean {
  return (
    error instanceof RouterBusyError ||
    error instanceof RouterUnavailableError ||
    error instanceof RouterRejectedError
  );
}

interface Collected {
  readonly kept: MotisItinerary[];
  readonly removedBy: Record<JourneyRemovalReason, number>;
  /** Adds the itineraries not seen before; answers how many were new. */
  absorb(page: PlanResponse): number;
  /** How many journeys the answer will hold: those the `fast` preset prefers, when it applies. */
  wanted(): number;
}

function collector(filter: JourneyFilter, fast: boolean): Collected {
  const seen = new Set<string>();
  const kept: MotisItinerary[] = [];
  const removedBy: Record<JourneyRemovalReason, number> = { category: 0, product: 0, operator: 0 };
  return {
    kept,
    removedBy,
    wanted: () => (fast ? preferFast(kept).kept.length : kept.length),
    absorb(page) {
      const fresh = page.itineraries.filter((itinerary) => {
        const key = itineraryKey(itinerary);
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      });
      for (const itinerary of fresh) {
        const reason = filter.removalReason(itinerary);
        if (reason) {
          removedBy[reason] += 1;
        } else {
          kept.push(itinerary);
        }
      }
      return fresh.length;
    },
  };
}

interface Pages {
  earlierCursor: string | null;
  laterCursor: string | null;
  routerCalls: number;
  partial: boolean;
}

async function nextPage(client: RouterClient, request: PlanRequest): Promise<PlanResponse | null> {
  try {
    return await client.plan(request);
  } catch (error) {
    if (isRouterError(error)) {
      return null;
    }
    throw error;
  }
}

function fillPageRequest(
  base: PlanRequest,
  pageCursor: string,
  remainingMs: number | undefined,
): PlanRequest {
  if (remainingMs === undefined) {
    return { ...base, pageCursor };
  }
  return {
    ...base,
    pageCursor,
    timeoutMs: Math.max(FILL_PAGE_MIN_TIMEOUT_MS, Math.round(remainingMs)),
  };
}

function advance(pages: Pages, direction: Direction, page: PlanResponse): void {
  pages.routerCalls += 1;
  if (direction === "LATER") {
    pages.laterCursor = page.nextPageCursor ?? null;
  } else {
    pages.earlierCursor = page.previousPageCursor ?? null;
  }
}

async function fillUp(
  query: JourneyQuery,
  base: PlanRequest,
  collected: Collected,
  pages: Pages,
  { client, elapsed }: Pick<JourneyContext, "client" | "elapsed">,
  started: number,
): Promise<void> {
  const direction = directionOf(query);
  while (collected.wanted() < query.results && pages.routerCalls < MAX_ROUTER_CALLS) {
    const cursor = direction === "LATER" ? pages.laterCursor : pages.earlierCursor;
    if (!cursor) {
      return;
    }
    const remaining = elapsed === undefined ? undefined : FILL_BUDGET_MS - (elapsed() - started);
    const page =
      remaining !== undefined && remaining < 0
        ? null
        : await nextPage(client, fillPageRequest(base, cursor, remaining));
    if (!page) {
      pages.partial = true;
      return;
    }
    advance(pages, direction, page);
    if (collected.absorb(page) === 0) {
      return;
    }
  }
}

const MISSING_PLACE = /Could not find timetable location "([^"]+)"/;

/** The places of a request by position: origin, destination, then the via stops. */
function placesOf(request: PlanRequest): readonly string[] {
  return [request.fromPlace, request.toPlace, ...(request.via ?? [])];
}

function withPlace(request: PlanRequest, position: number, place: string): PlanRequest {
  if (position === 0) return { ...request, fromPlace: place };
  if (position === 1) return { ...request, toPlace: place };
  const via = [...(request.via ?? [])];
  via[position - 2] = place;
  return { ...request, via };
}

/** The places a 404 names; none when the answer names no place, as one that is not MOTIS's. */
function missingPlaces(error: RouterRejectedError, request: PlanRequest): readonly number[] {
  const place = MISSING_PLACE.exec(error.message)?.[1];
  if (place === undefined) return [];
  return placesOf(request).flatMap((candidate, position) =>
    candidate === place ? [position] : [],
  );
}

function withRoutableStops(
  error: unknown,
  request: PlanRequest,
  replaced: Set<number>,
  routableStop: RoutableStop | undefined,
  prefix: string,
): PlanRequest | null {
  if (!(routableStop && error instanceof RouterRejectedError && error.status === 404)) {
    return null;
  }
  let next: PlanRequest | null = null;
  for (const position of missingPlaces(error, request)) {
    const place = placesOf(request)[position];
    const stopId = replaced.has(position) ? null : stopIdWithoutTag(place, prefix);
    const row = stopId === null ? null : routableStop(stopId);
    if (row !== null) {
      replaced.add(position);
      next = withPlace(next ?? request, position, `${prefix}${row}`);
    }
  }
  return next;
}

/**
 * The first page, the request that got it and the router calls it took. A station the
 * importer built from platform ids has no stops.txt row, so MOTIS answers 404 naming it; then the
 * request is repeated with a row of that station, each place (origin, destination, via stop) at most
 * once and within the three router calls of a request.
 */
async function firstPage(
  base: PlanRequest,
  { client, routableStop }: Pick<JourneyContext, "client" | "routableStop">,
  prefix: string,
): Promise<{ request: PlanRequest; page: PlanResponse; attempts: number }> {
  const replaced = new Set<number>();
  let request = base;
  for (let attempts = 1; ; attempts += 1) {
    try {
      return { request, page: await client.plan(request), attempts };
    } catch (error) {
      const next =
        attempts < MAX_ROUTER_CALLS
          ? withRoutableStops(error, request, replaced, routableStop, prefix)
          : null;
      if (next === null) throw error;
      request = next;
    }
  }
}

function viaAsksOf(query: JourneyQuery): Omit<ViaAsk, "routerStopId">[] {
  return (query.via ?? []).map((stopId, index) => ({
    stopId,
    stayMinutes: query.viaStay?.[index] ?? 0,
  }));
}

/** The journeys v2 router options a query asks for; none for a v1 query. */
function routerOptions(
  query: JourneyQuery,
  vias: readonly Omit<ViaAsk, "routerStopId">[],
  prefix: string,
): Partial<PlanRequest> {
  return {
    ...(vias.length > 0
      ? {
          via: vias.map((via) => `${prefix}${via.stopId}`),
          viaMinimumStay: vias.map((via) => via.stayMinutes),
          timeoutMs: VIA_FIRST_PAGE_TIMEOUT_MS,
        }
      : {}),
    ...(query.transferBuffer ? { additionalTransferTime: query.transferBuffer } : {}),
    ...(query.stepFree ? { pedestrianProfile: "WHEELCHAIR" as const } : {}),
    ...(query.bikes ? { requireBikeTransport: true } : {}),
  };
}

/** The journeys v2 fields of the query echo, each only when the query used it. */
function echoOptions(query: JourneyQuery, vias: readonly Omit<ViaAsk, "routerStopId">[]) {
  return {
    ...(vias.length > 0
      ? { via: vias.map((via) => via.stopId), viaStay: vias.map((via) => via.stayMinutes) }
      : {}),
    ...(query.preset === undefined ? {} : { preset: query.preset }),
    ...(query.transferBuffer === undefined ? {} : { transferBuffer: query.transferBuffer }),
    ...(query.replacementBuses === undefined ? {} : { replacementBuses: query.replacementBuses }),
    ...(query.stepFree === undefined ? {} : { stepFree: query.stepFree }),
    ...(query.bikes === undefined ? {} : { bikes: query.bikes }),
  };
}

const REPLACED: ReadonlySet<CategoryCode> = new Set(["rfast", "reg", "sbahn"]);

/**
 * The journeys with a bus in place of a train, searched beside the trains alone: with every bus in the one search, a
 * city bus that is quicker would push out the train journey and then be filtered away itself. None when not asked for;
 * a failed search leaves the trains. Not counted among the router calls that fill up an answer.
 */
async function replacementItineraries(
  query: JourneyQuery,
  base: PlanRequest,
  categories: readonly CategoryCode[],
  client: RouterClient,
): Promise<readonly MotisItinerary[]> {
  const wanted =
    query.replacementBuses &&
    base.via === undefined &&
    base.transitModes !== undefined &&
    !categories.includes("bus") &&
    categories.some((category) => REPLACED.has(category));
  if (!wanted) return [];
  const page = await nextPage(client, {
    ...base,
    transitModes: [...(base.transitModes ?? []), "BUS"],
    numItineraries: FILTERED_ITINERARIES,
    timeoutMs: FILL_BUDGET_MS,
  });
  return page?.itineraries.filter(({ legs }) => legs.some(isReplacementBus)) ?? [];
}

/**
 * Journeys from A to B over MOTIS. Categories become `transitModes`; what MOTIS cannot filter
 * (IC against FLX, RE against RB, operators, a category inside a stay-seated block) is filtered
 * here over a wider search. When filters leave fewer journeys than asked for, the next pages in
 * the search direction are searched, at most three router calls within the fill budget; each such
 * page may take only what is left of the budget (at least a second), so it cannot hold a router
 * slot for the full plan timeout. A page that fails or runs out of time after the first one ends
 * the search with what was found (`partial`). A stop the router does not hold is asked for again
 * with a stops.txt row of its station; those calls count toward the three.
 *
 * Journeys v2 (WP-15.1): via stops with their stays go to MOTIS (`via`, `viaMinimumStay`), and
 * each journey names where it visits them; the regional preset narrows the categories and drops
 * coaches, the fast preset prefers journeys with a high-speed or long-distance train over a wider
 * search; the transfer buffer, step-free and bicycle switches pass through; `mostReliable` ranks by
 * the punctuality of each journey's trains. A query without these options answers as before.
 */
export async function searchJourneys(
  query: JourneyQuery,
  context: JourneyContext,
): Promise<JourneysResponse> {
  const started = context.elapsed?.() ?? 0;
  const categories = presetCategories(query.preset, query.categories ?? [...CATEGORY_CODES]);
  const fast = query.preset === "fast";
  const filter = createJourneyFilter({
    categories,
    exclude: query.exclude,
    operators: query.operators,
    avoidOperators: query.avoidOperators,
    excludeModes: presetDroppedModes(query.preset),
    replacementBuses: query.replacementBuses,
  });
  const time = new Date(query.time ?? context.now()).toISOString();
  const prefix = `${context.datasetTag}_`;
  const vias = viaAsksOf(query);
  const base: PlanRequest = {
    fromPlace: `${prefix}${query.from}`,
    toPlace: `${prefix}${query.to}`,
    time,
    arriveBy: query.arriveBy,
    transitModes: presetTransitModes(query.preset, transitModesFor(categories)),
    numItineraries: Math.max(
      filter.postFilters || fast ? FILTERED_ITINERARIES : BASE_ITINERARIES,
      query.results,
    ),
    maxTransfers: query.maxChanges,
    pageCursor: query.cursor,
    detailedLegs: query.geometry,
    signal: context.signal,
    ...routerOptions(query, vias, prefix),
  };

  const collected = collector(filter, fast);
  const [{ request: held, page: first, attempts }, replacements] = await Promise.all([
    firstPage(base, context, prefix),
    replacementItineraries(query, base, categories, context.client),
  ]);
  collected.absorb({ ...first, itineraries: [...first.itineraries, ...replacements] });
  const pages: Pages = {
    earlierCursor: first.previousPageCursor ?? null,
    laterCursor: first.nextPageCursor ?? null,
    routerCalls: attempts,
    partial: false,
  };
  await fillUp(query, held, collected, pages, context, started);

  const fallback = defaultSort(query.arriveBy);
  const sort = query.sort ?? fallback;
  const preferred = fast ? preferFast(collected.kept) : { kept: collected.kept, removed: 0 };
  const removedBy =
    query.preset === undefined
      ? collected.removedBy
      : { ...collected.removedBy, preset: preferred.removed };
  const naming: Naming = {
    prefix,
    stopName: context.stopName,
    trainRun: context.trainRun,
    tripProduct: context.tripProduct,
    productSource: context.productSource,
  };
  const routed = vias.map((via, index) => ({
    ...via,
    routerStopId: stopIdWithoutTag(held.via?.[index], prefix) ?? via.stopId,
  }));
  const planned: Built[] = preferred.kept.map((itinerary) => {
    const journey = toJourney(itinerary, naming, query.geometry);
    return routed.length === 0
      ? journey
      : {
          ...journey,
          via: viaVisits(itinerary, routed, {
            prefix,
            stopName: context.stopName,
            stationOf: context.stationOf,
          }),
        };
  });
  const { journeys: built, ...realtime } = (await context.withRealtime?.(planned)) ?? {
    journeys: planned,
  };
  const journeys =
    sort === "mostReliable"
      ? await withReliability([...built].sort(RANKINGS[fallback]), context.reliability)
      : built;
  return {
    query: {
      from: query.from,
      to: query.to,
      time: query.cursor ? null : time,
      arriveBy: query.arriveBy,
      categories,
      exclude: query.exclude,
      operators: query.operators,
      avoidOperators: query.avoidOperators,
      maxChanges: query.maxChanges ?? null,
      sort,
      results: query.results,
      geometry: query.geometry,
      ...echoOptions(query, vias),
    },
    journeys: rankJourneys(journeys, sort, fallback),
    removedByFilter:
      removedBy.category + removedBy.product + removedBy.operator + preferred.removed,
    removedBy,
    ...pages,
    ...realtime,
  };
}

import type { JourneyVia } from "@gerlines/schema/journeys";
import type { MotisItinerary, MotisLeg, MotisPlace } from "../router/motis.ts";
import { isStreetLeg } from "./filters.ts";

/** A via stop of the query: the id asked for, the id the router was given for it, the stay. */
export interface ViaAsk {
  readonly stopId: string;
  readonly routerStopId: string;
  readonly stayMinutes: number;
}

export interface ViaNaming {
  readonly prefix: string;
  /** The display name of the station a stop id belongs to, null when unknown. */
  readonly stopName?: ((stopId: string) => string | null) | undefined;
  /** The id of the station a stop id belongs to, null when unknown (`SearchIndex.stationIdOfStop`). */
  readonly stationOf?: ((stopId: string) => string | null) | undefined;
}

type MatchedBy = NonNullable<JourneyVia["matchedBy"]>;

const RANK: Readonly<Record<MatchedBy, number>> = { stop: 0, station: 1, name: 2 };

function untagged(id: string | undefined, prefix: string): string | null {
  if (!id) return null;
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

/** DELFI marks a second id of the same stop with `_G` (`de:16051:8010101_G`, Erfurt Hbf's FlixTrain stop). */
function withoutG(id: string): string {
  return id.replace(/(?:_G)+(?=:|$)/gu, "");
}

/** Whether a stop id is the station id or lies under it in the DHID tree, `_G` ids as their stop. */
export function underStation(id: string, station: string): boolean {
  const [stop, base] = [withoutG(id), withoutG(station)];
  return stop === base || stop.startsWith(`${base}:`);
}

const under = underStation;

/**
 * How a stop of the journey matches the via stop, best first: `stop` when its own or its parent's
 * id is the asked or routed id or lies under it in the DHID tree; `station` when the search gives
 * both the same station; `name` when only the display names agree, and only where the search
 * knows the station of neither or of one side, so two stations with one name never match.
 */
function matcher(ask: ViaAsk, naming: ViaNaming): (place: MotisPlace) => MatchedBy | null {
  const { prefix, stopName, stationOf } = naming;
  const targets = [ask.stopId, ask.routerStopId];
  const station = stationOf?.(ask.stopId) ?? stationOf?.(ask.routerStopId) ?? null;
  const name = stopName?.(ask.stopId) ?? null;
  return (place) => {
    const ids = [untagged(place.stopId, prefix), untagged(place.parentId, prefix)].filter(
      (id): id is string => id !== null,
    );
    if (ids.some((id) => targets.some((target) => under(id, target)))) return "stop";
    const stations = ids.map((id) => stationOf?.(id) ?? null).filter((id) => id !== null);
    if (station !== null && stations.includes(station)) return "station";
    if (name === null || (station !== null && stations.length > 0)) return null;
    return ids.some((id) => stopName?.(id) === name) ? "name" : null;
  };
}

/** A point of the journey where it may visit a via stop, with the times there. */
interface Candidate {
  readonly places: readonly { place: MotisPlace; arrival: string | undefined }[];
  readonly departure: string | undefined;
  readonly inTrain: boolean;
}

/**
 * Every point in order: the first train's boarding stop (reached on foot from the origin), each
 * stop a train calls at, each change (the arriving and the departing stop, a walk between them),
 * and the last train's alighting stop (left on foot for the destination).
 */
function candidatesOf(itinerary: MotisItinerary): Candidate[] {
  const { legs } = itinerary;
  const transit = legs.flatMap((leg, index) => (isStreetLeg(leg) ? [] : [{ leg, index }]));
  const candidates: Candidate[] = [];
  for (const [position, { leg, index }] of transit.entries()) {
    if (position === 0) {
      const walk = legs[index - 1];
      candidates.push({
        places: [{ place: leg.from, arrival: walk && (walk.to.arrival ?? walk.endTime) }],
        departure: leg.from.departure ?? leg.startTime,
        inTrain: false,
      });
    }
    for (const stop of leg.intermediateStops ?? []) {
      candidates.push({
        places: [{ place: stop, arrival: stop.arrival }],
        departure: stop.departure,
        inTrain: true,
      });
    }
    candidates.push(endOf(legs, leg, index, transit[position + 1]));
  }
  return candidates;
}

function endOf(
  legs: readonly MotisLeg[],
  leg: MotisLeg,
  index: number,
  next: { leg: MotisLeg; index: number } | undefined,
): Candidate {
  const arrived = leg.to.arrival ?? leg.endTime;
  if (next === undefined) {
    const walk = legs[index + 1];
    return {
      places: [{ place: leg.to, arrival: arrived }],
      departure: walk && (walk.from.departure ?? walk.startTime),
      inTrain: false,
    };
  }
  const lastWalk = legs.slice(index + 1, next.index).at(-1);
  return {
    places: [
      { place: leg.to, arrival: arrived },
      {
        place: next.leg.from,
        arrival: lastWalk ? (lastWalk.to.arrival ?? lastWalk.endTime) : arrived,
      },
    ],
    departure: next.leg.from.departure ?? next.leg.startTime,
    inTrain: next.leg.interlineWithPreviousLeg ?? false,
  };
}

function nameOf(place: MotisPlace, naming: ViaNaming): string {
  const stopId = untagged(place.stopId, naming.prefix);
  return (stopId === null ? null : naming.stopName?.(stopId)) ?? place.name;
}

function stayOf(arrival: string | undefined, departure: string | undefined): number | null {
  if (arrival === undefined || departure === undefined) return null;
  return Math.round((Date.parse(departure) - Date.parse(arrival)) / 1000);
}

function missing(ask: ViaAsk): JourneyVia {
  return {
    stopId: ask.stopId,
    minimumStayS: ask.stayMinutes * 60,
    found: false,
    matchedBy: null,
    visitedStopId: null,
    name: null,
    arrival: null,
    departure: null,
    stayS: null,
    inTrain: null,
  };
}

interface Match {
  readonly index: number;
  readonly matchedBy: MatchedBy;
  readonly visit: JourneyVia;
  readonly keepsStay: boolean;
}

/** The candidate as a visit of the via stop, by its best matching place; null when none matches. */
function matchOf(
  candidate: Candidate,
  index: number,
  ask: ViaAsk,
  match: (place: MotisPlace) => MatchedBy | null,
  naming: ViaNaming,
): Match | null {
  if (candidate.inTrain && ask.stayMinutes !== 0) return null;
  const best = candidate.places
    .map((entry) => ({ ...entry, matchedBy: match(entry.place) }))
    .filter((entry): entry is typeof entry & { matchedBy: MatchedBy } => entry.matchedBy !== null)
    .sort((left, right) => RANK[left.matchedBy] - RANK[right.matchedBy])[0];
  if (!best) return null;
  const stayS = stayOf(best.arrival, candidate.departure);
  const minimumStayS = ask.stayMinutes * 60;
  return {
    index,
    matchedBy: best.matchedBy,
    keepsStay: candidate.inTrain || (stayS !== null && stayS >= minimumStayS),
    visit: {
      stopId: ask.stopId,
      minimumStayS,
      found: true,
      matchedBy: best.matchedBy,
      visitedStopId: untagged(best.place.stopId, naming.prefix),
      name: nameOf(best.place, naming),
      arrival: best.arrival ?? null,
      departure: candidate.departure ?? null,
      stayS,
      inTrain: candidate.inTrain,
    },
  };
}

/**
 * Where a journey visits each via stop, in the query's order, the way MOTIS satisfies
 * `viaMinimumStay`: a change there, the boarding or alighting stop of a walk from the origin or to
 * the destination, or, for a stay of 0, a stop a train calls at (`inTrain`). Of the points matched
 * by id or station, the first that keeps the stay is taken, else the first; the display name is
 * tried only when no point matches by id or station, and reports itself (`matchedBy: "name"`). A
 * via stop nothing matches is answered as not found.
 */
export function viaVisits(
  itinerary: MotisItinerary,
  asks: readonly ViaAsk[],
  naming: ViaNaming,
): JourneyVia[] {
  const candidates = candidatesOf(itinerary);
  let from = 0;
  return asks.map((ask) => {
    const match = matcher(ask, naming);
    const found = candidates
      .slice(from)
      .map((candidate, offset) => matchOf(candidate, from + offset, ask, match, naming))
      .filter((entry): entry is Match => entry !== null);
    const byId = found.filter((entry) => entry.matchedBy !== "name");
    const pool = byId.length > 0 ? byId : found;
    const chosen = pool.find((entry) => entry.keepsStay) ?? pool[0];
    if (!chosen) return missing(ask);
    from = chosen.index + 1;
    return chosen.visit;
  });
}

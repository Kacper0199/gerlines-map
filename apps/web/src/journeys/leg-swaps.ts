import type { Journey, JourneyLeg, TransitLeg, WalkLeg } from "@gerlines/schema/journeys";
import type { JourneySearch } from "./journeys-client.ts";

const MINUTE_MS = 60_000;
/** The shortest time to change the planner accepts where the router names no walk. */
export const MIN_CHANGE_S = 120;
/** How many trains the list of a leg offers at most. */
export const ALTERNATIVES_MAX = 4;
const DHID = /^(de:\d+:[^:]+)(:.+)$/;

/** The station a stop id of DELFI belongs to (de:11000:900003200 of its platform :2:53), or the id itself. */
export function stationStopId(stopId: string): string {
  return DHID.exec(stopId)?.[1] ?? stopId;
}

interface Neighbour {
  readonly leg: TransitLeg;
  readonly walk: WalkLeg | null;
}

/** The train before or after a leg, with the walk between them when the router names one. */
function neighbour(legs: readonly JourneyLeg[], index: number, step: -1 | 1): Neighbour | null {
  const next = legs[index + step];
  if (next?.kind === "transit") return { leg: next, walk: null };
  const beyond = legs[index + 2 * step];
  return next?.kind === "walk" && beyond?.kind === "transit" ? { leg: beyond, walk: next } : null;
}

function viaStayS(journey: Journey, arrival: string, departure: string): number {
  return (journey.via ?? [])
    .filter((via) => via.found && via.arrival === arrival && via.departure === departure)
    .reduce((longest, via) => Math.max(longest, via.minimumStayS), 0);
}

/** The window a leg's train must run in, so the trains around it are still reached. */
export interface LegWindow {
  readonly earliestDeparture: number | null;
  readonly latestArrival: number | null;
}

/**
 * When the train of a leg may leave at the earliest and arrive at the latest: the change before and after it keeps its
 * walk with the transfer buffer of the search, and the stay a via stop asks for there. An end of the journey is open.
 */
export function legWindow(journey: Journey, index: number, bufferMinutes: number): LegWindow {
  const leg = journey.legs[index];
  if (leg?.kind !== "transit") return { earliestDeparture: null, latestArrival: null };
  const before = neighbour(journey.legs, index, -1);
  const after = neighbour(journey.legs, index, 1);
  const neededMs = (walk: WalkLeg | null, stayS: number) =>
    Math.max(
      Math.max(walk?.durationS ?? 0, MIN_CHANGE_S) * 1000 + bufferMinutes * MINUTE_MS,
      stayS * 1000,
    );
  return {
    earliestDeparture: before
      ? Date.parse(before.leg.arrival) +
        neededMs(before.walk, viaStayS(journey, before.leg.arrival, leg.departure))
      : null,
    latestArrival: after
      ? Date.parse(after.leg.departure) -
        neededMs(after.walk, viaStayS(journey, leg.arrival, after.leg.departure))
      : null,
  };
}

/** Whether a journey holds legs whose train can be swapped alone: it rides at least two trains. */
export function hasSwappableLegs(journey: Journey): boolean {
  return journey.legs.filter((leg) => leg.kind === "transit").length > 1;
}

/**
 * The search for direct trains of one leg: the last ones that still reach the next train, or the first ones after the
 * train before. Null for a leg without stop ids.
 */
export function alternativesSearch(
  base: JourneySearch,
  leg: TransitLeg,
  window: LegWindow,
): JourneySearch | null {
  if (!(leg.from.stopId && leg.to.stopId)) return null;
  const time = window.latestArrival ?? window.earliestDeparture;
  return {
    ...base,
    from: stationStopId(leg.from.stopId),
    to: stationStopId(leg.to.stopId),
    time: time === null ? base.time : new Date(time).toISOString(),
    arriveBy: window.latestArrival !== null,
    via: null,
    viaStay: 0,
    preset: base.preset === "regional" ? "regional" : "all",
    transferBuffer: 0,
    maxChanges: 0,
    cursor: undefined,
  };
}

function sameTrain(a: TransitLeg, b: TransitLeg): boolean {
  return (
    a.scheduledDeparture === b.scheduledDeparture &&
    a.tripNumber === b.tripNumber &&
    a.line === b.line
  );
}

/** The other trains of a leg that fit its window, cancelled ones left out: the nearest ones, in departure order. */
export function fittingLegs(
  journeys: readonly Journey[],
  current: TransitLeg,
  window: LegWindow,
): TransitLeg[] {
  const { earliestDeparture, latestArrival } = window;
  const distance = (leg: TransitLeg) =>
    Math.abs(Date.parse(leg.departure) - Date.parse(current.departure));
  return journeys
    .flatMap((journey) => {
      const trains = journey.legs.filter((leg): leg is TransitLeg => leg.kind === "transit");
      return trains.length === 1 ? trains : [];
    })
    .filter(
      (leg) =>
        !(leg.cancelled || sameTrain(leg, current)) &&
        (earliestDeparture === null || Date.parse(leg.departure) >= earliestDeparture) &&
        (latestArrival === null || Date.parse(leg.arrival) <= latestArrival),
    )
    .sort((a, b) => distance(a) - distance(b))
    .slice(0, ALTERNATIVES_MAX)
    .sort((a, b) => Date.parse(a.departure) - Date.parse(b.departure));
}

function isoOf(ms: number): string {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

function movedWalk(
  walk: WalkLeg,
  before: JourneyLeg | undefined,
  after: JourneyLeg | undefined,
): WalkLeg {
  const span = walk.durationS * 1000;
  const start = before
    ? Date.parse(before.arrival)
    : Date.parse(after?.departure ?? walk.arrival) - span;
  return {
    ...walk,
    from: before?.to ?? walk.from,
    to: after?.from ?? walk.to,
    departure: isoOf(start),
    arrival: isoOf(start + span),
  };
}

function movedVia(journey: Journey, old: TransitLeg, next: TransitLeg): Journey["via"] {
  return journey.via?.map((visit) => {
    const arrival = visit.arrival === old.arrival ? next.arrival : visit.arrival;
    const departure = visit.departure === old.departure ? next.departure : visit.departure;
    if (!(arrival && departure)) return visit;
    const stayS = Math.round((Date.parse(departure) - Date.parse(arrival)) / 1000);
    return { ...visit, arrival, departure, stayS };
  });
}

/** The journey with the train of one leg replaced: its walks, times, trains and via visits follow, its tags go. */
export function replaceLeg(journey: Journey, index: number, next: TransitLeg): Journey {
  const old = journey.legs[index];
  if (old?.kind !== "transit") return journey;
  const placed: JourneyLeg[] = journey.legs.map((leg, at) => (at === index ? next : leg));
  const legs = placed.map((leg, at) =>
    leg.kind === "walk" && Math.abs(at - index) === 1
      ? movedWalk(leg, placed[at - 1], placed[at + 1])
      : leg,
  );
  const trains = legs.filter((leg): leg is TransitLeg => leg.kind === "transit");
  const departure = legs[0]?.departure ?? journey.departure;
  const arrival = legs.at(-1)?.arrival ?? journey.arrival;
  const via = movedVia(journey, old, next);
  const { reliability: _reliability, ...rest } = journey;
  return {
    ...rest,
    legs,
    departure,
    arrival,
    durationS: (Date.parse(arrival) - Date.parse(departure)) / 1000,
    categories: [...new Set(trains.map((leg) => leg.category))],
    operators: [...new Set(trains.flatMap((leg) => (leg.operator ? [leg.operator] : [])))],
    tags: [],
    ...(via ? { via } : {}),
  };
}

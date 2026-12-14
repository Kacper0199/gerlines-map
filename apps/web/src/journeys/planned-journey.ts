import type { Journey, JourneyLeg, TransitLeg, WalkLeg } from "@gerlines/schema/journeys";

type Stop = TransitLeg["from"];

function plannedStop(stop: Stop, scheduled: string): Stop {
  const time = stop.scheduledTime ?? scheduled;
  return { ...stop, time, track: stop.scheduledTrack, cancelled: false };
}

function plannedLeg(leg: TransitLeg): TransitLeg {
  const { scheduledDeparture: departure, scheduledArrival: arrival } = leg;
  return {
    ...leg,
    realtime: false,
    live: null,
    cancelled: false,
    from: plannedStop(leg.from, departure),
    to: plannedStop(leg.to, arrival),
    departure,
    arrival,
    durationS: (Date.parse(arrival) - Date.parse(departure)) / 1000,
  };
}

function shifted(time: string, ms: number): string {
  return ms === 0 ? time : new Date(Date.parse(time) + ms).toISOString().replace(".000Z", "Z");
}

function movedWalk(walk: WalkLeg, ms: number): WalkLeg {
  const end = (stop: Stop) =>
    stop.time === null ? stop : { ...stop, time: shifted(stop.time, ms) };
  return {
    ...walk,
    from: end(walk.from),
    to: end(walk.to),
    departure: shifted(walk.departure, ms),
    arrival: shifted(walk.arrival, ms),
  };
}

/** How far the train beside a walk moves: its arrival before the walk, else its departure after it. */
function walkShift(old: readonly JourneyLeg[], next: readonly JourneyLeg[], index: number): number {
  const follows = old[index - 1]?.kind === "transit";
  const side = follows ? index - 1 : index + 1;
  const end = follows ? "arrival" : "departure";
  const before = old[side];
  const after = next[side];
  return before && after ? Date.parse(after[end]) - Date.parse(before[end]) : 0;
}

function plannedVia(journey: Journey, legs: readonly JourneyLeg[]): Journey["via"] {
  const moved = (end: "arrival" | "departure", time: string) =>
    legs[journey.legs.findIndex((leg) => Date.parse(leg[end]) === Date.parse(time))]?.[end] ?? time;
  return journey.via?.map((visit) => {
    if (visit.inTrain !== false || !visit.arrival || !visit.departure) return visit;
    const arrival = moved("arrival", visit.arrival);
    const departure = moved("departure", visit.departure);
    const stayS = Math.round((Date.parse(departure) - Date.parse(arrival)) / 1000);
    return { ...visit, arrival, departure, stayS };
  });
}

/** The journey as the timetable has it: no realtime times, platforms or cancellations, its walks and visits moved back. */
export function plannedJourney(journey: Journey): Journey {
  if (!journey.legs.some((leg) => leg.kind === "transit" && (leg.live || leg.realtime))) {
    return journey;
  }
  const trains = journey.legs.map((leg) => (leg.kind === "transit" ? plannedLeg(leg) : leg));
  const legs = trains.map((leg, index) =>
    leg.kind === "walk" ? movedWalk(leg, walkShift(journey.legs, trains, index)) : leg,
  );
  const departure = legs[0]?.departure ?? journey.departure;
  const arrival = legs.at(-1)?.arrival ?? journey.arrival;
  const via = plannedVia(journey, legs);
  return {
    ...journey,
    legs,
    departure,
    arrival,
    durationS: (Date.parse(arrival) - Date.parse(departure)) / 1000,
    ...(via ? { via } : {}),
  };
}

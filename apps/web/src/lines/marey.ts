import type { LineTrip, LineTripCall, LineTrips } from "@gerlines/schema/line-runs";
import type { LineStop } from "@gerlines/schema/lines";
import { type DelayClass, delayClassOf } from "../modes/delay.ts";

export type RunTone = Extract<DelayClass, "ok" | "minor" | "major" | "severe">;

export interface AxisStop {
  readonly stopPlaceId: string;
  readonly name: string;
  readonly distanceM: number;
  /** From 0 at the first stop to 1 at the last. */
  readonly x: number;
}

export interface RunningTrain {
  readonly id: string;
  readonly title: string;
  readonly trainNumber: string | null;
  readonly direction: 0 | 1;
  /** Metres along the axis. */
  readonly distanceM: number;
  /** Seconds late at the last time known; null for a run placed by the timetable alone. */
  readonly delayS: number | null;
  readonly tone: RunTone | null;
}

export function runToneOf(delayS: number): RunTone {
  return delayClassOf({ delay: delayS, realtime: true, foreign: false }) as RunTone;
}

/** The stops of the line on its axis, by their distance from the first. */
export function axisStopsOf(trips: LineTrips): AxisStop[] {
  const last = trips.axis[trips.axis.length - 1]?.distanceM ?? 0;
  return trips.axis.map((stop, index) => ({
    stopPlaceId: stop.stopPlaceId,
    name: stop.name,
    distanceM: stop.distanceM,
    x: last > 0 ? stop.distanceM / last : index / Math.max(1, trips.axis.length - 1),
  }));
}

type DirectionStop = Pick<LineStop, "stopPlaceId" | "name" | "lon" | "lat" | "distanceM">;

const METRES_PER_DEGREE = 111_320;

function straightDistances(stops: readonly DirectionStop[]): number[] {
  const distances = [0];
  for (let index = 1; index < stops.length; index += 1) {
    const [a, b] = [stops[index - 1] as DirectionStop, stops[index] as DirectionStop];
    const dx = (b.lon - a.lon) * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
    const dy = b.lat - a.lat;
    distances.push((distances[index - 1] as number) + Math.hypot(dx, dy) * METRES_PER_DEGREE);
  }
  return distances;
}

/**
 * The stops of the shown direction on its own axis, from its first stop to its last as the line head names them. A
 * direction that runs against the first one lies reversed, so the axis keeps the side of the map its ends are on.
 */
export function directionAxisOf(
  direction: { readonly stops: readonly DirectionStop[] },
  against: boolean,
): AxisStop[] {
  const { stops } = direction;
  const measured = stops.every((stop) => stop.distanceM !== null);
  const distances = measured
    ? stops.map((stop) => stop.distanceM as number)
    : straightDistances(stops);
  const first = distances[0] ?? 0;
  const length = (distances[distances.length - 1] ?? 0) - first;
  return stops.map((stop, index) => {
    const along =
      length > 0
        ? ((distances[index] as number) - first) / length
        : index / Math.max(1, stops.length - 1);
    return {
      stopPlaceId: stop.stopPlaceId,
      name: stop.name,
      distanceM: measured ? (stop.distanceM as number) : (distances[index] as number),
      x: against ? 1 - along : along,
    };
  });
}

function difference(actual: number | null, scheduled: number | null): number | null {
  return actual !== null && scheduled !== null ? actual - scheduled : null;
}

function knownDelayOf(call: LineTripCall): number | null {
  if (call.kind === "none") return null;
  return (
    difference(call.departureS, call.scheduledDepartureS) ??
    difference(call.arrivalS, call.scheduledArrivalS)
  );
}

interface Moment {
  readonly distanceM: number;
  readonly arrival: number | null;
  readonly departure: number | null;
  readonly delayS: number | null;
}

function momentsOf(trip: LineTrip, trips: LineTrips): Moment[] {
  const moments: Moment[] = [];
  for (const call of trip.calls) {
    const stop = trips.axis[call.stop];
    if (call.cancelled || !stop) continue;
    moments.push({
      distanceM: stop.distanceM,
      arrival: call.arrivalS ?? call.scheduledArrivalS,
      departure: call.departureS ?? call.scheduledDepartureS,
      delayS: knownDelayOf(call),
    });
  }
  return moments;
}

interface Place {
  readonly distanceM: number;
  readonly delayS: number | null;
}

function between(here: Moment, next: Moment, atS: number): Place | "later" {
  const leaves = here.departure ?? here.arrival;
  const arrives = next.arrival ?? next.departure;
  if (leaves === null || arrives === null || atS > arrives) return "later";
  if (atS < leaves) return { distanceM: here.distanceM, delayS: here.delayS };
  const share = arrives > leaves ? (atS - leaves) / (arrives - leaves) : 0;
  return {
    distanceM: here.distanceM + (next.distanceM - here.distanceM) * share,
    delayS: next.delayS ?? here.delayS,
  };
}

function placeOf(moments: readonly Moment[], atS: number): Place | null {
  const first = moments[0];
  const last = moments[moments.length - 1];
  if (!first || !last) return null;
  const start = first.departure ?? first.arrival;
  const end = last.arrival ?? last.departure;
  if (start === null || end === null || atS < start || atS > end) return null;
  for (let i = 0; i < moments.length - 1; i++) {
    const place = between(moments[i] as Moment, moments[i + 1] as Moment, atS);
    if (place !== "later") return place;
  }
  return { distanceM: last.distanceM, delayS: last.delayS };
}

/**
 * Where every run under way stands on the axis at `atS` seconds after the day's start: at a stop while it waits, and
 * between two stops by the share of the running time gone, with the times as known (the timetable's where no other is).
 */
export function runningAt(trips: LineTrips, atS: number): RunningTrain[] {
  const running: RunningTrain[] = [];
  for (const trip of trips.trips) {
    if (trip.cancelled) continue;
    const place = placeOf(momentsOf(trip, trips), atS);
    if (!place) continue;
    running.push({
      id: trip.tripInstanceId,
      title: trip.title,
      trainNumber: trip.trainNumber,
      direction: trip.direction,
      distanceM: place.distanceM,
      delayS: place.delayS,
      tone: place.delayS === null ? null : runToneOf(place.delayS),
    });
  }
  return running;
}

/** Seconds after the day's start of an instant in epoch milliseconds. */
export function secondsOfDay(trips: Pick<LineTrips, "dayStart">, atMs: number): number {
  return (atMs - Date.parse(trips.dayStart)) / 1000;
}

import type { PlannedCall, PlannedTracks } from "./fold.ts";
import { IRIS_SOURCE, type IrisPlannedTrack, type IrisPlans, irisPlanObservation } from "./iris.ts";
import type { Matcher } from "./matcher.ts";

const SAME_CALL_S = 60;

interface Track extends IrisPlannedTrack {
  readonly places: readonly string[];
  /** The first answer that named this track (epoch ms). */
  readonly seenAt: number;
}

interface LearnedTrip {
  instanceId: string | null;
  readonly stops: Map<string, Track>;
  plannedStops: number;
}

const near = (a: number | null, b: number | null): boolean =>
  a !== null && b !== null && Math.abs(a - b) <= SAME_CALL_S;

const isCall = (stop: Track, call: PlannedCall): boolean =>
  stop.places.includes(call.placeId) &&
  (near(stop.departure, call.schedDep) || near(stop.arrival, call.schedArr));

/**
 * The tracks IRIS plans, by trip instance (D-120). An IRIS trip belongs to the instance the IRIS match of every
 * category chooses (`matchIrisEveryCategory`), and a track to the call at one of the station's places within a
 * minute of IRIS's planned time; a train that stays ambiguous and a call two IRIS trips plan on different tracks
 * have none.
 */
export class IrisPlatforms implements PlannedTracks {
  private readonly plans: IrisPlans;
  private readonly matcher: Matcher;
  private readonly trips = new Map<string, LearnedTrip>();
  private readonly byInstance = new Map<string, Set<string>>();

  constructor(plans: IrisPlans, matcher: Matcher) {
    this.plans = plans;
    this.matcher = matcher;
  }

  /** Reads the planned side of these IRIS trips after an answer observed at `at` (epoch ms) named them. */
  learn(tripIds: Iterable<string>, at?: number): void {
    for (const tripId of tripIds) {
      const planned = this.plans.tracksOf(tripId);
      const trip = this.trips.get(tripId) ?? {
        instanceId: null,
        stops: new Map(),
        plannedStops: 0,
      };
      let changed = trip.plannedStops !== this.plans.idsOf(tripId).size;
      for (const stop of planned) {
        const known = trip.stops.get(stop.stopId);
        const seenAt = at ?? stop.plannedSince;
        if (known && known.seenAt <= seenAt) continue;
        trip.stops.set(stop.stopId, {
          ...stop,
          places: this.matcher.placesOf({ kind: "uic", code: stop.eva }, IRIS_SOURCE),
          seenAt,
        });
        changed = true;
      }
      if (!changed) continue;
      trip.plannedStops = this.plans.idsOf(tripId).size;
      this.trips.set(tripId, trip);
      if (trip.stops.size > 0) this.assign(tripId, trip);
    }
  }

  /** Matches every trip again: a timetable version was loaded, or the planned book came from a checkpoint. */
  learnAgain(): void {
    for (const [tripId, trip] of this.trips) if (trip.stops.size > 0) this.assign(tripId, trip);
    this.learn(this.plans.tripIds());
  }

  trackOf(instanceId: string, call: PlannedCall, at: number): string | null {
    const tracks = new Set<string>();
    for (const tripId of this.byInstance.get(instanceId) ?? []) {
      for (const stop of this.trips.get(tripId)?.stops.values() ?? []) {
        if (stop.seenAt <= at && isCall(stop, call)) tracks.add(stop.platform);
      }
    }
    const [track] = tracks;
    return tracks.size === 1 && track !== undefined ? track : null;
  }

  instanceIds(): string[] {
    return [...this.byInstance.keys()];
  }

  /** Every stop place a planned track can stand at. */
  placeIds(): string[] {
    const places = new Set<string>();
    for (const trip of this.trips.values()) {
      for (const stop of trip.stops.values()) for (const place of stop.places) places.add(place);
    }
    return [...places];
  }

  /** Forgets the trips the planned book has dropped. */
  prune(): void {
    for (const [tripId, trip] of [...this.trips]) {
      if (this.plans.idsOf(tripId).size > 0) continue;
      this.release(tripId, trip);
      this.trips.delete(tripId);
    }
  }

  private assign(tripId: string, trip: LearnedTrip): void {
    const observation = irisPlanObservation(tripId, this.plans);
    const outcome = observation && this.matcher.matchIrisEveryCategory(observation).outcome;
    const instanceId = outcome?.kind === "matched" ? outcome.run.instanceId : null;
    if (instanceId === trip.instanceId) return;
    this.release(tripId, trip);
    trip.instanceId = instanceId;
    if (instanceId === null) return;
    const trips = this.byInstance.get(instanceId) ?? new Set<string>();
    trips.add(tripId);
    this.byInstance.set(instanceId, trips);
  }

  private release(tripId: string, trip: LearnedTrip): void {
    if (trip.instanceId === null) return;
    const trips = this.byInstance.get(trip.instanceId);
    trips?.delete(tripId);
    if (trips?.size === 0) this.byInstance.delete(trip.instanceId);
  }
}

import type { DB } from "@gerlines/db";
import {
  type DetailRef,
  DetailRepository,
  recordedDetail,
  recordedInstanceRef,
} from "@gerlines/live/detail-history";
import type { TrainDetail } from "@gerlines/schema";
import { addDays, localDate } from "@gerlines/schema/service-day";
import type { Kysely } from "kysely";
import { type DayTrip, type DayTrips, type ServiceDay, tripsOf } from "../boards/day-trips.ts";

export type TripRef = DetailRef;

/** The detail of a trip instance as the recorded history knew it at an instant (epoch ms), null when unknown. */
export interface RecordedTrainReader {
  detail(tripInstanceId: string, at: number): Promise<TrainDetail | null>;
}

export interface RecordedTrainsOptions {
  /** The instance realtime recorded under the id. */
  readonly realtimeRef: (tripInstanceId: string, at: number) => Promise<TripRef | null>;
  /** The timetable run of the id on the service day of the instant or the day before. */
  readonly timetableRef: (tripInstanceId: string, at: number) => Promise<TripRef | null>;
  readonly build: (ref: TripRef, at: number) => Promise<TrainDetail | null>;
}

/** Past train details: realtime's own instances first, else the timetable run, built as of the instant. */
export class RecordedTrains implements RecordedTrainReader {
  readonly #options: RecordedTrainsOptions;

  constructor(options: RecordedTrainsOptions) {
    this.#options = options;
  }

  async detail(tripInstanceId: string, at: number): Promise<TrainDetail | null> {
    const ref =
      (await this.#options.realtimeRef(tripInstanceId, at)) ??
      (await this.#options.timetableRef(tripInstanceId, at));
    return ref === null ? null : this.#options.build(ref, at);
  }
}

const tripIndexes = new WeakMap<ServiceDay, ReadonlyMap<string, DayTrip>>();

function tripIndex(day: ServiceDay): ReadonlyMap<string, DayTrip> {
  const held = tripIndexes.get(day);
  if (held) return held;
  const index = new Map(tripsOf(day, day.rows).map((trip) => [trip.tripInstanceId, trip]));
  tripIndexes.set(day, index);
  return index;
}

/** The timetable run of a trip instance id among the trips of the instant's service day and the day before. */
export function timetableRefOf(days: Pick<DayTrips, "of">) {
  return async (tripInstanceId: string, at: number): Promise<TripRef | null> => {
    const today = localDate(at);
    for (const date of [today, addDays(today, -1)]) {
      const trip = tripIndex(await days.of(date)).get(tripInstanceId);
      if (trip) {
        return {
          tripInstanceId,
          serviceDate: trip.serviceDate,
          feedVersionId: trip.version,
          tripKey: trip.tripKey,
          frameKey: null,
        };
      }
    }
    return null;
  };
}

/** Past train details over the read-only boards database and its day trips. */
export function recordedTrainsOver(db: Kysely<DB>, days: Pick<DayTrips, "of">): RecordedTrains {
  const repository = new DetailRepository(db);
  return new RecordedTrains({
    realtimeRef: (id, at) => recordedInstanceRef(db, id, at),
    timetableRef: timetableRefOf(days),
    build: (ref, at) => recordedDetail(repository, ref, at),
  });
}

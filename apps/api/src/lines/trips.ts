import type { DB } from "@gerlines/db";
import type { LineTrip, LineTripCall, LineTrips } from "@gerlines/schema/line-runs";
import { serviceDayReference } from "@gerlines/schema/service-day";
import { type Kysely, sql } from "kysely";
import type { DayTrip, StopForecast, TripForecast } from "../boards/day-trips.ts";
import type { PatternStop } from "../boards/timetable.ts";
import type { CatalogueLine, LineCatalogue } from "./catalogue.ts";
import type { LineShape } from "./service.ts";

export interface TimetableStop {
  readonly arrivalS: number | null;
  readonly departureS: number | null;
}

/** The scheduled times of trips per stop index, in seconds of the service day. */
export async function readStopTimes(
  db: Kysely<DB>,
  version: number,
  tripKeys: readonly string[],
): Promise<ReadonlyMap<string, ReadonlyMap<number, TimetableStop>>> {
  const result = await sql<{
    trip_key: string;
    indexes: number[];
    arrivals: (number | null)[];
    departures: (number | null)[];
  }>`
    SELECT trip_key, array_agg(stop_index ORDER BY stop_index) AS indexes,
           array_agg(arrival_s ORDER BY stop_index) AS arrivals,
           array_agg(departure_s ORDER BY stop_index) AS departures
      FROM stop_time WHERE feed_version_id = ${version} AND trip_key = ANY(${[...tripKeys]}::text[])
     GROUP BY trip_key`.execute(db);
  return new Map(
    result.rows.map((row) => [
      row.trip_key,
      new Map(
        row.indexes.map((stopIndex, position) => [
          stopIndex,
          {
            arrivalS: row.arrivals[position] ?? null,
            departureS: row.departures[position] ?? null,
          },
        ]),
      ),
    ]),
  );
}

const EARTH_M = 6_371_008.8;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

export function metresBetween(
  a: { readonly lon: number; readonly lat: number },
  b: { readonly lon: number; readonly lat: number },
): number {
  const h =
    Math.sin(radians(b.lat - a.lat) / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(b.lon - a.lon) / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The stops of direction 0 with their distance along the track, else along straight lines between them. */
export function axisOf(
  catalogue: LineCatalogue,
  line: CatalogueLine,
  shape: LineShape,
): Pick<LineTrips, "axis" | "axisKind"> {
  const stops = line.mains[0].stops.flatMap((stop) => catalogue.places[stop] ?? []);
  const arcs = shape.stopArcM?.length === stops.length ? shape.stopArcM : null;
  let straight = 0;
  return {
    axisKind: arcs === null ? "straight" : "measured",
    axis: stops.map((stop, index) => {
      const before = stops[index - 1];
      if (before) straight += metresBetween(before, stop);
      const distance = arcs === null ? straight : (arcs[index] ?? 0);
      return { stopPlaceId: stop.id, name: stop.name, distanceM: Math.round(distance) };
    }),
  };
}

interface TripInput {
  readonly trip: DayTrip;
  readonly direction: 0 | 1;
  readonly stops: readonly PatternStop[];
  readonly times: ReadonlyMap<number, TimetableStop>;
  readonly forecast: TripForecast | undefined;
}

function tripCall(
  stop: number,
  scheduled: TimetableStop,
  ends: { readonly first: boolean; readonly last: boolean },
  forecast: StopForecast | undefined,
  day: { readonly start: number; readonly at: number },
): LineTripCall {
  const seconds = (time: number | null) =>
    time === null ? null : Math.round((time - day.start) / 1000);
  const cancelled = forecast?.cancelled ?? false;
  const arrival = cancelled || ends.first ? null : (forecast?.arrival ?? null);
  const departure = cancelled || ends.last ? null : (forecast?.departure ?? null);
  const latest = departure ?? arrival;
  return {
    stop,
    scheduledArrivalS: ends.first ? null : (scheduled.arrivalS ?? scheduled.departureS),
    scheduledDepartureS: ends.last ? null : (scheduled.departureS ?? scheduled.arrivalS),
    arrivalS: seconds(arrival),
    departureS: seconds(departure),
    kind: latest === null ? "none" : latest <= day.at ? "happened" : "predicted",
    cancelled,
  };
}

/** One trip on the axis: each stop of its pattern that the axis holds, the others counted. */
export function lineTripOf(
  input: TripInput,
  axis: ReadonlyMap<string, number>,
  serviceDate: string,
  at: number,
): LineTrip {
  const { trip, stops, times, forecast } = input;
  const day = { start: serviceDayReference(serviceDate), at };
  const lastIndex = stops.at(-1)?.stopIndex;
  const calls = stops.flatMap((stop): LineTripCall[] => {
    const position = axis.get(stop.stopPlaceId);
    const scheduled = times.get(stop.stopIndex);
    if (position === undefined || !scheduled) return [];
    const ends = { first: stop.stopIndex === 0, last: stop.stopIndex === lastIndex };
    return [tripCall(position, scheduled, ends, forecast?.stops.get(stop.stopIndex), day)];
  });
  return {
    tripInstanceId: trip.tripInstanceId,
    title: trip.train.title,
    trainNumber: trip.train.trainNumber,
    direction: input.direction,
    cancelled: calls.length > 0 && calls.every((call) => call.cancelled),
    calls,
    offAxis: stops.length - calls.length,
  };
}

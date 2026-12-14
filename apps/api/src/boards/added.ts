import type { DB } from "@gerlines/db";
import { TRAIN_CATEGORIES, type TrainCategory } from "@gerlines/schema";
import { type Kysely, sql } from "kysely";
import { monotonicNow } from "../monotonic.ts";
import { epochMs } from "./epoch-ms.ts";
import { Memo, type PatternStop, type PlannedCall } from "./timetable.ts";

export interface AddedStop extends PatternStop {
  readonly arrival: number | null;
  readonly departure: number | null;
  readonly platform: string | null;
}

/** A train a realtime feed added to the timetable, as the feed first described it. */
export interface AddedTrain {
  readonly tripInstanceId: string;
  readonly serviceDate: string;
  /** When the feed first named it: a board of an earlier instant does not know it. */
  readonly knownAt: number;
  readonly trainNumber: string | null;
  readonly category: string | null;
  readonly operator: { readonly id: string; readonly name: string } | null;
  readonly stops: readonly AddedStop[];
}

const DAY_TTL_MS = 60_000;
const DAYS_MAX = 8;
const CATEGORIES: ReadonlySet<string> = new Set(TRAIN_CATEGORIES);

interface AddedRow {
  id: string;
  known: number;
  train_number: string | null;
  category: string | null;
  operator_id: string | null;
  operator_name: string | null;
  stop_index: number;
  stop_place_id: string;
  name: string;
  arrival: number | null;
  departure: number | null;
  platform: string | null;
}

/** The added trains of service days; a hundred or so a day, read a day at a time and kept for a minute. */
export class AddedTrains {
  private readonly db: Kysely<DB>;
  private readonly days: Memo<readonly AddedTrain[]>;

  constructor(db: Kysely<DB>, now: () => number = monotonicNow) {
    this.db = db;
    this.days = new Memo(DAYS_MAX, now);
  }

  of(date: string): Promise<readonly AddedTrain[]> {
    return this.days.get(date, DAY_TTL_MS, () => this.read(date));
  }

  private async read(date: string): Promise<readonly AddedTrain[]> {
    const result = await sql<AddedRow>`
      SELECT t.trip_instance_id::text AS id, ${epochMs("t.first_observed_at")} AS known, t.train_number,
             t.category_code AS category, t.operator_id, coalesce(o.brand_name, o.name) AS operator_name,
             e.stop_index, e.stop_place_id::text AS stop_place_id, coalesce(d.name, p.name) AS name,
             ${epochMs("e.scheduled_arrival")} AS arrival, ${epochMs("e.scheduled_departure")} AS departure,
             e.platform_scheduled AS platform
        FROM (SELECT * FROM trip_instance WHERE service_date = ${date}::date AND is_added) t
       CROSS JOIN LATERAL (
         SELECT DISTINCT ON (e.stop_index) e.* FROM stop_event e
          WHERE e.service_date = ${date}::date AND e.trip_instance_id = t.trip_instance_id
            AND e.source_id = t.first_source_id
          ORDER BY e.stop_index
       ) e
        JOIN stop_place p ON p.stop_place_id = e.stop_place_id
        LEFT JOIN stop_place_display_name d ON d.stop_place_id = p.stop_place_id
        LEFT JOIN operator o ON o.operator_id = t.operator_id
       ORDER BY 1, e.stop_index`.execute(this.db);
    const trains = new Map<string, AddedTrain & { readonly stops: AddedStop[] }>();
    for (const row of result.rows) {
      const train = trains.get(row.id) ?? {
        tripInstanceId: row.id,
        serviceDate: date,
        knownAt: Math.round(row.known),
        trainNumber: row.train_number,
        category: row.category,
        operator:
          row.operator_id !== null && row.operator_name !== null
            ? { id: row.operator_id, name: row.operator_name }
            : null,
        stops: [],
      };
      train.stops.push({
        stopIndex: row.stop_index,
        stopPlaceId: row.stop_place_id,
        name: row.name,
        arrival: row.arrival,
        departure: row.departure,
        platform: row.platform,
      });
      trains.set(row.id, train);
    }
    return [...trains.values()];
  }
}

/** The calls of added trains at a station; `named` ones can be rows of a board, the others have nothing to be called by. */
export function addedCalls(
  trains: readonly AddedTrain[],
  stopPlaceIds: ReadonlySet<string>,
): { readonly named: PlannedCall[]; readonly unnamed: PlannedCall[] } {
  const calls = trains.flatMap((train) =>
    train.stops
      .filter(({ stopPlaceId }) => stopPlaceIds.has(stopPlaceId))
      .map((stop) => addedCall(train, stop)),
  );
  return {
    named: calls.filter(({ train }) => train.trainNumber !== null),
    unnamed: calls.filter(({ train }) => train.trainNumber === null),
  };
}

function addedCall(train: AddedTrain, stop: AddedStop): PlannedCall {
  const category = train.category ?? "other";
  const last = train.stops.at(-1)?.stopIndex ?? stop.stopIndex;
  return {
    tripInstanceId: train.tripInstanceId,
    serviceDate: train.serviceDate,
    version: 0,
    patternId: train.tripInstanceId,
    routeKey: "",
    tripKey: "",
    stopIndex: stop.stopIndex,
    stopCount: last + 1,
    stopPlaceId: stop.stopPlaceId,
    platform: stop.platform,
    dhid: null,
    arrival: stop === train.stops[0] ? null : (stop.arrival ?? stop.departure),
    departure: stop.stopIndex === last ? null : (stop.departure ?? stop.arrival),
    boarding: true,
    alighting: true,
    added: { knownAt: train.knownAt },
    train: {
      title: train.trainNumber ?? "-",
      productName: null,
      line: null,
      trainNumber: train.trainNumber,
      category: (CATEGORIES.has(category) ? category : "other") as TrainCategory,
      foreign: false,
      operator: train.operator,
    },
  };
}

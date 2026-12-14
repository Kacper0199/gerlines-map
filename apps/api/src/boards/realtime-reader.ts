import type { DB } from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import { epochMs } from "./epoch-ms.ts";
import type {
  CallHistory,
  FoldedCall,
  PlatformChange,
  PredictionChange,
  SourceSpan,
} from "./realtime.ts";

export interface WantedCall {
  readonly tripInstanceId: string;
  readonly stopIndex: number;
  readonly serviceDate: string;
}

/** Calls read by one statement; more are read side by side, since each trip is its own index search. */
const CALLS_PER_STATEMENT = 60;
const HOUR_MS = 3_600_000;
/** Realtime is read from a day before the first call (a train cancelled the evening before) to 12 h after the last. */
const BEFORE_MS = 24 * HOUR_MS;
const AFTER_MS = 12 * HOUR_MS;

interface HistoryRow {
  position: number;
  kind: "change" | "other" | "fold" | "span";
  source_id: string;
  stop_index: number | null;
  observed: number;
  arrival: number | null;
  departure: number | null;
  arrival_delay_s: number | null;
  departure_delay_s: number | null;
  cancelled: boolean | null;
  flag: boolean | null;
  platform_scheduled: string | null;
  platform_actual: string | null;
}

interface Building extends CallHistory {
  readonly changes: PredictionChange[];
  readonly otherStops: PredictionChange[];
  readonly folded: FoldedCall[];
  readonly platforms: PlatformChange[];
  readonly spans: SourceSpan[];
}

function place(row: HistoryRow, into: Building): void {
  const state = {
    sourceId: row.source_id,
    observedAt: Math.round(row.observed),
    arrival: row.arrival,
    departure: row.departure,
    arrivalDelayS: row.arrival_delay_s,
    departureDelayS: row.departure_delay_s,
    cancelled: row.cancelled ?? false,
  };
  if (row.kind === "span") {
    into.spans.push({ sourceId: row.source_id, last: Math.round(row.observed) });
  } else if (row.kind === "fold") {
    into.folded.push({
      ...state,
      additional: row.flag ?? false,
      platformScheduled: row.platform_scheduled,
      platformActual: row.platform_actual,
    });
  } else {
    const change = { ...state, stopIndex: row.stop_index ?? 0, explicit: row.flag ?? false };
    (row.kind === "change" ? into.changes : into.otherStops).push(change);
  }
}

/** Reads the recorded realtime of calls, whole histories, so an answer for any instant needs no further read. */
export class RealtimeReader {
  private readonly db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.db = db;
  }

  /** One history per wanted call, in their order; `fromMs` and `toMs` bound the calls' scheduled times. */
  async histories(
    wanted: readonly WantedCall[],
    fromMs: number,
    toMs: number,
  ): Promise<CallHistory[]> {
    const built: Building[] = wanted.map(() => ({
      changes: [],
      otherStops: [],
      folded: [],
      platforms: [],
      spans: [],
    }));
    const span = { from: new Date(fromMs - BEFORE_MS), to: new Date(toMs + AFTER_MS) };
    const starts: number[] = [];
    for (let start = 0; start < wanted.length; start += CALLS_PER_STATEMENT) starts.push(start);
    await Promise.all(
      starts.map(async (start) => {
        const rows = await this.slice(wanted.slice(start, start + CALLS_PER_STATEMENT), span);
        for (const row of rows) {
          const into = built[start + row.position - 1];
          if (into) place(row, into);
        }
      }),
    );
    await Promise.all([
      this.platformChanges(wanted, built, span),
      this.reinstatements(wanted, built, span),
    ]);
    return built;
  }

  /**
   * `OFFSET 0` keeps each inner read an index search per call: without it the planner joins the whole day of the
   * compressed chunks.
   */
  private async slice(
    wanted: readonly WantedCall[],
    span: { readonly from: Date; readonly to: Date },
  ): Promise<HistoryRow[]> {
    const days = [...new Set(wanted.map((call) => call.serviceDate))];
    const result = await sql<HistoryRow>`
      WITH w AS MATERIALIZED (
        SELECT * FROM unnest(${wanted.map((call) => call.tripInstanceId)}::uuid[],
                             ${wanted.map((call) => call.stopIndex)}::smallint[],
                             ${wanted.map((call) => call.serviceDate)}::date[])
               WITH ORDINALITY AS u (id, stop_index, day, position)
      )
      SELECT w.position::int AS position,
             CASE WHEN f.stop_index = w.stop_index THEN 'change' ELSE 'other' END AS kind,
             f.source_id, f.stop_index, ${epochMs("f.observed_at")} AS observed,
             ${epochMs("f.predicted_arrival")} AS arrival, ${epochMs("f.predicted_departure")} AS departure,
             f.arrival_delay_s, f.departure_delay_s, f.cancelled, f.explicit AS flag,
             NULL::text AS platform_scheduled, NULL::text AS platform_actual
        FROM w CROSS JOIN LATERAL (
          SELECT * FROM stop_event_forecast f
           WHERE f.trip_instance_id = w.id AND f.observed_at >= ${span.from} AND f.observed_at < ${span.to}
             AND (f.stop_index = w.stop_index OR f.cancelled)
          OFFSET 0
        ) f
      UNION ALL
      SELECT w.position::int, 'fold', e.source_id, e.stop_index, ${epochMs("e.observed_at")},
             ${epochMs("e.final_arrival")}, ${epochMs("e.final_departure")},
             extract(epoch FROM e.final_arrival - e.scheduled_arrival)::int,
             extract(epoch FROM e.final_departure - e.scheduled_departure)::int,
             e.cancelled, e.additional, e.platform_scheduled, e.platform_actual
        FROM w CROSS JOIN LATERAL (
          SELECT * FROM stop_event e
           WHERE e.service_date = ANY(${days}::date[]) AND e.service_date = w.day
             AND e.trip_instance_id = w.id AND e.stop_index = w.stop_index
          OFFSET 0
        ) e
      UNION ALL
      SELECT w.position::int, 'span', s.source_id, NULL, ${epochMs("s.last_observed_at")}, NULL,
             NULL, NULL, NULL, NULL, NULL, NULL, NULL
        FROM w JOIN trip_instance_source s ON s.trip_instance_id = w.id`.execute(this.db);
    return result.rows;
  }

  private async platformChanges(
    wanted: readonly WantedCall[],
    built: readonly Building[],
    span: { readonly from: Date; readonly to: Date },
  ): Promise<void> {
    const positions = new Map<string, number>();
    wanted.forEach((call, position) => {
      if (built[position]?.folded.some((row) => row.platformActual !== null)) {
        positions.set(`${call.tripInstanceId}:${call.stopIndex}`, position);
      }
    });
    if (positions.size === 0) return;
    const ids = [...new Set([...positions.keys()].map((key) => key.slice(0, key.indexOf(":"))))];
    const result = await sql<{
      id: string;
      stop_index: number;
      source_id: string;
      occurred: number;
      actual: string | null;
    }>`
      SELECT e.trip_instance_id::text AS id, e.stop_index, e.source_id, ${epochMs("e.occurred_at")} AS occurred,
             e.payload ->> 'actual' AS actual
        FROM event e
       WHERE e.event_type = 'PlatformChanged' AND e.trip_instance_id = ANY(${ids}::uuid[])
         AND e.occurred_at >= ${span.from} AND e.occurred_at < ${span.to}`.execute(this.db);
    for (const row of result.rows) {
      const position = positions.get(`${row.id}:${row.stop_index}`);
      if (position === undefined) continue;
      built[position]?.platforms.push({
        sourceId: row.source_id,
        occurredAt: Math.round(row.occurred),
        actual: row.actual,
      });
    }
  }

  /** The later changes of the stops a trip had cancelled: a stop the feed takes back into the run is served again. */
  private async reinstatements(
    wanted: readonly WantedCall[],
    built: readonly Building[],
    span: { readonly from: Date; readonly to: Date },
  ): Promise<void> {
    const asked = built.flatMap((history, position) => {
      const stops = [...new Set(history.otherStops.map((row) => row.stopIndex))];
      const id = wanted[position]?.tripInstanceId;
      return id === undefined || stops.length === 0 ? [] : [{ position, id, stops }];
    });
    if (asked.length === 0) return;
    const result = await sql<HistoryRow>`
      SELECT w.position, 'other' AS kind, f.source_id, f.stop_index, ${epochMs("f.observed_at")} AS observed,
             NULL::float8 AS arrival, NULL::float8 AS departure, NULL::int AS arrival_delay_s,
             NULL::int AS departure_delay_s, f.cancelled, f.explicit AS flag,
             NULL::text AS platform_scheduled, NULL::text AS platform_actual
        FROM unnest(${asked.map(({ position }) => position)}::int[], ${asked.map(({ id }) => id)}::uuid[],
                    ${asked.map(({ stops }) => stops.join(","))}::text[]) AS w (position, id, stops)
       CROSS JOIN LATERAL (
          SELECT * FROM stop_event_forecast f
           WHERE f.trip_instance_id = w.id AND NOT f.cancelled
             AND f.stop_index = ANY(string_to_array(w.stops, ',')::smallint[])
             AND f.observed_at >= ${span.from} AND f.observed_at < ${span.to}
          OFFSET 0
        ) f`.execute(this.db);
    for (const row of result.rows) {
      const into = built[row.position];
      if (into) place(row, into);
    }
  }
}

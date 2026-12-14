import type { DB } from "@gerlines/db";
import {
  type LineProfile,
  PROFILE_HOUR_MIN_RUNS,
  PROFILE_LOSS_SECONDS,
  PROFILE_MIN_RUNS,
  type ProfileDirection,
  type ProfileFigures,
  type ProfileHour,
  type ProfileSection,
} from "@gerlines/schema/line-runs";
import { addDays } from "@gerlines/schema/service-day";
import { type Kysely, sql } from "kysely";
import type { CatalogueLine, LineCatalogue } from "./catalogue.ts";
import type { LineShape } from "./service.ts";

/** The figures of one section, over all hours (`hour` null) or one German local hour. */
export interface SectionRow {
  readonly direction: number;
  readonly section: number;
  readonly hour: number | null;
  readonly runs: number;
  readonly median: number;
  readonly p90: number;
  readonly losing: number;
  readonly gaining: number;
  readonly mean: number;
  readonly delay: number;
  readonly run_scheduled: number;
  readonly run_actual: number;
}

export interface SectionPair {
  readonly direction: 0 | 1;
  readonly section: number;
  readonly from: string;
  readonly to: string;
}

export interface ProfileReads {
  readonly rows: readonly SectionRow[];
  readonly days: number;
  readonly sourceIds: readonly string[];
}

/** The neighbouring stops of each direction's main run. */
export function pairsOf(catalogue: LineCatalogue, line: CatalogueLine): SectionPair[] {
  return ([0, 1] as const).flatMap((direction) => {
    const stops = line.mains[direction]?.stops ?? [];
    return stops.slice(1).flatMap((stop, section): SectionPair[] => {
      const from = catalogue.places[stops[section] ?? -1];
      const to = catalogue.places[stop];
      return from && to ? [{ direction, section, from: from.id, to: to.id }] : [];
    });
  });
}

/**
 * The observed legs of the line's trains on the section pairs from `from` to `to`, the service day of `at`: earlier days
 * from the leg rollup (one source per leg), the day itself and the one before, whose trains run on after midnight, from
 * the legs observed by `at`, with the same source order.
 * The line's trains are those with its names and operators, so every timetable version of the span counts.
 */
export async function readProfile(
  db: Kysely<DB>,
  line: CatalogueLine,
  pairs: readonly SectionPair[],
  span: { readonly from: string; readonly to: string; readonly at: Date },
  hours: boolean,
): Promise<ProfileReads> {
  const names = [...new Set(line.patterns.map((pattern) => pattern.rawName))];
  const operators = [...new Set(line.patterns.flatMap((pattern) => pattern.operatorId ?? []))];
  const places = [...new Set(pairs.flatMap(({ from, to }) => [from, to]))];
  const observedFrom = sql`greatest(${span.from}::date, ${span.to}::date - 1)`;
  const legs = sql`
    runs AS MATERIALIZED (
      SELECT ti.trip_instance_id, ti.service_date, ti.category_code
        FROM route r
        JOIN trip t ON t.feed_version_id = r.feed_version_id AND t.route_key = r.route_key
        JOIN trip_instance ti ON ti.feed_version_id = t.feed_version_id AND ti.trip_key = t.trip_key
       WHERE r.short_name = ANY(${names}::text[]) AND ti.operator_id = ANY(${operators}::text[])
         AND ti.service_date BETWEEN ${observedFrom} AND ${span.to}::date
    ),
    pairs AS MATERIALIZED (
      SELECT * FROM unnest(${pairs.map((pair) => pair.direction)}::int[], ${pairs.map((pair) => pair.section)}::int[],
                           ${pairs.map((pair) => pair.from)}::uuid[], ${pairs.map((pair) => pair.to)}::uuid[])
             AS p (direction, section, from_place, to_place)
    ),
    held AS (
      SELECT s.day::date AS day, s.trip_instance_id, s.from_index, s.source_id, s.from_stop_place_id,
             s.to_stop_place_id, s.delay_gain_s, s.arr_delay_to_s, s.run_sched_s, s.run_act_s
        FROM stat_segment s
       WHERE s.day >= ${span.from}::date AND s.day < ${span.to}::date - 1
         AND s.from_stop_place_id = ANY(${places}::uuid[]) AND s.to_stop_place_id = ANY(${places}::uuid[])
         AND s.line_name = ANY(${names}::text[]) AND s.operator_id = ANY(${operators}::text[])
      UNION ALL
      SELECT o.* FROM (
        SELECT DISTINCT ON (s.trip_instance_id, s.from_index)
               s.service_date AS day, s.trip_instance_id, s.from_index, s.source_id, s.from_stop_place_id,
               s.to_stop_place_id, s.delay_gain_s, s.arr_delay_to_s, s.run_sched_s, s.run_act_s
          FROM runs ru
          JOIN segment_obs s ON s.service_date = ru.service_date AND s.trip_instance_id = ru.trip_instance_id
         WHERE s.service_date BETWEEN ${observedFrom} AND ${span.to}::date
           AND s.observed_at <= ${span.at}
         ORDER BY s.trip_instance_id, s.from_index, stat_source_key(ru.category_code, s.source_id, NULL)
      ) o
    ),
    legs AS MATERIALIZED (
      SELECT p.direction, p.section, h.* FROM pairs p
        JOIN held h ON h.from_stop_place_id = p.from_place AND h.to_stop_place_id = p.to_place
       WHERE h.run_act_s > 0 AND h.run_sched_s >= 0
    )`;
  const hour = hours
    ? sql`, hourly AS MATERIALIZED (
        SELECT l.*, (st.departure_s / 3600) % 24 AS hour
          FROM legs l
          JOIN trip_instance ti ON ti.trip_instance_id = l.trip_instance_id
          LEFT JOIN stop_time st ON st.feed_version_id = ti.feed_version_id AND st.trip_key = ti.trip_key
           AND st.stop_index = l.from_index)`
    : sql`, hourly AS (SELECT l.*, NULL::int AS hour FROM legs l)`;
  const [figures, coverage] = await Promise.all([
    sql<SectionRow & { whole: boolean }>`
      WITH ${legs} ${hour}
      SELECT direction, section, CASE WHEN grouping(hour) = 1 THEN NULL ELSE hour END AS hour,
             grouping(hour) = 1 AS whole, count(*)::int AS runs,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY delay_gain_s) AS median,
             percentile_cont(0.9) WITHIN GROUP (ORDER BY delay_gain_s) AS p90,
             (count(*) FILTER (WHERE delay_gain_s >= ${PROFILE_LOSS_SECONDS}))::int AS losing,
             (count(*) FILTER (WHERE delay_gain_s < ${-PROFILE_LOSS_SECONDS}))::int AS gaining,
             avg(delay_gain_s)::float8 AS mean,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY arr_delay_to_s) AS delay,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY run_sched_s) AS run_scheduled,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY run_act_s) AS run_actual
        FROM hourly
       GROUP BY GROUPING SETS ((direction, section), (direction, section, hour))`.execute(db),
    sql<{ days: number; sources: string[] | null }>`
      WITH ${legs}
      SELECT count(DISTINCT day)::int AS days, array_agg(DISTINCT source_id) AS sources FROM legs`.execute(
      db,
    ),
  ]);
  return {
    rows: figures.rows.filter((row) => row.whole || (hours && row.hour !== null)),
    days: coverage.rows[0]?.days ?? 0,
    sourceIds: coverage.rows[0]?.sources ?? [],
  };
}

/** The figures of a section from `minRuns` runs on; below it the numbers are left out, never shown as zero. */
export function figuresOf(row: SectionRow | undefined, minRuns: number): ProfileFigures {
  if (!row || row.runs < minRuns) {
    return {
      status: row ? "too_few_runs" : "no_runs",
      runs: row?.runs ?? 0,
      medianChangeS: null,
      p90ChangeS: null,
      losingShare: null,
      gainingShare: null,
      meanChangeS: null,
      medianDelayS: null,
    };
  }
  return {
    status: "known",
    runs: row.runs,
    medianChangeS: Math.round(row.median),
    p90ChangeS: Math.round(row.p90),
    losingShare: Math.round((row.losing / row.runs) * 1000) / 1000,
    gainingShare: Math.round((row.gaining / row.runs) * 1000) / 1000,
    meanChangeS: Math.round(row.mean),
    medianDelayS: Math.round(row.delay),
  };
}

const kmh = (metres: number, seconds: number) =>
  seconds > 0 && metres > 0 ? Math.round((metres / seconds) * 36) / 10 : null;

function hoursOf(rows: readonly SectionRow[], sections: number): ProfileHour[] {
  const hours = [...new Set(rows.flatMap(({ hour }) => hour ?? []))].sort((a, b) => a - b);
  return hours.map((hour) => {
    const bySection = new Map(
      rows.filter((row) => row.hour === hour).map((row) => [row.section, row]),
    );
    return {
      hour,
      sections: Array.from({ length: sections }, (_, section) => {
        const { status, runs, medianChangeS, p90ChangeS, losingShare, gainingShare, meanChangeS } =
          figuresOf(bySection.get(section), PROFILE_HOUR_MIN_RUNS);
        return {
          status,
          runs,
          medianChangeS,
          p90ChangeS,
          losingShare,
          gainingShare,
          meanChangeS,
        };
      }),
    };
  });
}

/** One direction of the profile from its section rows and the arc lengths of its stops. */
export function profileDirection(
  catalogue: LineCatalogue,
  line: CatalogueLine,
  direction: 0 | 1,
  shape: LineShape,
  rows: readonly SectionRow[],
  hours: boolean,
): ProfileDirection | null {
  const stops = line.mains[direction]?.stops.flatMap((stop) => catalogue.places[stop] ?? []) ?? [];
  const first = stops[0];
  const last = stops.at(-1);
  if (!first || !last || stops.length < 2) return null;
  const own = rows.filter((row) => row.direction === direction);
  const whole = new Map(own.filter(({ hour }) => hour === null).map((row) => [row.section, row]));
  const arcs = shape.stopArcM?.length === stops.length ? shape.stopArcM : null;
  const place = (stop: (typeof stops)[number]) => ({ stopPlaceId: stop.id, name: stop.name });
  const sections = stops.slice(1).map((to, index): ProfileSection => {
    const row = whole.get(index);
    const figures = figuresOf(row, PROFILE_MIN_RUNS);
    const fromM = arcs === null ? null : Math.round(arcs[index] ?? 0);
    const toM = arcs === null ? null : Math.round(arcs[index + 1] ?? 0);
    const known = row !== undefined && figures.status === "known" && fromM !== null && toM !== null;
    return {
      index,
      from: place(stops[index] ?? to),
      to: place(to),
      fromM,
      toM,
      ...figures,
      speed: {
        scheduledKmh: known ? kmh(toM - fromM, row.run_scheduled) : null,
        observedKmh: known ? kmh(toM - fromM, row.run_actual) : null,
      },
    };
  });
  return {
    direction,
    from: place(first),
    to: place(last),
    lengthM: shape.lengthM === null ? null : Math.round(shape.lengthM),
    sections,
    ...(hours
      ? {
          hours: hoursOf(
            own.filter(({ hour }) => hour !== null),
            sections.length,
          ),
        }
      : {}),
  };
}

export const profileSpan = (serviceDate: string, days: number) => ({
  from: addDays(serviceDate, 1 - days),
  to: serviceDate,
});

export const PROFILE_LIMITS: Pick<LineProfile, "minRuns" | "hourMinRuns" | "lossSeconds"> = {
  minRuns: PROFILE_MIN_RUNS,
  hourMinRuns: PROFILE_HOUR_MIN_RUNS,
  lossSeconds: PROFILE_LOSS_SECONDS,
};

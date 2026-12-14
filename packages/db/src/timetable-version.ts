import { type RawBuilder, sql } from "kysely";

/**
 * The order in which the loaded versions of one timetable are taken for a service day, as the realtime matcher does:
 * the newest one published before that day (realtime refers to a new feed from the day after its publication), else
 * the oldest. For `ORDER BY ... LIMIT 1` over `feed_version`.
 */
export function timetableVersionOrder(serviceDate: string): RawBuilder<unknown> {
  return sql`coalesce(published_on < ${serviceDate}::date, false) DESC,
             CASE WHEN published_on < ${serviceDate}::date THEN published_on END DESC NULLS LAST,
             published_on ASC,
             feed_version_id DESC`;
}

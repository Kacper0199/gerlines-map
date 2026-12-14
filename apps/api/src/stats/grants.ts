import type { DB } from "@gerlines/db";
import { type Kysely, sql } from "kysely";

/**
 * Relations the statistics role reads beside the rollups: the level-1 rollups and the trips, Länder, timetable
 * versions, sources and display names of the sources blocks, the backfill runs and the invalidation logs of the
 * settled marker (apps/api/README.md, Configuration).
 */
export const STATS_READ_GRANTS = [
  "stat_stop",
  "stat_segment",
  "trip_instance",
  "stop_place_land",
  "feed_version",
  "source",
  "stop_place_display_name",
  "ingest_run",
  "_timescaledb_catalog.continuous_agg",
  "_timescaledb_catalog.continuous_aggs_hypertable_invalidation_log",
  "_timescaledb_catalog.continuous_aggs_materialization_invalidation_log",
] as const;

/** The relations of `STATS_READ_GRANTS` the connected role may not read, or that the database does not hold. */
export async function missingStatsGrants(db: Kysely<DB>): Promise<string[]> {
  const result = await sql<{ name: string }>`
    SELECT name FROM unnest(${[...STATS_READ_GRANTS]}::text[]) WITH ORDINALITY AS wanted (name, at)
     WHERE to_regclass(name) IS NULL OR NOT has_table_privilege(to_regclass(name), 'SELECT')
     ORDER BY at`.execute(db);
  return result.rows.map((row) => row.name);
}

/** Says once in the log which of `STATS_READ_GRANTS` the role lacks; nothing when it has them all. */
export async function reportStatsGrants(
  missing: () => Promise<readonly string[]>,
  logger: { error(line: string): void },
): Promise<void> {
  try {
    const names = await missing();
    if (names.length > 0) {
      logger.error(
        `stats database role may not read ${names.join(", ")}: the statistics and sources blocks that read them fail or go without them until it may (apps/api/README.md, Configuration)`,
      );
    }
  } catch (error) {
    logger.error(
      `stats database grants not checked: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

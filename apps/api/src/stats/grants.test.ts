import { describe, expect, it } from "vitest";
import { reportStatsGrants, STATS_READ_GRANTS } from "./grants.ts";

function logger() {
  const lines: string[] = [];
  return { lines, error: (line: string) => void lines.push(line) };
}

describe("the statistics role's grants at start", () => {
  it("names every relation the role may not read", async () => {
    const log = logger();
    await reportStatsGrants(async () => ["ingest_run", "stop_place_display_name"], log);
    expect(log.lines).toEqual([
      "stats database role may not read ingest_run, stop_place_display_name: the statistics and sources blocks that read them fail or go without them until it may (apps/api/README.md, Configuration)",
    ]);
  });

  it("says nothing when the role reads them all", async () => {
    const log = logger();
    await reportStatsGrants(async () => [], log);
    expect(log.lines).toEqual([]);
  });

  it("says when the grants could not be checked, and does not throw", async () => {
    const log = logger();
    await reportStatsGrants(async () => {
      throw new Error("connection refused");
    }, log);
    expect(log.lines).toEqual(["stats database grants not checked: connection refused"]);
  });

  it("checks the tables of the figures' level-1 rollups, the sources blocks and the settled marker", () => {
    expect(STATS_READ_GRANTS).toEqual(
      expect.arrayContaining([
        "stat_stop",
        "stat_segment",
        "trip_instance",
        "feed_version",
        "source",
        "stop_place_display_name",
        "ingest_run",
        "_timescaledb_catalog.continuous_aggs_hypertable_invalidation_log",
        "_timescaledb_catalog.continuous_aggs_materialization_invalidation_log",
      ]),
    );
  });
});

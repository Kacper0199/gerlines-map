import { randomBytes } from "node:crypto";
import {
  createDatabase,
  type DB,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import { addDays, localDate } from "@gerlines/schema/service-day";
import { type Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { missingStatsGrants } from "./grants.ts";
import { withStatementTimeout } from "./lane.ts";
import { DatabaseStatsReader, StatsService } from "./service.ts";
import {
  databaseScopeReader,
  databaseSettledMarker,
  databaseTrainsReader,
  type ObservedRows,
} from "./sources.ts";

const serverUrl = resolveDatabaseUrl(process.env);
const required =
  process.env.GERLINES_DB_TESTS === "required" || ["1", "true"].includes(process.env.CI ?? "");

async function reachable(url: string): Promise<boolean> {
  const probe = createDatabase({ databaseUrl: url, applicationName: "gerlines-api-test" });
  try {
    await sql`SELECT 1`.execute(probe);
    return true;
  } catch {
    return false;
  } finally {
    await probe.destroy();
  }
}

const online = await reachable(serverUrl);
if (!online && required) {
  throw new Error(
    `database ${redactDatabaseUrl(serverUrl)} is not reachable and database tests are required`,
  );
}

const A = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const ABROAD = "6eda9b92-2ddf-5610-b59b-ed665a8b2610";
const D0 = "2026-10-26";
const D1 = "2026-10-27";
const D2 = "2026-10-28";

/** Two timetable versions, a recorded feed, a feed that only observed stops abroad, and a backfilled archive. */
const SEED = `
INSERT INTO source (source_id, name, licence, attribution) VALUES
  ('delfi-gtfs', 'DELFI test feed', 'CC-BY-4.0', 'Test'),
  ('delfi-gtfs-rt', 'DELFI realtime', 'CC-BY-4.0', 'Test'),
  ('pl-pkpic-gtfs-rt', 'Polish realtime', 'CC-BY-4.0', 'Test'),
  ('piebro-deutsche-bahn-data', 'Backfilled archive', 'CC-BY-4.0', 'Test');
INSERT INTO ingest_run (source_id, job, app_version) SELECT source_id, 'poll', '0.0.0-test' FROM source;
INSERT INTO raw_object (source_id, ingest_run_id, object_key, sha256, bytes, content_type, fetched_at, http_status)
  SELECT source_id, ingest_run_id, source_id || '/a', repeat('a', 64), 1, 'application/octet-stream',
         '2026-10-01T00:00:00Z', 200 FROM ingest_run;
INSERT INTO feed_version (feed_version_id, source_id, raw_object_id, published_on, feed_version, sha256, category_codes,
                          status, loaded_at, ingest_run_id)
  OVERRIDING SYSTEM VALUE
  SELECT v.id, 'delfi-gtfs', raw_object_id, v.published::date, v.name, repeat(v.hex, 64), '{reg}', 'loaded', now(),
         ingest_run_id
    FROM raw_object, (VALUES (7, '2026-10-01', '2026-10-17T14:46:34', 'b'), (8, '2026-10-28', '2026-10-24T10:00:00', 'c'))
         AS v (id, published, name, hex)
   WHERE source_id = 'delfi-gtfs';
INSERT INTO operator (operator_id, name, name_source_id) VALUES ('op-a', 'Operator A', 'delfi-gtfs');
INSERT INTO land_area (land_code, geom, edition, source_url, source_sha256, licence, attribution) VALUES
  ('DE-BY', ST_Multi(ST_MakeEnvelope(600000, 5300000, 700000, 5400000, 25832)), 'test', 'https://example.org/vg250',
   repeat('b', 64), 'DL-DE-BY-2.0', 'Test');
INSERT INTO stop_place (stop_place_id, name, name_source_id, geom_source_id, dhid, country_code, geom) VALUES
  ('${A}', 'A Hbf', 'delfi-gtfs', 'delfi-gtfs', 'de:09162:1', 'DE', ST_Transform(ST_SetSRID(ST_MakePoint(650000, 5350000), 25832), 4326)),
  ('${ABROAD}', 'Abroad', 'delfi-gtfs', 'delfi-gtfs', NULL, 'AT', ST_Transform(ST_SetSRID(ST_MakePoint(705000, 5350000), 25832), 4326));
INSERT INTO route (feed_version_id, route_key, short_name, gtfs_route_type, category_code, category_rule, is_foreign)
  SELECT v, 'r-re5', 'RE5', 2, 'reg', 'test', false FROM unnest(ARRAY[7, 8]) AS v;
INSERT INTO trip_pattern (feed_version_id, trip_pattern_id, route_key, stop_count)
  SELECT v, ('0190f000-0000-7000-8000-0000000000a' || v)::uuid, 'r-re5', 2 FROM unnest(ARRAY[7, 8]) AS v;
INSERT INTO service_calendar (feed_version_id, service_key, weekdays, start_date, end_date)
  SELECT v, 'daily', 127, '2026-10-01', '2026-12-31' FROM unnest(ARRAY[7, 8]) AS v;
INSERT INTO trip (feed_version_id, trip_key, route_key, service_key, trip_pattern_id, short_name, category_code,
                  is_foreign, first_departure_s, last_arrival_s)
  SELECT v, 'k100', 'r-re5', 'daily', ('0190f000-0000-7000-8000-0000000000a' || v)::uuid, '100', 'reg', false, 28800,
         32400 FROM unnest(ARRAY[7, 8]) AS v;
`;

interface Run {
  readonly id: string;
  readonly day: string;
  readonly version: number | null;
  readonly source: string;
  readonly backfill?: boolean;
  readonly places: readonly string[];
}

const RUNS: readonly Run[] = [
  {
    id: "0190f000-0000-7000-8000-0000000000d1",
    day: D0,
    version: null,
    source: "pl-pkpic-gtfs-rt",
    places: [ABROAD, ABROAD],
  },
  {
    id: "0190f000-0000-7000-8000-0000000000d2",
    day: D1,
    version: 7,
    source: "delfi-gtfs-rt",
    places: [A, ABROAD],
  },
  {
    id: "0190f000-0000-7000-8000-0000000000d3",
    day: D2,
    version: 8,
    source: "delfi-gtfs-rt",
    places: [A, A],
  },
  {
    id: "0190f000-0000-7000-8000-0000000000d4",
    day: D2,
    version: null,
    source: "piebro-deutsche-bahn-data",
    backfill: true,
    places: [A, A],
  },
];

function runSql(run: Run): string {
  const raw = `(SELECT raw_object_id FROM raw_object WHERE source_id = '${run.source}')`;
  const instance = `INSERT INTO trip_instance (trip_instance_id, service_date, feed_version_id, trip_key, operator_id,
      train_number, category_code, origin_stop_place_id, origin_departure, is_added, backfill, first_source_id,
      first_observed_at, first_raw_object_id)
    VALUES ('${run.id}', '${run.day}', ${run.version ?? "NULL"}, ${run.version ? "'k100'" : "NULL"}, 'op-a', '100',
      'reg', '${run.places[0]}', '${run.day}T07:00:00Z', ${run.version === null && !run.backfill}, ${run.backfill === true},
      '${run.source}', '${run.day}T06:00:00Z', ${raw});`;
  const stops = run.places.map((place, index) => {
    const at = `'${run.day}T0${7 + index}:00:00Z'`;
    return `INSERT INTO stop_event (service_date, trip_instance_id, stop_index, source_id, stop_place_id,
        scheduled_arrival, scheduled_departure, final_arrival, final_departure, final_quality, cancelled, additional,
        observed_at, raw_object_id)
      VALUES ('${run.day}', '${run.id}', ${index}, '${run.source}', '${place}', ${index > 0 ? at : "NULL"},
        ${index > 0 ? "NULL" : at}, ${index > 0 ? at : "NULL"}, ${index > 0 ? "NULL" : at}, 'live', false, false,
        '${run.day}T12:00:00Z', ${raw});`;
  });
  return [instance, ...stops].join("\n");
}

const ROLLUPS = [
  "stat_stop",
  "stat_segment",
  "station_day",
  "station_hour",
  "train_day",
  "line_day",
  "segment_day",
  "land_category_day",
  "land_category_hour",
];

describe.skipIf(!online)(
  online
    ? "the sources block over stop rows of several sources and versions"
    : `the sources block (skipped: no database at ${redactDatabaseUrl(serverUrl)})`,
  () => {
    const name = `gerlines_test_${randomBytes(6).toString("hex")}`;
    const databaseUrl = withDatabase(serverUrl, name);
    let admin: Kysely<DB>;
    let db: Kysely<DB>;
    let stats: StatsService;

    beforeAll(async () => {
      admin = createDatabase({ databaseUrl: serverUrl, applicationName: "gerlines-api-test" });
      await sql`CREATE DATABASE ${sql.id(name)} TEMPLATE template0`.execute(admin);
      await migrateUp({ databaseUrl, lockWaitMs: 1000 });
      db = createDatabase({ databaseUrl, applicationName: "gerlines-api-test", maxConnections: 2 });
      await sql`SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs
                 WHERE proc_name = 'policy_refresh_continuous_aggregate'`.execute(db);
      await sql.raw(SEED).execute(db);
      for (const run of RUNS) await sql.raw(runSql(run)).execute(db);
      for (const rollup of ROLLUPS) {
        await sql.raw(`CALL refresh_continuous_aggregate('${rollup}', NULL, NULL)`).execute(db);
      }
      stats = new StatsService(new DatabaseStatsReader(db), () =>
        Date.parse("2026-11-10T20:00:00Z"),
      );
    }, 180_000);

    afterAll(async () => {
      await db?.destroy();
      if (admin) {
        await sql`DROP DATABASE IF EXISTS ${sql.id(name)} WITH (FORCE)`.execute(admin);
        await admin.destroy();
      }
    });

    const named = (
      sources:
        | {
            role: string;
            id: string;
            version: string | null;
            from: string | null;
            to: string | null;
          }[]
        | undefined,
    ) => sources?.map(({ role, id, version, from, to }) => [role, id, version, from, to]);

    it("leaves out of the network a feed that observed only stops abroad, as its figures do", async () => {
      const answer = await stats.network({ from: D0, to: D2 });
      expect(answer.byDay.map((day) => day.day)).toEqual([D1, D2]);
      expect(answer.outsideGermany.foreignStops).toBeGreaterThan(0);
      expect(answer.sources?.some((source) => source.id === "pl-pkpic-gtfs-rt")).toBe(false);
      expect(answer.sources?.map((source) => source.from).sort()[0]).toBe(answer.byDay[0]?.day);
    });

    it("names recorded and backfilled sources and both timetable versions, each over its own days", async () => {
      expect(named((await stats.network({ from: D0, to: D2 })).sources)).toEqual([
        ["timetable", "delfi-gtfs", "2026-10-17T14:46:34", D1, D1],
        ["timetable", "delfi-gtfs", "2026-10-24T10:00:00", D2, D2],
        ["observations", "delfi-gtfs-rt", null, D1, D2],
        ["observations", "piebro-deutsche-bahn-data", null, D2, D2],
      ]);
    });

    it("names the same sources for a Land, filtered in the statement", async () => {
      expect(named((await stats.land("DE-BY", { from: D0, to: D2 })).sources)).toEqual(
        named((await stats.network({ from: D0, to: D2 })).sources),
      );
    });

    it("names the version of a train's statistic and its backfilled runs", async () => {
      expect(named((await stats.train("100", "op-a", { from: D2, to: D2 })).sources)).toEqual([
        ["timetable", "delfi-gtfs", "2026-10-24T10:00:00", D2, D2],
        ["observations", "delfi-gtfs-rt", null, D2, D2],
        ["observations", "piebro-deutsche-bahn-data", null, D2, D2],
      ]);
    });

    const byKey = (rows: readonly ObservedRows[]) =>
      [...rows].sort((a, b) =>
        `${a.sourceId}|${a.feedVersionId}`.localeCompare(`${b.sourceId}|${b.feedVersionId}`),
      );

    /** The scoped read as it was: every stop row in scope joined to `trip_instance`. */
    async function joinedRows(condition: string): Promise<ObservedRows[]> {
      const result = await sql<{
        source_id: string | null;
        feed_version_id: number | null;
        first_day: string;
        last_day: string;
        stops: number;
      }>`
        SELECT s.source_id, ti.feed_version_id, min(s.day)::text AS first_day, max(s.day)::text AS last_day,
               count(*)::int AS stops
          FROM stat_stop s
          JOIN trip_instance ti ON ti.trip_instance_id = s.trip_instance_id
         WHERE s.day BETWEEN ${D0}::date AND ${D2}::date AND ${sql.raw(condition)}
         GROUP BY 1, 2`.execute(db);
      return result.rows.map((row) => ({
        sourceId: row.source_id,
        feedVersionId: row.feed_version_id,
        firstDay: row.first_day,
        lastDay: row.last_day,
        stops: row.stops,
      }));
    }

    it("reads per trip and looks the version up by key, naming what the join of every stop row named", async () => {
      const read = databaseScopeReader(db);
      const period = { from: D0, to: D2 };
      expect(byKey(await read({ kind: "station", stopPlaceId: A }, period, 5_000))).toEqual(
        byKey(await joinedRows(`s.stop_place_id = '${A}'`)),
      );
      expect(
        byKey(await read({ kind: "train", trainNumber: "100", operatorId: "op-a" }, period, 5_000)),
      ).toEqual(byKey(await joinedRows(`s.train_number = '100' AND s.operator_id = 'op-a'`)));
      expect(
        (await read({ kind: "station", stopPlaceId: A }, period, 5_000)).length,
      ).toBeGreaterThan(1);
    });

    it("reads several train numbers in one statement, each number's rows apart", async () => {
      const found = await databaseTrainsReader(db)(["100", "999"], { from: D0, to: D2 }, 5_000);
      expect([...found.keys()]).toEqual(["100"]);
      expect(byKey(found.get("100") ?? [])).toEqual(
        byKey(await joinedRows("s.train_number = '100'")),
      );
      const outcome = await stats.trainsSources(
        ["100", "999"],
        { from: D0, to: D2 },
        Promise.resolve(),
      );
      expect(named(outcome.sources)).toEqual(
        named((await stats.train("100", null, { from: D0, to: D2 })).sources),
      );
    });

    it("moves the settled marker with a write to a past day, again once a refresh wrote it, and with a load", async () => {
      const read = databaseSettledMarker(db);
      const settledBefore = addDays(localDate(Date.now()), -2);
      const before = await read(settledBefore, 5_000);
      expect(before).toMatch(/^loaded never pending [0-9a-f]{32}$/);
      expect(await read(settledBefore, 5_000)).toBe(before);
      await sql`UPDATE stop_event SET final_quality = 'carried'
                 WHERE trip_instance_id = ${RUNS[1]?.id ?? ""}::uuid AND stop_index = 1`.execute(
        db,
      );
      const pending = await read(settledBefore, 5_000);
      expect(pending).not.toBe(before);
      await sql.raw(`CALL refresh_continuous_aggregate('stat_stop', NULL, NULL)`).execute(db);
      const refreshed = await read(settledBefore, 5_000);
      expect(refreshed).not.toBe(pending);
      await sql`INSERT INTO ingest_run (source_id, job, app_version, status, finished_at)
                VALUES ('piebro-deutsche-bahn-data', 'backfill-load', '0.0.0-test', 'succeeded', now())`.execute(
        db,
      );
      expect(await read(settledBefore, 5_000)).toMatch(/^loaded 20\d\d-/);
    });

    it("cancels a sources statement once its time is up", async () => {
      const started = performance.now();
      await expect(
        withStatementTimeout(db, 100, (trx) => sql`SELECT pg_sleep(5)`.execute(trx)),
      ).rejects.toThrow(/statement timeout/);
      expect(performance.now() - started).toBeLessThan(2_000);
      expect((await sql<{ one: number }>`SELECT 1 AS one`.execute(db)).rows).toEqual([{ one: 1 }]);
    });

    describe("with a statistics role that may not read ingest_run", () => {
      const role = `${name}_stats`;
      const password = randomBytes(16).toString("hex");
      let limited: Kysely<DB>;

      beforeAll(async () => {
        await sql.raw(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`).execute(admin);
        await sql.raw(`GRANT USAGE ON SCHEMA public TO "${role}"`).execute(db);
        await sql.raw(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO "${role}"`).execute(db);
        await sql.raw(`REVOKE SELECT ON ingest_run FROM "${role}"`).execute(db);
        const url = new URL(databaseUrl);
        url.username = role;
        url.password = password;
        limited = createDatabase({
          databaseUrl: url.toString(),
          applicationName: "gerlines-api-test",
          maxConnections: 2,
        });
      });

      afterAll(async () => {
        await limited?.destroy();
        await sql.raw(`DROP OWNED BY "${role}"`).execute(db);
        await sql.raw(`DROP ROLE IF EXISTS "${role}"`).execute(admin);
      });

      it("names the one grant it lacks", async () => {
        expect(await missingStatsGrants(limited)).toEqual(["ingest_run"]);
      });

      it("keeps the pending part of the settled marker, the runs part unknown", async () => {
        const settledBefore = addDays(localDate(Date.now()), -2);
        expect(await databaseSettledMarker(limited)(settledBefore, 5_000)).toMatch(
          /^loaded unknown pending [0-9a-f]{32}$/,
        );
      });

      it("answers a statistic with its sources block", async () => {
        const limitedStats = new StatsService(new DatabaseStatsReader(limited), () =>
          Date.parse("2026-11-10T20:00:00Z"),
        );
        expect(named((await limitedStats.network({ from: D0, to: D2 })).sources)).toEqual(
          named((await stats.network({ from: D0, to: D2 })).sources),
        );
        expect(
          (await limitedStats.station(A, { from: D0, to: D2 }, { policy: "deadline" }))?.sources,
        ).toBeDefined();
      });
    });
  },
);

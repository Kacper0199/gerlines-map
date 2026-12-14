import { randomBytes } from "node:crypto";
import {
  createDatabase,
  type DB,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import { RIBBON_LATE_SECONDS } from "@gerlines/schema/day-ribbon";
import { tripInstanceId } from "@gerlines/schema/ids";
import { addDays } from "@gerlines/schema/service-day";
import { type Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { berlinMidnight, STEP_MS } from "./ribbon.ts";
import { type DaySpan, type MeasuredRow, RibbonStore } from "./store.ts";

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

const RUN = "0190f000-0000-7000-8000-000000000101";
const RAW = "0190f000-0000-7000-8000-000000000102";
const PLACE = "4eda9b92-2ddf-5610-b59b-ed665a8b2710";

interface Call {
  readonly planned?: string;
  readonly passed?: string;
  readonly predicted?: string;
  readonly cancelled?: boolean;
}

const trip = (service: string, number: string, departs: string) =>
  tripInstanceId({
    serviceDate: service,
    operatorId: "nx",
    trainNumber: number,
    originStopPlaceId: PLACE,
    originDeparture: Date.parse(departs),
  });

/** One train with its calls from each source, in stop order. */
function train(
  service: string,
  number: string,
  calls: Readonly<Record<string, readonly Call[]>>,
): ReturnType<typeof sql>[] {
  const first = Object.values(calls)[0]?.[0];
  const departs = first?.planned ?? `${service}T06:00:00Z`;
  const id = trip(service, number, departs);
  return [
    sql`INSERT INTO trip_instance (trip_instance_id, service_date, feed_version_id, trip_key, operator_id, train_number,
        category_code, origin_stop_place_id, origin_departure, is_added, first_source_id, first_observed_at,
        first_raw_object_id)
      VALUES (${id}, ${service}, NULL, NULL, 'nx', ${number}, 'rfast', ${PLACE}, ${departs}, true, 'delfi-gtfs-rt',
              ${departs}, ${RAW})`,
    ...Object.entries(calls).flatMap(([source, list]) =>
      list.map(
        (
          call,
          index,
        ) => sql`INSERT INTO stop_event (service_date, trip_instance_id, stop_index, source_id, stop_place_id,
            scheduled_arrival, scheduled_departure, predicted_departure, final_departure, final_quality, cancelled,
            additional, observed_at, raw_object_id)
          VALUES (${service}, ${id}, ${index}, ${source}, ${PLACE}, ${call.planned ?? null}, ${call.planned ?? null},
                  ${call.predicted ?? null}, ${call.passed ?? null}, ${call.passed ? "live" : null},
                  ${call.cancelled ?? false}, false, ${departs}, ${RAW})`,
      ),
    ),
  ];
}

const SEED = [
  sql`INSERT INTO source (source_id, name, licence, attribution) VALUES
    ('delfi-gtfs-rt', 'DELFI test realtime', 'CC-BY-SA-4.0', 'DELFI e.V.'),
    ('gtfsde-rt', 'gtfs.de test realtime', 'CC-BY-4.0', 'gtfs.de')`,
  sql`INSERT INTO ingest_run (ingest_run_id, source_id, job, app_version)
    VALUES (${RUN}, 'delfi-gtfs-rt', 'poll', '0.0.0-test')`,
  sql`INSERT INTO raw_object (raw_object_id, source_id, ingest_run_id, object_key, sha256, bytes, content_type, fetched_at)
    VALUES (${RAW}, 'delfi-gtfs-rt', ${RUN}, 'test/rt.pb', ${"c".repeat(64)}, 1, 'application/octet-stream',
            '2026-11-01T00:00:00Z')`,
  sql`INSERT INTO operator (operator_id, name, name_source_id) VALUES ('nx', 'National Express', 'delfi-gtfs-rt')`,
  sql`INSERT INTO stop_place (stop_place_id, name, name_source_id) VALUES (${PLACE}, 'Köln Hbf', 'delfi-gtfs-rt')`,
  ...train("2026-11-13", "1", {
    "delfi-gtfs-rt": [
      { planned: "2026-11-13T07:00:00Z", passed: "2026-11-13T07:00:00Z" },
      { planned: "2026-11-13T07:10:00Z", passed: "2026-11-13T07:15:00Z" },
      { planned: "2026-11-13T07:20:00Z", passed: "2026-11-13T07:29:59.999999Z" },
      { planned: "2026-11-13T07:40:00Z", passed: "2026-11-13T07:45:00.000001Z" },
      { planned: "2026-11-13T08:00:00Z", predicted: "2026-11-13T08:31:00Z" },
    ],
  }),
  ...train("2026-11-12", "2", {
    "delfi-gtfs-rt": [
      { planned: "2026-11-12T22:30:00Z", passed: "2026-11-12T22:40:00Z" },
      { planned: "2026-11-12T23:00:00Z", passed: "2026-11-12T23:20:00Z" },
      { planned: "2026-11-12T23:50:00Z" },
    ],
  }),
  ...train("2026-11-13", "3", {
    "delfi-gtfs-rt": [{ planned: "2026-11-13T10:00:00Z", passed: "2026-11-13T10:08:00Z" }],
  }),
  ...train("2026-11-13", "4", {
    "delfi-gtfs-rt": [
      { planned: "2026-11-13T12:00:00Z", passed: "2026-11-13T12:01:00Z" },
      { planned: "2026-11-13T12:30:00Z", passed: "2026-11-13T12:31:00Z" },
    ],
    "gtfsde-rt": [
      { planned: "2026-11-13T12:00:00Z", passed: "2026-11-13T12:20:00Z" },
      { planned: "2026-11-13T12:30:00Z", passed: "2026-11-13T13:20:00Z" },
    ],
  }),
  ...train("2026-11-13", "5", {
    "delfi-gtfs-rt": [
      { planned: "2026-11-13T14:00:00Z", passed: "2026-11-13T14:02:00Z" },
      { planned: "2026-11-13T14:20:00Z", cancelled: true },
      { planned: "2026-11-13T14:40:00Z" },
    ],
  }),
  ...train("2026-03-28", "6", {
    "delfi-gtfs-rt": [
      { planned: "2026-03-28T22:40:00Z", passed: "2026-03-28T22:50:00Z" },
      { planned: "2026-03-29T01:10:00Z", passed: "2026-03-29T01:30:00Z" },
      { planned: "2026-03-29T02:10:00Z", passed: "2026-03-29T02:40:00Z" },
    ],
  }),
  ...train("2026-03-29", "7", {
    "delfi-gtfs-rt": [
      { planned: "2026-03-29T21:20:00Z", passed: "2026-03-29T21:20:00Z" },
      { planned: "2026-03-29T21:59:00Z", passed: "2026-03-29T22:05:00Z" },
    ],
  }),
];

/** The first query of the ribbon, kept as the reference the faster one must match row for row. */
async function referenceMeasured(
  db: Kysely<DB>,
  day: DaySpan,
  services: readonly string[],
): Promise<MeasuredRow[]> {
  const instant = sql`(${new Date(day.start)}::timestamptz + q.quarter * interval '15 minutes')`;
  const result = await sql<MeasuredRow>`
    WITH calls AS MATERIALIZED (
      SELECT e.trip_instance_id, e.source_id, e.stop_index,
             coalesce(e.final_departure, e.final_arrival) AS passed,
             coalesce(e.final_departure - e.scheduled_departure, e.final_arrival - e.scheduled_arrival) AS delay,
             coalesce(e.predicted_departure, e.predicted_arrival) AS predicted,
             coalesce(e.scheduled_departure, e.scheduled_arrival) AS planned
        FROM stop_event e
       WHERE e.service_date = ANY(${[...services]}::date[]) AND NOT e.cancelled
    ), chosen AS (
      SELECT DISTINCT ON (c.trip_instance_id) c.trip_instance_id, c.source_id
        FROM (SELECT DISTINCT trip_instance_id, source_id FROM calls WHERE passed IS NOT NULL) c
        JOIN trip_instance ti ON ti.trip_instance_id = c.trip_instance_id
       ORDER BY c.trip_instance_id, stat_source_key(ti.category_code, c.source_id, 'live')
    ), legs AS (
      SELECT c.passed, c.delay,
             coalesce(
               lead(c.passed) OVER (PARTITION BY c.trip_instance_id, c.passed IS NULL ORDER BY c.stop_index),
               lead(c.predicted) OVER following,
               lead(c.planned) OVER following + greatest(c.delay, interval '0')) AS until
        FROM calls c JOIN chosen USING (trip_instance_id, source_id)
      WINDOW following AS (PARTITION BY c.trip_instance_id ORDER BY c.stop_index)
    )
    SELECT q.quarter, count(*)::int AS running,
           (count(*) FILTER (WHERE l.delay >= ${sql.lit(RIBBON_LATE_SECONDS)} * interval '1 second'))::int AS late
      FROM generate_series(0, ${sql.lit((day.end - day.start) / STEP_MS - 1)}) AS q (quarter)
      JOIN legs l ON l.passed <= ${instant} AND l.until > ${instant}
     WHERE l.delay IS NOT NULL
     GROUP BY q.quarter`.execute(db);
  return result.rows;
}

const sorted = (rows: readonly MeasuredRow[]) => [...rows].sort((a, b) => a.quarter - b.quarter);
const spanOf = (date: string): DaySpan => ({
  start: berlinMidnight(date),
  end: berlinMidnight(addDays(date, 1)),
});

describe.skipIf(!online)(
  online
    ? "the measured trains of the day ribbon against the reference query"
    : `the measured ribbon (skipped: no database at ${redactDatabaseUrl(serverUrl)})`,
  () => {
    const name = `gerlines_test_${randomBytes(6).toString("hex")}`;
    const databaseUrl = withDatabase(serverUrl, name);
    let admin: Kysely<DB>;
    let db: Kysely<DB>;

    beforeAll(async () => {
      admin = createDatabase({ databaseUrl: serverUrl, applicationName: "gerlines-api-test" });
      await sql`CREATE DATABASE ${sql.id(name)} TEMPLATE template0`.execute(admin);
      await migrateUp({ databaseUrl, lockWaitMs: 1000 });
      db = createDatabase({ databaseUrl, applicationName: "gerlines-api-test", maxConnections: 2 });
      for (const statement of SEED) await statement.execute(db);
    }, 120_000);

    afterAll(async () => {
      await db?.destroy();
      if (admin) {
        await sql`DROP DATABASE IF EXISTS ${sql.id(name)} WITH (FORCE)`.execute(admin);
        await admin.destroy();
      }
    });

    it.each([
      ["2026-11-13", "legs ending on a quarter, across midnight, without an end, two sources"],
      ["2026-11-20", "an empty day"],
      ["2026-03-29", "the 23-hour day"],
      ["2026-03-28", "the day before the 23-hour day"],
    ])("matches the reference row for row on %s (%s)", async (date) => {
      const day = spanOf(date);
      const services = [addDays(date, -1), date];
      const store = new RibbonStore(db);
      expect(sorted(await store.measured(day, services))).toEqual(
        sorted(await referenceMeasured(db, day, services)),
      );
    });

    it("counts the seeded legs at the quarters they cover", async () => {
      const rows = await new RibbonStore(db).measured(spanOf("2026-11-13"), [
        "2026-11-12",
        "2026-11-13",
      ]);
      const at = (quarter: number) => rows.find((row) => row.quarter === quarter);
      expect(at(0)).toEqual({ quarter: 0, running: 1, late: 1 });
      expect(at(32)).toEqual({ quarter: 32, running: 1, late: 0 });
      expect(at(33)).toEqual({ quarter: 33, running: 1, late: 0 });
      expect(rows.length).toBeGreaterThan(5);
      const short = await new RibbonStore(db).measured(spanOf("2026-03-29"), [
        "2026-03-28",
        "2026-03-29",
      ]);
      expect(Math.max(...short.map((row) => row.quarter))).toBeLessThanOrEqual(91);
    });
  },
);

import { randomBytes } from "node:crypto";
import {
  createDatabase,
  type DB,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chosenStanding, readStandings, runningState, type StandingTrip } from "./running.ts";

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

const DAY = "2026-11-13";
const RUN = "0190f000-0000-7000-8000-000000000001";
const RAW = "0190f000-0000-7000-8000-000000000002";
const PLACE = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const AT = Date.parse(`${DAY}T10:00:00Z`);
const MIN = 60_000;
/** Every trip runs three stops (0 to 2) from 08:00 to 09:30, so its timetable has it arrived at 10:00. */
const DEPARTURE = Date.parse(`${DAY}T08:00:00Z`);
const ARRIVAL = Date.parse(`${DAY}T09:30:00Z`);
const LAST = 2;

const CASES = {
  ended: "0190f000-0000-7000-8000-00000000c001",
  lateRunning: "0190f000-0000-7000-8000-00000000c002",
  lastCancelled: "0190f000-0000-7000-8000-00000000c003",
  noDue: "0190f000-0000-7000-8000-00000000c004",
  earlierStopsOnly: "0190f000-0000-7000-8000-00000000c005",
  beyondPattern: "0190f000-0000-7000-8000-00000000c006",
  secondSourceOpen: "0190f000-0000-7000-8000-00000000c007",
  unseenSource: "0190f000-0000-7000-8000-00000000c008",
  laterSighting: "0190f000-0000-7000-8000-00000000c009",
} as const;

type Row = readonly [
  stop: number,
  source: string,
  observedMin: number,
  dueMin: number | null,
  cancelled: boolean,
];

/** Rows per case, times in minutes after 08:00; `due` is both predicted times. */
const ROWS: Record<keyof typeof CASES, readonly Row[]> = {
  ended: [
    [0, "rt-a", 0, 0, false],
    [2, "rt-a", 0, 90, false],
    [2, "rt-a", 60, 95, false],
  ],
  lateRunning: [
    [2, "rt-a", 0, 90, false],
    [2, "rt-a", 100, 130, false],
  ],
  lastCancelled: [
    [1, "rt-a", 0, 45, false],
    [2, "rt-a", 50, 90, true],
  ],
  noDue: [[2, "rt-a", 10, null, false]],
  earlierStopsOnly: [[1, "rt-a", 10, 45, false]],
  beyondPattern: [
    [2, "rt-a", 10, 90, false],
    [3, "rt-a", 10, 100, false],
  ],
  secondSourceOpen: [
    [2, "rt-a", 10, 90, false],
    [1, "rt-b", 10, 150, false],
  ],
  unseenSource: [[2, "rt-a", 10, 90, false]],
  laterSighting: [
    [2, "rt-a", 10, 90, false],
    [2, "rt-a", 150, 200, false],
  ],
};

const minute = (offset: number) => new Date(DEPARTURE + offset * MIN).toISOString();

function seed(): ReturnType<typeof sql>[] {
  const statements = [
    sql`INSERT INTO source (source_id, name, licence, attribution) VALUES
      ('delfi-gtfs', 'DELFI test feed', 'CC-BY-4.0', 'DELFI e.V.'),
      ('rt-a', 'Realtime A', 'CC-BY-4.0', 'A'), ('rt-b', 'Realtime B', 'CC-BY-4.0', 'B')`,
    sql`INSERT INTO ingest_run (ingest_run_id, source_id, job, app_version)
      VALUES (${RUN}, 'delfi-gtfs', 'import', '0.0.0-test')`,
    sql`INSERT INTO raw_object (raw_object_id, source_id, ingest_run_id, object_key, sha256, bytes, content_type, fetched_at)
      VALUES (${RAW}, 'delfi-gtfs', ${RUN}, 'test/feed.zip', ${"a".repeat(64)}, 1, 'application/zip', '2026-11-01T00:00:00Z')`,
    sql`INSERT INTO stop_place (stop_place_id, name, name_source_id, eva, geom, geom_source_id)
      VALUES (${PLACE}, 'Aachen Hbf', 'delfi-gtfs', 8000001, ST_SetSRID(ST_MakePoint(6, 50.9), 4326), 'delfi-gtfs')`,
  ];
  for (const [name, id] of Object.entries(CASES)) {
    const rows = ROWS[name as keyof typeof CASES];
    statements.push(sql`INSERT INTO trip_instance (trip_instance_id, service_date, origin_stop_place_id, origin_departure,
        is_added, first_source_id, first_observed_at, first_raw_object_id)
      VALUES (${id}, ${DAY}, ${PLACE}, ${new Date(DEPARTURE).toISOString()}, true, 'rt-a', ${minute(0)}, ${RAW})`);
    const sources = [...new Set(rows.map(([, source]) => source))];
    for (const source of sources) {
      if (name === "unseenSource") continue;
      const seen = rows.filter(([, from]) => from === source).map(([, , observed]) => observed);
      statements.push(sql`INSERT INTO trip_instance_source (trip_instance_id, source_id, first_observed_at,
          last_observed_at, last_raw_object_id)
        VALUES (${id}, ${source}, ${minute(Math.min(...seen))}, ${minute(Math.max(...seen))}, ${RAW})`);
    }
    for (const [stop, source, observed, due, cancelled] of rows) {
      const time = due === null ? null : minute(due);
      statements.push(sql`INSERT INTO stop_event_forecast (trip_instance_id, stop_index, source_id, observed_at,
          service_date, predicted_arrival, predicted_departure, arrival_delay_s, departure_delay_s, cancelled, explicit,
          raw_object_id)
        VALUES (${id}, ${stop}, ${source}, ${minute(observed)}, ${DAY}, ${time}, ${time}, 0, 0, ${cancelled}, true,
          ${RAW})`);
    }
  }
  return statements;
}

describe.skipIf(!online)(
  online
    ? "running trains: trips their sources have ended are not read"
    : `running trains (skipped: no database at ${redactDatabaseUrl(serverUrl)})`,
  () => {
    const prefix = process.env.GERLINES_TEST_DATABASE_PREFIX ?? "gerlines_test";
    const name = `${prefix}_${randomBytes(6).toString("hex")}`;
    const databaseUrl = withDatabase(serverUrl, name);
    let admin: Kysely<DB>;
    let db: Kysely<DB>;

    beforeAll(async () => {
      admin = createDatabase({ databaseUrl: serverUrl, applicationName: "gerlines-api-test" });
      await sql`CREATE DATABASE ${sql.id(name)} TEMPLATE template0`.execute(admin);
      await migrateUp({ databaseUrl, lockWaitMs: 1000 });
      db = createDatabase({ databaseUrl, applicationName: "gerlines-api-test", maxConnections: 2 });
      for (const statement of seed()) await statement.execute(db);
    }, 120_000);

    afterAll(async () => {
      await db?.destroy();
      if (admin) {
        await sql`DROP DATABASE IF EXISTS ${sql.id(name)} WITH (FORCE)`.execute(admin);
        await admin.destroy();
      }
    });

    const trip = (id: string, arrival = ARRIVAL): StandingTrip => ({
      tripInstanceId: id,
      departure: DEPARTURE,
      arrival,
      lastIndex: LAST,
    });
    const stops = [0, 1, 2].map((stopIndex) => ({ stopIndex, stopPlaceId: PLACE, name: "x" }));

    it("reads only the trips a source may still keep running past their timetable", async () => {
      const ids = Object.values(CASES);
      const screened = await readStandings(
        db,
        ids.map((id) => trip(id)),
        AT,
      );
      const read = Object.entries(CASES)
        .filter(([, id]) => screened.has(id))
        .map(([name]) => name);
      expect(read.sort()).toEqual(
        ["earlierStopsOnly", "lastCancelled", "lateRunning", "secondSourceOpen"].sort(),
      );
    });

    it("leaves out only trips that the full read would not show running", async () => {
      const ids = Object.values(CASES).filter((id) => id !== CASES.unseenSource);
      const screened = await readStandings(
        db,
        ids.map((id) => trip(id)),
        AT,
      );
      const full = await readStandings(
        db,
        ids.map((id) => trip(id, AT + MIN)),
        AT,
      );
      for (const id of ids) {
        const whole = full.get(id) ?? [];
        if (screened.has(id)) {
          expect(screened.get(id)).toEqual(whole);
          continue;
        }
        const state = runningState(
          { departure: DEPARTURE, arrival: ARRIVAL },
          stops,
          chosenStanding("rfast", whole, AT),
          AT,
        );
        expect({ id, state }).toEqual({ id, state: null });
      }
    });

    it("reads a trip again once a later word of its source keeps it running", async () => {
      const ended = await readStandings(db, [trip(CASES.laterSighting)], AT);
      expect(ended.has(CASES.laterSighting)).toBe(false);
      const later = await readStandings(db, [trip(CASES.laterSighting)], AT + 60 * MIN);
      expect(later.has(CASES.laterSighting)).toBe(true);
    });

    it("leaves out a trip whose source is missing in trip_instance_source, the invariant the ingest keeps", async () => {
      const screened = await readStandings(db, [trip(CASES.unseenSource)], AT);
      expect(screened.has(CASES.unseenSource)).toBe(false);
    });
  },
);

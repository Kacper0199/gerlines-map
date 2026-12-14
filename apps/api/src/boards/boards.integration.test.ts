import { randomBytes } from "node:crypto";
import {
  createDatabase,
  type DB,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import { tripInstanceId } from "@gerlines/schema/ids";
import { type LineProfile, LineTrips } from "@gerlines/schema/line-runs";
import type { LineDetail, LinesAnswer } from "@gerlines/schema/lines";
import type { RunningTrains, StationsAnswer } from "@gerlines/schema/pickers";
import type { StationBoard } from "@gerlines/schema/station-board";
import type { Hono } from "hono";
import { type Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { RibbonStore } from "../ribbon/store.ts";
import { type BoardServices, boardsFromEnv } from "./config.ts";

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
const BEFORE_RUN = "0190f000-0000-7000-8000-0000000000b1";
const OPEN_RUN = "0190f000-0000-7000-8000-0000000000b2";
const PATTERN = "0190f000-0000-7000-8000-0000000000a1";
const BACK = "0190f000-0000-7000-8000-0000000000a2";
const place = (n: number) => `4eda9b92-2ddf-5610-b59b-ed665a8b261${n}`;
const point = (n: number) => `4eda9b92-2ddf-5610-b59b-ed665a8b262${n}`;
const NAMES = ["Aachen Hbf", "Köln Hbf", "Bonn Hbf"];

/** The seeded trains leave at 8, 9 and 10 o'clock German time: 7, 8 and 9 o'clock UTC. */
const trainAt = (hour: number) =>
  tripInstanceId({
    serviceDate: DAY,
    operatorId: "nx",
    trainNumber: `9000${hour}`,
    originStopPlaceId: place(0),
    originDeparture: Date.parse(`${DAY}T0${hour - 1}:00:00Z`),
  });

const SEED = [
  sql`INSERT INTO source (source_id, name, licence, attribution) VALUES
    ('delfi-gtfs', 'DELFI test feed', 'CC-BY-4.0', 'DELFI e.V.'),
    ('delfi-gtfs-rt', 'DELFI test realtime', 'CC-BY-SA-4.0', 'DELFI e.V.')`,
  sql`INSERT INTO ingest_run (ingest_run_id, source_id, job, app_version)
    VALUES (${RUN}, 'delfi-gtfs', 'import', '0.0.0-test')`,
  sql`INSERT INTO raw_object (raw_object_id, source_id, ingest_run_id, object_key, sha256, bytes, content_type, fetched_at)
    VALUES (${RAW}, 'delfi-gtfs', ${RUN}, 'test/feed.zip', ${"a".repeat(64)}, 1, 'application/zip', '2026-11-01T00:00:00Z')`,
  sql`INSERT INTO feed_version (feed_version_id, source_id, raw_object_id, published_on, sha256, category_codes, status,
      loaded_at, ingest_run_id) OVERRIDING SYSTEM VALUE
    VALUES (7, 'delfi-gtfs', ${RAW}, '2026-11-01', ${"b".repeat(64)}, '{rfast}', 'loaded', now(), ${RUN})`,
  sql`INSERT INTO operator (operator_id, name, name_source_id) VALUES ('nx', 'National Express', 'delfi-gtfs')`,
  ...NAMES.flatMap((name, n) => [
    sql`INSERT INTO stop_place (stop_place_id, name, name_source_id, eva, geom, geom_source_id)
      VALUES (${place(n)}, ${name}, 'delfi-gtfs', ${8_000_001 + n},
              ST_SetSRID(ST_MakePoint(${6 + n / 2}, 50.9), 4326), 'delfi-gtfs')`,
    sql`INSERT INTO stop_point (stop_point_id, stop_place_id, platform_code) VALUES (${point(n)}, ${place(n)}, ${String(n + 1)})`,
  ]),
  sql`INSERT INTO route (feed_version_id, route_key, operator_id, short_name, gtfs_route_type, category_code, category_rule, is_foreign)
    VALUES (7, 'r-re5', 'nx', 'RE5', 2, 'rfast', 'test', false)`,
  sql`INSERT INTO trip_pattern (feed_version_id, trip_pattern_id, route_key, stop_count)
    VALUES (7, ${PATTERN}, 'r-re5', 3), (7, ${BACK}, 'r-re5', 3)`,
  ...[0, 1, 2].map(
    (
      n,
    ) => sql`INSERT INTO trip_pattern_stop (feed_version_id, trip_pattern_id, stop_index, stop_point_id)
      VALUES (7, ${PATTERN}, ${n}, ${point(n)}), (7, ${BACK}, ${n}, ${point(2 - n)})`,
  ),
  ...(
    [
      [PATTERN, "d", "motis", "pass"],
      [BACK, "e", "straight", "low_quality"],
    ] as const
  ).flatMap(([pattern, digit, method, status]) => [
    sql`INSERT INTO shape_pattern (shape_hash, geom, length_m, stop_arc_m, method, qa_status, tunnel_spans,
        source_note, licence)
      VALUES (${digit.repeat(64)}, ST_GeomFromText('LINESTRING ZM (6 50.9 50 0, 6.5 50.9 60 35000)', 4326), 35000,
        '{0,17500,35000}', ${method}, ${status}, '{}', 'OpenStreetMap contributors', 'ODbL-1.0')`,
    sql`INSERT INTO trip_pattern_shape (feed_version_id, trip_pattern_id, shape_hash, group_method)
      VALUES (7, ${pattern}, ${digit.repeat(64)}, 'motis')`,
  ]),
  sql`INSERT INTO service_calendar (feed_version_id, service_key, weekdays, start_date, end_date)
    VALUES (7, 'daily', 127, '2026-11-01', '2026-12-31')`,
  ...[8, 9, 10].flatMap((hour) => {
    const start = hour * 3600;
    const number = `9000${hour}`;
    return [
      sql`INSERT INTO trip (feed_version_id, trip_key, route_key, service_key, trip_pattern_id, short_name, direction_id,
          category_code, is_foreign, first_departure_s, last_arrival_s)
        VALUES (7, ${`t${hour}`}, 'r-re5', 'daily', ${PATTERN}, ${number}, 0, 'rfast', false, ${start}, ${start + 3600})`,
      sql`INSERT INTO stop_time (feed_version_id, trip_key, stop_index, stop_sequence, arrival_s, departure_s) VALUES
        (7, ${`t${hour}`}, 0, 0, ${start}, ${start}), (7, ${`t${hour}`}, 1, 1, ${start + 1800}, ${start + 1920}),
        (7, ${`t${hour}`}, 2, 2, ${start + 3600}, ${start + 3600})`,
      sql`INSERT INTO trip_product (feed_version_id, trip_key, product, source_id, rule)
        VALUES (7, ${`t${hour}`}, 'RE', 'delfi-gtfs', 'test')`,
    ];
  }),
  sql`INSERT INTO trip (feed_version_id, trip_key, route_key, service_key, trip_pattern_id, short_name, direction_id,
      category_code, is_foreign, first_departure_s, last_arrival_s)
    VALUES (7, 'back', 'r-re5', 'daily', ${BACK}, '90020', 1, 'rfast', false, 72000, 75600)`,
  sql`INSERT INTO trip_instance (trip_instance_id, service_date, feed_version_id, trip_key, operator_id, train_number,
      category_code, origin_stop_place_id, origin_departure, is_added, first_source_id, first_observed_at, first_raw_object_id)
    VALUES (${trainAt(8)}, ${DAY}, 7, 't8', 'nx', '90008', 'rfast', ${place(0)}, '2026-11-13T07:00:00Z', false,
            'delfi-gtfs-rt', '2026-11-13T06:50:00Z', ${RAW})`,
  sql`INSERT INTO trip_instance_source (trip_instance_id, source_id, first_observed_at, last_observed_at, last_raw_object_id)
    VALUES (${trainAt(8)}, 'delfi-gtfs-rt', '2026-11-13T06:50:00Z', '2026-11-13T08:30:00Z', ${RAW})`,
  ...[0, 1, 2].map(
    (
      n,
    ) => sql`INSERT INTO stop_event (service_date, trip_instance_id, stop_index, source_id, stop_place_id,
        scheduled_arrival, scheduled_departure, final_arrival, final_departure, final_quality, platform_scheduled, platform_actual, cancelled, additional,
        observed_at, raw_object_id)
      VALUES (${DAY}, ${trainAt(8)}, ${n}, 'delfi-gtfs-rt', ${place(n)},
        timestamptz '2026-11-13T07:00:00Z' + ${n} * interval '30 minutes', timestamptz '2026-11-13T07:00:00Z' + ${n} * interval '30 minutes',
        timestamptz '2026-11-13T07:20:00Z' + ${n} * interval '30 minutes', timestamptz '2026-11-13T07:20:00Z' + ${n} * interval '30 minutes',
        'live', ${String(n + 1)}, ${n === 1 ? "9" : null}, false, false, '2026-11-13T08:30:00Z', ${RAW})`,
  ),
  ...[
    ["2026-11-13T06:50:00Z", 5],
    ["2026-11-13T07:15:00Z", 20],
  ].flatMap(([observed, delay]) =>
    [0, 1, 2].map(
      (
        n,
      ) => sql`INSERT INTO stop_event_forecast (trip_instance_id, stop_index, source_id, observed_at, service_date,
          predicted_arrival, predicted_departure, arrival_delay_s, departure_delay_s, cancelled, explicit, raw_object_id)
        VALUES (${trainAt(8)}, ${n}, 'delfi-gtfs-rt', ${observed}, ${DAY},
          timestamptz '2026-11-13T07:00:00Z' + (${n} * 30 + ${delay}::int) * interval '1 minute',
          timestamptz '2026-11-13T07:00:00Z' + (${n} * 30 + ${delay}::int) * interval '1 minute',
          ${delay}::int * 60, ${delay}::int * 60, false, true, ${RAW})`,
    ),
  ),
  sql`INSERT INTO feed_version (feed_version_id, source_id, raw_object_id, published_on, sha256, category_codes, status,
      loaded_at, ingest_run_id) OVERRIDING SYSTEM VALUE
    VALUES (8, 'delfi-gtfs', ${RAW}, ${DAY}, ${"c".repeat(64)}, '{rfast}', 'loaded', now(), ${RUN})`,
  sql`INSERT INTO trip (feed_version_id, trip_key, route_key, service_key, trip_pattern_id, short_name, direction_id,
      category_code, is_foreign, first_departure_s, last_arrival_s)
    VALUES (7, 't8-twin', 'r-re5', 'daily', ${PATTERN}, '90008', 0, 'rfast', false, 28800, 32400)`,
  ...[
    [BEFORE_RUN, "2026-11-12", "2026-11-12T07:00:00Z"],
    [OPEN_RUN, "2026-11-20", "2026-11-20T08:00:00Z"],
  ].map(
    ([
      id,
      day,
      departure,
    ]) => sql`INSERT INTO trip_instance (trip_instance_id, service_date, feed_version_id, trip_key,
        operator_id, train_number, category_code, origin_stop_place_id, origin_departure, is_added, first_source_id,
        first_observed_at, first_raw_object_id)
      VALUES (${id}, ${day}, 7, 't8', 'nx', '90008', 'rfast', ${place(0)}, ${departure}, false, 'delfi-gtfs-rt',
              ${departure}, ${RAW})`,
  ),
  sql`INSERT INTO segment_obs (service_date, trip_instance_id, from_index, source_id, to_index, from_stop_place_id,
      to_stop_place_id, dep_delay_from_s, arr_delay_to_s, delay_gain_s, run_sched_s, run_act_s, observed_at, raw_object_id)
    VALUES ('2026-11-12', ${BEFORE_RUN}, 1, 'delfi-gtfs-rt', 2, ${place(1)}, ${place(2)}, 1200, 1260, 60, 1800, 1860,
            '2026-11-13T00:30:00Z', ${RAW})`,
  sql`INSERT INTO stop_event (service_date, trip_instance_id, stop_index, source_id, stop_place_id, scheduled_arrival,
      scheduled_departure, predicted_departure, final_departure, final_quality, cancelled, additional, observed_at, raw_object_id)
    VALUES
      ('2026-11-20', ${OPEN_RUN}, 0, 'delfi-gtfs-rt', ${place(0)}, NULL, '2026-11-20T08:00:00Z', NULL,
       '2026-11-20T08:10:00Z', 'live', false, false, '2026-11-20T08:11:00Z', ${RAW}),
      ('2026-11-20', ${OPEN_RUN}, 1, 'delfi-gtfs-rt', ${place(1)}, '2026-11-20T08:30:00Z', '2026-11-20T08:32:00Z',
       '2026-11-20T08:40:00Z', NULL, NULL, false, false, '2026-11-20T08:11:00Z', ${RAW}),
      ('2026-11-20', ${OPEN_RUN}, 2, 'delfi-gtfs-rt', ${place(2)}, '2026-11-20T09:00:00Z', NULL, NULL, NULL, NULL, false,
       false, '2026-11-20T08:11:00Z', ${RAW})`,
  sql`INSERT INTO event (event_id, occurred_at, event_type, source_id, trip_instance_id, stop_index, payload, raw_object_id)
    VALUES (${RUN}, '2026-11-13T07:30:00Z', 'PlatformChanged', 'delfi-gtfs-rt', ${trainAt(8)}, 1,
            '{"actual": "9", "scheduled": "2"}', ${RAW})`,
  sql`INSERT INTO segment_obs (service_date, trip_instance_id, from_index, source_id, to_index, from_stop_place_id,
      to_stop_place_id, dep_delay_from_s, arr_delay_to_s, delay_gain_s, run_sched_s, run_act_s, observed_at, raw_object_id)
    VALUES (${DAY}, ${trainAt(8)}, 0, 'delfi-gtfs-rt', 1, ${place(0)}, ${place(1)}, 1200, 1260, 60, 1800, 1860,
            '2026-11-13T07:51:00Z', ${RAW})`,
];

describe.skipIf(!online)(
  online
    ? "boards, lines and pickers over a seeded day"
    : `boards, lines and pickers (skipped: no database at ${redactDatabaseUrl(serverUrl)})`,
  () => {
    const name = `gerlines_test_${randomBytes(6).toString("hex")}`;
    const databaseUrl = withDatabase(serverUrl, name);
    const errors: string[] = [];
    let admin: Kysely<DB>;
    let db: Kysely<DB>;
    let services: BoardServices | undefined;
    let app: Hono;

    beforeAll(async () => {
      admin = createDatabase({ databaseUrl: serverUrl, applicationName: "gerlines-api-test" });
      await sql`CREATE DATABASE ${sql.id(name)} TEMPLATE template0`.execute(admin);
      await migrateUp({ databaseUrl, lockWaitMs: 1000 });
      db = createDatabase({ databaseUrl, applicationName: "gerlines-api-test", maxConnections: 2 });
      for (const statement of SEED) await statement.execute(db);
      const logger = { error: (line: string) => void errors.push(line) };
      services = boardsFromEnv(
        { BOARDS_DATABASE_URL: databaseUrl, BOARDS_WARM_AT: "2026-11-13T07:10:00Z" },
        logger,
        undefined,
      );
      await services?.lines.catalogues.at(Date.parse("2026-11-13T07:10:00Z"));
      app = createApp({ boards: services, logger, peerAddress: () => "192.0.2.1" });
    }, 120_000);

    afterAll(async () => {
      await db?.destroy();
      if (admin) {
        await sql`DROP DATABASE IF EXISTS ${sql.id(name)} WITH (FORCE)`.execute(admin);
        await admin.destroy();
      }
    });

    async function read<T>(path: string): Promise<T> {
      const response = await app.request(`/api/v1/${path}`);
      const body = await response.json();
      expect({ path, status: response.status, errors }).toEqual({ path, status: 200, errors: [] });
      return body as T;
    }

    const board = (time: string, more = "") =>
      read<StationBoard>(`stations/${place(1)}/board?at=${DAY}T${time}:00Z&minutes=120${more}`);

    it("shows a board as it was known at each instant, platform change included", async () => {
      const early = await board("07:10");
      expect(
        early.rows.map(({ train, delaySeconds }) => [train.trainNumber, delaySeconds]),
      ).toEqual([
        ["90008", 300],
        ["90009", null],
      ]);
      expect(early.rows[0]).toMatchObject({
        train: { tripInstanceId: trainAt(8), title: "RE5", lineId: "re5.nx" },
        platform: { scheduled: "2", actual: null, changed: null },
        end: { name: "Bonn Hbf" },
        causes: [],
      });
      expect(early.notices).toBe("unavailable");
      const later = await board("07:35");
      expect(later.rows[0]).toMatchObject({
        delaySeconds: 1200,
        platform: { scheduled: "2", actual: "9", changed: true },
        state: "changed",
      });
      expect(later.sources?.map(({ id }) => id)).toEqual(["delfi-gtfs", "delfi-gtfs-rt"]);
    });

    it("lists arrivals, and drops a train once its predicted time has passed", async () => {
      const gone = await board("08:00");
      expect(gone.rows.map(({ train }) => train.trainNumber)).toEqual(["90009", "900010"]);
      const arrivals = await board("07:10", "&direction=arrivals");
      expect(arrivals.rows[0]).toMatchObject({ end: { name: "Aachen Hbf" } });
    });

    it("finds the line by a typo, with its directions and the trips of the day", async () => {
      const list = await read<LinesAnswer>(`lines?at=${DAY}T07:10:00Z&q=achen`);
      expect(list.lines).toEqual([
        expect.objectContaining({ id: "re5.nx", name: "RE 5", tripsToday: 4, stops: 3 }),
      ]);
      const detail = await read<LineDetail>(`lines/nx%3ARE5?at=${DAY}T07:10:00Z`);
      expect(detail.line.id).toBe("re5.nx");
      expect(detail.directions.map(({ from, to }) => [from.name, to.name])).toEqual([
        ["Aachen Hbf", "Bonn Hbf"],
        ["Bonn Hbf", "Aachen Hbf"],
      ]);
      expect(detail.directions[0]?.stops[1]).toMatchObject({
        arrivalOffsetS: 1800,
        departureOffsetS: 1920,
        share: 1,
      });
      const trips = await read<LineTrips>(`lines/re5.nx/trips?at=${DAY}T07:30:00Z`);
      expect(LineTrips.parse(trips).total).toBe(4);
      expect(trips.trips[0]?.calls[1]).toMatchObject({
        stop: 1,
        departureS: 31_800,
        kind: "predicted",
      });
    });

    it("counts only the legs observed by the instant, and shows no figure below the minimum", async () => {
      const profile = (time: string) =>
        read<LineProfile>(`lines/re5.nx/profile?at=${DAY}T${time}:00Z&hours=true`);
      const before = await profile("07:30");
      expect(before.directions[0]?.sections[0]?.status).toBe("no_runs");
      const after = await profile("08:30");
      expect(after.directions[0]?.sections[0]).toMatchObject({
        status: "too_few_runs",
        runs: 1,
        medianChangeS: null,
      });
      expect(after.directions[0]?.hours?.map(({ hour }) => hour)).toEqual([8]);
      expect(after.days).toMatchObject({ from: "2026-11-07", to: DAY, observed: 2 });
    });

    it("leaves out the legs of the day before that were observed after the instant", async () => {
      const runs = async (time: string) =>
        (await read<LineProfile>(`lines/re5.nx/profile?at=${DAY}T${time}:00Z`)).directions[0]
          ?.sections[1]?.runs;
      expect(await runs("00:15")).toBe(0);
      expect(await runs("00:45")).toBe(1);
    });

    it("counts a train between its last recorded call and the predicted next one", async () => {
      const start = Date.parse("2026-11-19T23:00:00Z");
      const day = { start, end: start + 24 * 3_600_000 };
      const rows = await new RibbonStore(db).measured(day, ["2026-11-20"]);
      expect(rows).toEqual([
        { quarter: 37, running: 1, late: 1 },
        { quarter: 38, running: 1, late: 1 },
      ]);
    });

    it("counts a recorded train once in the ribbon, though the timetable files it twice", async () => {
      const start = Date.parse("2026-11-12T23:00:00Z");
      const day = { start, end: start + 24 * 3_600_000 };
      const rows = await new RibbonStore(db).unmeasured(day, DAY, 7);
      const quarters = rows.map(({ quarter }) => quarter);
      expect(quarters.filter((quarter) => quarter < 36)).toEqual([]);
      expect(rows.every(({ running }) => running === 1)).toBe(true);
      expect(quarters).toContain(36);
    });

    it("lists the running train with its delay, and one without realtime with its next scheduled stop", async () => {
      const late = await read<RunningTrains>(`trains/running?at=${DAY}T07:25:00Z`);
      expect(late.trains).toEqual([
        expect.objectContaining({
          delaySeconds: 1200,
          next: expect.objectContaining({ name: "Köln Hbf", arrival: "2026-11-13T07:50:00.000Z" }),
        }),
      ]);
      const planned = await read<RunningTrains>(`trains/running?at=${DAY}T08:40:00Z&q=90009`);
      expect(planned.trains).toEqual([
        expect.objectContaining({
          delaySeconds: null,
          next: expect.objectContaining({ name: "Bonn Hbf", arrival: "2026-11-13T09:00:00.000Z" }),
        }),
      ]);
    });

    it("marks a running train whose track the map cannot draw", async () => {
      const drawn = await read<RunningTrains>(`trains/running?at=${DAY}T07:25:00Z`);
      expect(drawn.trains.map(({ onMap }) => onMap)).toEqual([true]);
      const undrawn = await read<RunningTrains>(`trains/running?at=${DAY}T19:30:00Z&q=90020`);
      expect(undrawn.trains).toEqual([
        expect.objectContaining({
          train: expect.objectContaining({ trainNumber: "90020" }),
          onMap: false,
        }),
      ]);
    });

    it("lists the stations, page by page", async () => {
      const first = await read<StationsAnswer>(`stations?at=${DAY}T07:10:00Z&sort=name&limit=2`);
      expect(first.stations.map((station) => [station.name, station.trains])).toEqual([
        ["Aachen Hbf", 4],
        ["Bonn Hbf", 4],
      ]);
      const second = await read<StationsAnswer>(
        `stations?at=${DAY}T07:10:00Z&sort=name&limit=2&cursor=${first.nextCursor}`,
      );
      expect(second.stations.map((station) => station.name)).toEqual(["Köln Hbf"]);
    });

    it("refuses what it cannot answer with the reason", async () => {
      const status = async (path: string) => (await app.request(`/api/v1/${path}`)).status;
      expect(await status(`stations/${RUN}/board?at=${DAY}T07:10:00Z`)).toBe(404);
      expect(await status("stations/nonsense/board")).toBe(400);
      expect(await status(`stations/${place(1)}/board?at=${DAY}T07:10:00Z&cursor=abc`)).toBe(400);
      expect(await status(`stations/${place(1)}/board?at=2026-10-01T07:10:00Z`)).toBe(404);
      expect(await status(`lines/re99.nx?at=${DAY}T07:10:00Z`)).toBe(404);
      expect(await status(`lines?at=${DAY}T07:10:00Z&category=tram`)).toBe(400);
    });
  },
);

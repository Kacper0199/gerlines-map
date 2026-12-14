import { randomBytes } from "node:crypto";
import {
  createDatabase,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import { StationNotices, TrainNotices } from "@gerlines/schema/signals";
import { Hono } from "hono";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixedWindowLimiter } from "../search/rate-limit.ts";
import { signalsDatabaseOptions } from "./config.ts";
import { registerSignalRoutes } from "./routes.ts";
import { SignalsService } from "./service.ts";
import { DatabaseSignalStore } from "./store.ts";

/**
 * Links read per stop of a train (ADR-0015): invented trains 999x at invented stations 80990xx on 2026-01-05, with
 * two IRIS stops on one stop of a train, a persons row whose own link is by stops and times and known late, persons
 * messages with both versions current whose ordinary version keeps its stop key beside a second IRIS stop, links known
 * at minutes that are not quarter hours, and two timetable trains of 2026-01-04, one of them leaving after midnight.
 */
const serverUrl = resolveDatabaseUrl(process.env);
const required =
  process.env.GERLINES_DB_TESTS === "required" || ["1", "true"].includes(process.env.CI ?? "");

async function probe(url: string): Promise<boolean> {
  const db = createDatabase({ databaseUrl: url, applicationName: "gerlines-api-test" });
  try {
    await sql`SELECT 1`.execute(db);
    return true;
  } catch {
    return false;
  } finally {
    await db.destroy();
  }
}

const reachable = await probe(serverUrl);
if (!reachable && required) {
  throw new Error(
    `database ${redactDatabaseUrl(serverUrl)} is not reachable and database tests are required`,
  );
}

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const C = "cccccccc-0000-4000-8000-000000000003";
const E = "eeeeeeee-0000-4000-8000-000000000005";
const UNREAD = "ffffffff-0000-4000-8000-000000000006";
const G = "dddddddd-0000-4000-8000-000000000004";
const H = "bbbbbbbb-0000-4000-8000-000000000002";
const EVE = "abababab-0000-4000-8000-000000000008";
const NIGHT = "acacacac-0000-4000-8000-000000000009";
const STATION_C = "00000000-0000-5000-8000-000008099022";

const HASH = (n: number) => `${String(n).repeat(64).slice(0, 64)}`;

const SEED = `
INSERT INTO source (source_id, name, licence, attribution) VALUES
  ('test-feed', 'Test timetable', 'CC-BY-4.0', 'Test'),
  ('db-iris', 'DB Timetables', 'CC-BY-4.0', 'Deutsche Bahn AG');
INSERT INTO ingest_run (source_id, job, app_version) SELECT source_id, 'poll', '0.0.0-test' FROM source;
INSERT INTO raw_object (source_id, ingest_run_id, object_key, sha256, bytes, content_type, fetched_at, http_status)
  SELECT source_id, ingest_run_id, source_id || '/a', repeat('a', 64), 1, 'application/xml', '2026-01-05T06:00:00Z', 200
    FROM ingest_run;
INSERT INTO stop_place (stop_place_id, name, name_source_id, eva)
  VALUES ('${STATION_C}', 'Station C', 'test-feed', 8099022);
INSERT INTO trip_instance (trip_instance_id, service_date, train_number, category_code, origin_stop_place_id,
  origin_departure, is_added, first_source_id, first_observed_at, first_raw_object_id)
  SELECT '${UNREAD}', '2026-01-07', '9997', 'reg', '${STATION_C}', '2026-01-07T08:00:00Z', true, 'db-iris',
         '2026-01-07T08:00:00Z', raw_object_id FROM raw_object WHERE source_id = 'db-iris';
INSERT INTO trip_instance (trip_instance_id, service_date, train_number, category_code, origin_stop_place_id,
  origin_departure, is_added, first_source_id, first_observed_at, first_raw_object_id)
SELECT v.id::uuid, '2026-01-04', v.num, 'reg', '${STATION_C}', v.dep::timestamptz, true, 'db-iris', v.dep::timestamptz,
       r.raw_object_id
  FROM raw_object r, (VALUES ('${EVE}', '9994', '2026-01-04T08:00:00Z'), ('${NIGHT}', '9989', '2026-01-04T23:30:00Z'))
       AS v(id, num, dep)
 WHERE r.source_id = 'db-iris';
INSERT INTO train_notice (service_date, source_id, stop_key, notice_key, kind, station_eva, eva, train_category,
  train_number, train_filter, scheduled_at, code, cause_code, detail, first_observed_at, last_observed_at,
  first_raw_object_id, producer, trip_instance_id, stop_index)
SELECT '2026-01-05', 'db-iris', v.stop_key, v.notice_key, v.kind, v.eva, v.eva, v.cat, v.num, v.filt,
       v.sched::timestamptz, v.code, v.cause, '{}'::jsonb, v.first_at::timestamptz, v.last_at::timestamptz,
       r.raw_object_id, 'signals.iris@1', v.trip::uuid, v.idx
  FROM raw_object r, (VALUES
   ('-9001-2601050800-2', 'c43a', 'delay_cause', 8099002, 'ICE', '9991', 'F', '2026-01-05T08:30:00Z', 43,
    'operational.preceding_train', '2026-01-05T08:20:00Z', '2026-01-05T09:00:00Z', '${A}', 1),
   ('-9001-2601050800-5', '${HASH(3)}', 'neutral', 8099005, 'ICE', '9991', 'F', '2026-01-05T10:30:00Z', NULL,
    'external.emergency', '2026-01-05T09:52:00Z', '2026-01-05T10:40:00Z', '${A}', 4),
   ('-9003-2601050800-2', 'c43c', 'delay_cause', 8099022, 'RE', '9993', 'N', '2026-01-05T08:30:00Z', 43,
    'operational.preceding_train', '2026-01-05T08:05:00Z', '2026-01-05T09:00:00Z', '${C}', 1),
   ('-9004-2601050800-2', 'c43e', 'delay_cause', 8099022, 'RE', NULL, 'N', '2026-01-05T08:30:00Z', 43,
    'operational.preceding_train', '2026-01-05T08:06:00Z', '2026-01-05T09:00:00Z', '${C}', 1),
   ('-9004-2601050800-2', '${HASH(5)}', 'neutral', 8099022, 'RE', NULL, 'N', '2026-01-05T08:30:00Z', NULL,
    'external.emergency', '2026-01-05T08:07:00Z', '2026-01-05T09:00:00Z', '${C}', 1),
   ('-9006-2601050800-1', 'c43f', 'delay_cause', 8099042, 'RB', '9996', 'N', '2026-01-05T11:30:00Z', 43,
    'operational.preceding_train', '2026-01-05T11:00:00Z', '2026-01-05T11:40:00Z', '${E}', 0)
  ) AS v(stop_key, notice_key, kind, eva, cat, num, filt, sched, code, cause, first_at, last_at, trip, idx)
 WHERE r.source_id = 'db-iris';
INSERT INTO train_notice (service_date, source_id, stop_key, notice_key, variant, kind, station_eva, eva, train_category,
  train_number, train_filter, scheduled_at, code, cause_code, detail, first_observed_at, last_observed_at,
  first_raw_object_id, producer, trip_instance_id, stop_index)
SELECT '2026-01-05', 'db-iris', v.stop_key, v.notice_key, v.variant, v.kind, v.eva, v.eva, 'RE', v.num, 'N',
       '2026-01-05T09:30:00Z', v.code, v.cause, '{}'::jsonb, '2026-01-05T08:10:00Z', '2026-01-05T09:40:00Z',
       r.raw_object_id, 'signals.iris@1', v.trip::uuid, v.idx
  FROM raw_object r, (VALUES
   ('-9008-2601050800-3', '${HASH(7)}', '', 'neutral', 8099062, '9998', NULL, 'external.emergency', '${G}', 2),
   ('-9008-2601050800-3', '${HASH(7)}', 'a7a7a7a7a7a7', 'delay_cause', 8099062, '9998', 43,
    'operational.preceding_train', '${G}', 2),
   ('-9009-2601050800-3', 'c43g', '', 'delay_cause', 8099062, NULL, 43, 'operational.preceding_train', '${G}', 2),
   ('-9010-2601050800-4', '${HASH(8)}', '', 'neutral', 8099072, '9995', NULL, 'external.emergency', '${H}', 3),
   ('-9010-2601050800-4', '${HASH(8)}', 'a8a8a8a8a8a8', 'delay_cause', 8099072, '9995', 43,
    'operational.preceding_train', '${H}', 3),
   ('-9011-2601050800-4', 'c43h', '', 'delay_cause', 8099072, '9995', 43, 'operational.preceding_train', '${H}', 3)
  ) AS v(stop_key, notice_key, variant, kind, eva, num, code, cause, trip, idx)
 WHERE r.source_id = 'db-iris';
INSERT INTO notice_link (service_date, source_id, stop_key, outcome, trip_instance_id, stop_index, method,
  decided_by, competitors, reason, known_at, producer, linked_at)
SELECT '2026-01-05', 'db-iris', v.k, 'linked', v.t::uuid, v.i, v.m, 'only_candidate', 0, NULL, v.ka::timestamptz,
       'signals-link@1', '2026-01-06T00:00:00Z'
  FROM (VALUES
   ('-9001-2601050800-2', '${A}', 1, 'train_number', '2026-01-05T06:00:00Z'),
   ('-9001-2601050800-5', '${A}', 4, 'train_number', '2026-01-05T10:21:00Z'),
   ('-9003-2601050800-2', '${C}', 1, 'train_number', '2026-01-05T06:00:00Z'),
   ('-9004-2601050800-2', '${C}', 1, 'stops_and_times', '2026-01-05T12:00:00Z'),
   ('-9006-2601050800-1', '${E}', 0, 'train_number', '2026-01-05T12:00:00Z'),
   ('-9008-2601050800-3', '${G}', 2, 'train_number', '2026-01-05T06:00:00Z'),
   ('-9009-2601050800-3', '${G}', 2, 'stops_and_times', '2026-01-05T10:40:00Z'),
   ('-9010-2601050800-4', '${H}', 3, 'train_number', '2026-01-05T06:00:00Z'),
   ('-9011-2601050800-4', '${H}', 3, 'train_number', '2026-01-05T10:52:00Z')
  ) AS v(k, t, i, m, ka);
INSERT INTO notice_link_reach (service_date, source_id, train_class, notices, by_train_number, by_stops_and_times,
  contested, unplaced, unmatched, not_read, producer, computed_at)
VALUES ('2026-01-05', 'db-iris', 'N', 3, 2, 1, 0, 0, 0, 0, 'signals-link@1', '2026-01-06T00:00:00Z'),
       ('2026-01-07', 'db-iris', 'N', 9, 0, 0, 0, 0, 0, 9, 'signals-link@1', '2026-01-08T00:00:00Z');`;

describe.skipIf(!reachable)("links read per stop of a train", () => {
  const databaseName = `gerlines_test_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, databaseName);
  let admin: ReturnType<typeof createDatabase> | undefined;
  let destroy: (() => Promise<void>) | undefined;
  let app: Hono;

  beforeAll(async () => {
    admin = createDatabase({ databaseUrl: serverUrl, applicationName: "gerlines-api-test" });
    await sql.raw(`CREATE DATABASE "${databaseName}" TEMPLATE template0`).execute(admin);
    await migrateUp({ databaseUrl, lockWaitMs: 1000 });
    const seeder = createDatabase({ databaseUrl, applicationName: "gerlines-api-test" });
    try {
      await sql.raw(SEED).execute(seeder);
    } finally {
      await seeder.destroy();
    }
    const options = signalsDatabaseOptions(
      { SIGNALS_DATABASE_URL: databaseUrl },
      { error: () => undefined },
    );
    if (!options) throw new Error("no options");
    const db = createDatabase(options);
    destroy = () => db.destroy();
    const now = Date.parse("2026-01-08T00:00:00Z");
    app = new Hono();
    registerSignalRoutes(app, {
      service: new SignalsService(new DatabaseSignalStore(db), () => now),
      logger: { error: () => undefined },
      now: () => now,
      limiter: fixedWindowLimiter({ limit: 10_000, windowMs: 60_000, now: () => now }),
    });
  });

  afterAll(async () => {
    await destroy?.();
    if (admin) {
      await sql.raw(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`).execute(admin);
      await admin.destroy();
    }
  });

  const train = async (id: string, at: string) => {
    const response = await app.request(`/api/v1/trains/${id}/notices?at=${at}`);
    return response.status === 200 ? TrainNotices.parse(await response.json()) : null;
  };
  const station = async (at: string) =>
    StationNotices.parse(
      await (await app.request(`/api/v1/stations/${STATION_C}/notices?at=${at}&minutes=60`)).json(),
    );

  it("never puts a persons row on a train when its own stop's link is by stops and times", async () => {
    for (const at of ["08:30:00", "11:59:00", "12:14:59", "12:15:00", "13:00:00"]) {
      const answer = await train(C, `2026-01-05T${at}Z`);
      expect(answer?.notices.filter((row) => row.neutral) ?? [], at).toEqual([]);
    }
  });

  it("keeps a persons row that shows its stop key off the train when another IRIS stop of its stop is linked by stops and times", async () => {
    for (const at of ["08:30:00", "10:44:59", "10:45:00", "13:00:00"]) {
      const answer = await train(G, `2026-01-05T${at}Z`);
      expect(answer?.notices.filter((row) => row.neutral) ?? [], at).toEqual([]);
    }
    expect((await train(G, "2026-01-05T13:00:00Z"))?.notices).toEqual([
      expect.objectContaining({
        neutral: false,
        tripInstanceId: G,
        stopIndex: 2,
        linkMethod: "stops_and_times",
      }),
    ]);
  });

  it("serves a persons row that shows its stop key only from the quarter hour after the stop's latest link was known", async () => {
    const persons = async (at: string) =>
      ((await train(H, `2026-01-05T${at}Z`))?.notices ?? []).filter((row) => row.neutral);
    expect(await persons("08:30:00")).toEqual([]);
    expect(await persons("10:59:59")).toEqual([]);
    expect(await persons("11:00:00")).toEqual([
      expect.objectContaining({
        neutral: true,
        train: expect.objectContaining({ number: "9995" }),
      }),
    ]);
  });

  it("serves an ordinary row on the train and its train on the station only once its own link is served", async () => {
    const rowE = (notices: TrainNotices["notices"] | undefined) =>
      (notices ?? []).filter((row) => !row.neutral && row.train.number === null);
    expect(rowE((await train(C, "2026-01-05T08:30:00Z"))?.notices)).toEqual([]);
    expect(rowE((await train(C, "2026-01-05T12:14:59Z"))?.notices)).toEqual([]);
    expect(rowE((await train(C, "2026-01-05T12:15:00Z"))?.notices)).toEqual([
      expect.objectContaining({ tripInstanceId: C, stopIndex: 1, linkMethod: "stops_and_times" }),
    ]);
    const before = (await station("2026-01-05T08:30:00Z")).notices.filter(
      (row) => !row.neutral && row.train.number === null,
    );
    expect(before).toEqual([
      expect.objectContaining({ tripInstanceId: null, stopIndex: null, linkMethod: null }),
    ]);
    const numbered = (await station("2026-01-05T08:30:00Z")).notices.filter(
      (row) => !row.neutral && row.train.number === "9993",
    );
    expect(numbered).toEqual([
      expect.objectContaining({ tripInstanceId: C, linkMethod: "train_number" }),
    ]);
  });

  it("serves a link from the quarter hour after it was known, never at its minute", async () => {
    const persons = async (at: string) =>
      ((await train(A, `2026-01-05T${at}Z`))?.notices ?? []).filter((row) => row.neutral);
    expect(await persons("10:21:00")).toEqual([]);
    expect(await persons("10:29:59")).toEqual([]);
    expect(await persons("10:30:00")).toHaveLength(1);
  });

  it("finds a train only its links know from the quarter hour after its first link was known", async () => {
    expect(await train(E, "2026-01-05T12:00:00Z")).toBeNull();
    expect(await train(E, "2026-01-05T12:14:59Z")).toBeNull();
    expect((await train(E, "2026-01-05T12:15:00Z"))?.notices).toHaveLength(1);
  });

  it("says a train of a day the link pass has not read waits for it, and serves no reach for that day", async () => {
    const answer = await train(UNREAD, "2026-01-07T10:00:00Z");
    expect(answer?.coverage).toMatchObject({ covered: false, reason: "no_links_yet" });
    expect(answer?.reach).toBeNull();
    const read = await train(A, "2026-01-05T12:00:00Z");
    expect(read?.coverage).toMatchObject({ covered: true, reason: null });
    expect(read?.reach?.serviceDate).toBe("2026-01-05");
  });

  it("says a timetable train of the day before the first linked day waits for the link pass", async () => {
    const answer = await train(EVE, "2026-01-04T10:00:00Z");
    expect(answer?.coverage).toMatchObject({ covered: false, reason: "no_links_yet" });
    expect(answer?.reach).toBeNull();
  });

  it("covers a run that leaves after midnight by the IRIS start date of its departure", async () => {
    const answer = await train(NIGHT, "2026-01-05T00:00:00Z");
    expect(answer?.coverage).toMatchObject({ covered: true, reason: null });
    expect(answer?.reach?.serviceDate).toBe("2026-01-05");
  });
});

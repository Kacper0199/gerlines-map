import { randomBytes } from "node:crypto";
import {
  createDatabase,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import { type SignalNotice, StationNotices, TrainNotices } from "@gerlines/schema/signals";
import { Hono } from "hono";
import { CompiledQuery, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixedWindowLimiter } from "../search/rate-limit.ts";
import { signalsDatabaseOptions } from "./config.ts";
import { registerSignalRoutes } from "./routes.ts";
import { serialiseNotices } from "./serialise.ts";
import { SignalsService } from "./service.ts";
import { DatabaseSignalStore, stationNoticesQuery, trainNoticesQuery } from "./store.ts";

/**
 * A recorded attack as a test: messages whose versions change
 * between a cause that involves persons and one that does not, stepped minute by minute through both notice routes.
 */
/**
 * The last migration before the database itself refuses a neutral code outside the neutral kind (0111). The rows of
 * this attack are the ones an older build stored, so they are seeded at this state and the database is migrated on:
 * the routes must hold with the guard and, where the files of 0111 are absent, without it.
 */
const BEFORE_NOTICE_GUARD = 110;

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

const STATION = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const TRIP = "7d8c0f5e-1c2b-5a3d-9e4f-0a1b2c3d4e5f";
const HASH_A = "2".repeat(64);
const HASH_B = "3".repeat(64);
const HASH_S1 = ["4".repeat(64), "5".repeat(64)];
const PLAIN_C = "9912345678";
const PLAIN_D = "6612345678";
const PLAIN_67 = "6767006700";
const PLAIN_13 = "1313001300";
const PERSONS_TRAINS = new Set(["2010", "4", "700", "77", "88", "1", "9067", "9013"]);
const SECRETS = [
  HASH_A,
  HASH_B,
  ...HASH_S1,
  PLAIN_C,
  PLAIN_D,
  PLAIN_67,
  PLAIN_13,
  "a6a6a6a6a6a6",
  "b6b6b6b6b6b6",
  "c1c1c1c1c1c1",
  "external.authority",
  "operational.border_control",
  "URSACHE_UNSPEZIFIZIERT",
  "MEDIZINISCHER_NOTFALL",
  "ERFUNDENE_KATEGORIE",
  "8812345678",
  "777",
  "20:30:00",
  "20:31:00",
  "20:33:00",
  "20:46:00",
  "20:46:30",
  "20:40:00",
  "20:52:00",
  "20:52:10",
  "20:58:00",
  "20:48:00",
  "20:48:45",
  "20:47:05",
  "20:47:40",
  "20:35:00",
  "20:49:00",
  "20:50:20",
  "20:36:00",
];

interface Version {
  readonly train: string;
  readonly category: string;
  readonly scheduled: string;
  readonly key: string;
  readonly variant: string;
  readonly kind: string;
  readonly cause: string | null;
  readonly code?: number;
  readonly him?: string;
  readonly first: string;
  readonly last: string;
  readonly superseded?: string;
  readonly withdrawn?: string;
  readonly trip?: boolean;
}

const at = (time: string) => `2026-11-12T${time}Z`;

const VERSIONS: Version[] = [
  {
    train: "2010",
    category: "IC",
    scheduled: "21:30:00",
    key: HASH_A,
    variant: "aaaaaaaaaaaa",
    kind: "delay_cause",
    cause: "operational.preceding_train",
    code: 43,
    first: "20:30:00",
    last: "20:46:00",
    superseded: "20:46:30",
    trip: true,
  },
  {
    train: "2010",
    category: "IC",
    scheduled: "21:30:00",
    key: HASH_A,
    variant: "",
    kind: "neutral",
    cause: "external.emergency",
    first: "20:46:30",
    last: "20:58:00",
    trip: true,
  },
  {
    train: "4",
    category: "RE",
    scheduled: "21:40:00",
    key: HASH_B,
    variant: "",
    kind: "neutral",
    cause: "external.emergency",
    first: "20:40:00",
    last: "20:52:00",
    superseded: "20:52:10",
    trip: true,
  },
  {
    train: "4",
    category: "RE",
    scheduled: "21:40:00",
    key: HASH_B,
    variant: "bbbbbbbbbbbb",
    kind: "delay_cause",
    cause: "operational.preceding_train",
    code: 43,
    first: "20:52:10",
    last: "20:58:00",
    trip: true,
  },
  {
    train: "700",
    category: "ICE",
    scheduled: "21:35:00",
    key: PLAIN_C,
    variant: "cccccccccccc",
    kind: "him",
    cause: "unknown",
    him: "URSACHE_UNSPEZIFIZIERT",
    first: "20:31:00",
    last: "20:48:00",
    superseded: "20:48:45",
  },
  {
    train: "700",
    category: "ICE",
    scheduled: "21:35:00",
    key: PLAIN_C,
    variant: "dddddddddddd",
    kind: "him",
    cause: "unknown",
    him: "MEDIZINISCHER_NOTFALL",
    first: "20:48:45",
    last: "20:58:00",
  },
  {
    train: "77",
    category: "RB",
    scheduled: "21:10:00",
    key: PLAIN_D,
    variant: "eeeeeeeeeeee",
    kind: "delay_cause",
    cause: "unknown",
    code: 777,
    first: "20:33:00",
    last: "20:58:00",
  },
  {
    train: "88",
    category: "RB",
    scheduled: "21:15:00",
    key: "8812345678",
    variant: "abababababab",
    kind: "him",
    cause: "unknown",
    him: "ERFUNDENE_KATEGORIE",
    first: "20:33:00",
    last: "20:58:00",
  },
  {
    train: "1",
    category: "S",
    scheduled: "21:05:00",
    key: HASH_S1[0] as string,
    variant: "",
    kind: "neutral",
    cause: "external.emergency",
    first: "20:47:05",
    last: "20:58:00",
  },
  {
    train: "1",
    category: "S",
    scheduled: "21:05:00",
    key: HASH_S1[1] as string,
    variant: "",
    kind: "neutral",
    cause: "external.emergency",
    first: "20:47:40",
    last: "20:58:00",
  },
  {
    train: "9067",
    category: "RB",
    scheduled: "21:20:00",
    key: PLAIN_67,
    variant: "a6a6a6a6a6a6",
    kind: "delay_cause",
    cause: "operational.preceding_train",
    code: 43,
    first: "20:35:00",
    last: "20:49:00",
    superseded: "20:50:20",
  },
  {
    train: "9067",
    category: "RB",
    scheduled: "21:20:00",
    key: PLAIN_67,
    variant: "b6b6b6b6b6b6",
    kind: "delay_cause",
    cause: "external.authority",
    code: 67,
    first: "20:50:20",
    last: "20:58:00",
  },
  {
    train: "9013",
    category: "EC",
    scheduled: "21:25:00",
    key: PLAIN_13,
    variant: "c1c1c1c1c1c1",
    kind: "delay_cause",
    cause: "operational.border_control",
    code: 13,
    first: "20:36:00",
    last: "20:58:00",
  },
  {
    train: "10125",
    category: "RE",
    scheduled: "21:12:00",
    key: "r1",
    variant: "ffffffffffff",
    kind: "delay_cause",
    cause: "operational.crew",
    code: 4,
    first: "20:41:00",
    last: "20:57:00",
    withdrawn: "21:03:20",
  },
];

const literal = (value: string | number | null | undefined) =>
  value === null || value === undefined
    ? "NULL"
    : typeof value === "number"
      ? String(value)
      : `'${value}'`;

function insert(version: Version): string {
  return `INSERT INTO train_notice (service_date, source_id, stop_key, notice_key, variant, kind, cause_code, code,
    category, station_eva, eva, train_category, train_number, scheduled_at, first_observed_at, last_observed_at,
    superseded_at, withdrawn_at, first_raw_object_id, producer, trip_instance_id, stop_index)
  SELECT '2026-11-12', 'db-iris', '-${version.train}-2611122000-4', '${version.key}', '${version.variant}', '${version.kind}',
    ${literal(version.cause)}, ${literal(version.code)}, ${literal(version.him)}, 8000207, 8000207,
    '${version.category}', '${version.train}', '${at(version.scheduled)}', '${at(version.first)}', '${at(version.last)}',
    ${version.superseded ? `'${at(version.superseded)}'` : "NULL"}, ${version.withdrawn ? `'${at(version.withdrawn)}'` : "NULL"},
    raw_object_id, 'signals.iris@1', ${version.trip ? `'${TRIP}'` : "NULL"}, ${version.trip ? stopOf(version.train) : "NULL"}
    FROM raw_object WHERE source_id = 'db-iris';`;
}

/** The stop of the linked train each linked notice stands at: each train's stop key has a link of its own. */
function stopOf(train: string): number {
  return train === "4" ? 5 : 4;
}

const SEED = `
SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs
 WHERE hypertable_name = 'train_notice' AND proc_name = 'policy_compression';
INSERT INTO source (source_id, name, licence, attribution) VALUES
  ('test-feed', 'Test timetable', 'CC-BY-4.0', 'Test'),
  ('db-iris', 'DB Timetables', 'CC-BY-4.0', 'Deutsche Bahn AG');
INSERT INTO ingest_run (source_id, job, app_version) SELECT source_id, 'poll', '0.0.0-test' FROM source;
INSERT INTO raw_object (source_id, ingest_run_id, object_key, sha256, bytes, content_type, fetched_at, http_status)
  SELECT source_id, ingest_run_id, source_id || '/a', repeat('a', 64), 1, 'application/xml', '2026-11-12T20:00:00Z', 200
    FROM ingest_run;
INSERT INTO stop_place (stop_place_id, name, name_source_id, eva) VALUES ('${STATION}', 'Köln Hbf', 'test-feed', 8000207);
INSERT INTO trip_instance (trip_instance_id, service_date, train_number, category_code, origin_stop_place_id,
  origin_departure, is_added, first_source_id, first_observed_at, first_raw_object_id)
  SELECT '${TRIP}', '2026-11-12', '2010', 'ld', '${STATION}', '2026-11-12T20:00:00Z', true, 'db-iris',
         '2026-11-12T20:00:00Z', raw_object_id FROM raw_object WHERE source_id = 'db-iris';
${VERSIONS.map(insert).join("\n")}
INSERT INTO notice_link (service_date, source_id, stop_key, outcome, trip_instance_id, stop_index, method, decided_by,
  competitors, reason, known_at, producer, linked_at)
SELECT '2026-11-12'::date, 'db-iris', '-' || v.train || '-2611122000-4', 'linked', '${TRIP}'::uuid, v.stop,
  'train_number', 'only_candidate', 0, NULL::text, '2026-11-12T20:00:00Z'::timestamptz, 'signals-link@1',
  '2026-11-15T01:00:00Z'::timestamptz
  FROM (VALUES ${[...new Set(VERSIONS.filter((v) => v.trip).map((v) => v.train))].map((train) => `('${train}', ${stopOf(train)})`).join(", ")}) AS v(train, stop);`;

function minutes(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(at(from)); t <= Date.parse(at(to)); t += 60_000) {
    out.push(new Date(t).toISOString());
  }
  return out;
}

function checkAnswer(notices: readonly SignalNotice[]) {
  const text = JSON.stringify(notices);
  const persons = JSON.stringify(
    notices.filter((row) => PERSONS_TRAINS.has(row.train.number ?? "")),
  );
  for (const secret of SECRETS) {
    expect(/^\d\d:\d\d:\d\d$/.test(secret) ? persons : text).not.toContain(secret);
  }
  const neutralSeen = new Set<string>();
  for (const notice of notices) {
    if (!PERSONS_TRAINS.has(notice.train.number ?? "")) continue;
    expect(notice.neutral).toBe(true);
    expect(Object.keys(notice).sort()).toEqual(
      ["causeCode", "eva", "neutral", "scheduledAt", "sourceId", "train"].sort(),
    );
    const key = `${notice.train.number}|${notice.scheduledAt}`;
    expect(neutralSeen.has(key)).toBe(false);
    neutralSeen.add(key);
  }
}

function noteFirst(
  seen: Map<string, string>,
  path: string,
  step: string,
  notices: readonly SignalNotice[],
) {
  for (const notice of notices.filter((row) => row.neutral)) {
    const key = `${path.slice(0, 20)}|${notice.train.number}`;
    if (!seen.has(key)) seen.set(key, step.slice(11, 16));
  }
}

describe.skipIf(!reachable)("rule 1 per message, stepped through the notice routes", () => {
  const databaseName = `gerlines_test_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, databaseName);
  let admin: ReturnType<typeof createDatabase> | undefined;
  let destroy: (() => Promise<void>) | undefined;
  let store: DatabaseSignalStore;

  const appAt = (now: string) => {
    const app = new Hono();
    const nowMs = Date.parse(now);
    registerSignalRoutes(app, {
      service: new SignalsService(store, () => nowMs),
      logger: { error: () => undefined },
      now: () => nowMs,
      limiter: fixedWindowLimiter({ limit: 10_000, windowMs: 60_000, now: () => nowMs }),
    });
    return app;
  };

  beforeAll(async () => {
    admin = createDatabase({ databaseUrl: serverUrl, applicationName: "gerlines-api-test" });
    await sql.raw(`CREATE DATABASE "${databaseName}" TEMPLATE template0`).execute(admin);
    await migrateUp({ databaseUrl, targetVersion: BEFORE_NOTICE_GUARD, lockWaitMs: 1000 });
    const seeder = createDatabase({ databaseUrl, applicationName: "gerlines-api-test" });
    try {
      await sql.raw(SEED).execute(seeder);
      await sql.raw("ANALYZE").execute(seeder);
    } finally {
      await seeder.destroy();
    }
    await migrateUp({ databaseUrl, lockWaitMs: 1000 });
    const options = signalsDatabaseOptions(
      { SIGNALS_DATABASE_URL: databaseUrl },
      { error: () => undefined },
    );
    if (!options) throw new Error("no options");
    const db = createDatabase(options);
    destroy = () => db.destroy();
    store = new DatabaseSignalStore(db);
  });

  afterAll(async () => {
    await destroy?.();
    if (admin) {
      await sql.raw(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`).execute(admin);
      await admin.destroy();
    }
  });

  it("never serves a version of a persons message, its id, hash, times or code, at any minute", async () => {
    const app = appAt("2026-11-12T23:00:00Z");
    const neutralFrom = new Map<string, string>();
    for (const step of minutes("20:28:00", "21:20:00")) {
      for (const path of [
        `/api/v1/stations/${STATION}/notices?at=${step}&minutes=120`,
        `/api/v1/trains/${TRIP}/notices?at=${step}`,
      ]) {
        const response = await app.request(path);
        expect(response.status).toBe(200);
        const text = await response.text();
        const body = path.includes("/trains/")
          ? TrainNotices.parse(JSON.parse(text))
          : StationNotices.parse(JSON.parse(text));
        checkAnswer(body.notices);
        noteFirst(neutralFrom, path, step, body.notices);
      }
    }
    expect(
      Object.fromEntries(
        [...neutralFrom]
          .filter(([key]) => key.startsWith("/api/v1/stations"))
          .map(([key, value]) => [key.split("|")[1], value]),
      ),
    ).toEqual({
      "2010": "21:00",
      "4": "20:45",
      "700": "21:00",
      "77": "20:45",
      "88": "20:45",
      "1": "21:00",
      "9067": "21:00",
      "9013": "20:45",
    });
  });

  it("never puts a notice that involves persons on a train its stop was linked to by stops and times only", async () => {
    const seeder = createDatabase({ databaseUrl, applicationName: "gerlines-api-test" });
    const method = (value: string) =>
      sql
        .raw(`UPDATE notice_link SET method = '${value}' WHERE stop_key = '-4-2611122000-4'`)
        .execute(seeder);
    try {
      const trains = async () =>
        TrainNotices.parse(
          await (
            await appAt("2026-11-12T23:00:00Z").request(
              `/api/v1/trains/${TRIP}/notices?at=2026-11-12T21:30:00Z`,
            )
          ).json(),
        ).notices.map((notice) => `${notice.train.number}:${notice.neutral}`);
      expect(await trains()).toEqual(["2010:true", "4:true"]);
      await method("stops_and_times");
      expect(await trains()).toEqual(["2010:true"]);
    } finally {
      await method("train_number");
      await seeder.destroy();
    }
  });

  it("serves a notice from the second it became known and no time after the instant", async () => {
    const app = appAt("2026-11-12T23:00:00Z");
    const read = async (step: string) =>
      StationNotices.parse(
        await (await app.request(`/api/v1/stations/${STATION}/notices?at=${at(step)}`)).json(),
      ).notices.filter((notice) => !notice.neutral);
    expect(await read("20:40:59")).toEqual([]);
    expect(await read("20:41:00")).toEqual([
      expect.objectContaining({
        firstSeenAt: "2026-11-12T20:41:00.000Z",
        lastSeenAt: "2026-11-12T20:41:00.000Z",
        endedAt: null,
      }),
    ]);
    expect(await read("21:03:19")).toEqual([
      expect.objectContaining({
        lastSeenAt: "2026-11-12T20:57:00.000Z",
        endedAt: null,
      }),
    ]);
    expect(await read("21:03:20")).toEqual([]);
  });

  it("finds the other versions of a message on the primary key of train_notice, not by a scan", async () => {
    const db = createDatabase({ databaseUrl, applicationName: "gerlines-api-test" });
    try {
      const compiled = stationNoticesQuery(
        8000207,
        new Date(at("20:00:00")),
        new Date(at("23:00:00")),
        new Date(at("21:00:00")),
        2000,
      ).compile(db);
      const plan = await db.transaction().execute(async (trx) => {
        await sql`SET LOCAL enable_seqscan = off`.execute(trx);
        await sql`SET LOCAL enable_bitmapscan = off`.execute(trx);
        const result = await trx.executeQuery(
          CompiledQuery.raw(`EXPLAIN ${compiled.sql}`, [...compiled.parameters]),
        );
        return result.rows.map((row) => String(Object.values(row as object)[0])).join("\n");
      });
      const lateral = plan
        .split("\n")
        .filter((line) => / on _hyper_\d+_\d+_chunk x_\d+/.test(line));
      expect(lateral.length).toBeGreaterThan(0);
      for (const line of lateral)
        expect(line).toMatch(/Index (Only )?Scan using \S*train_notice_pkey\S* on _hyper/);
      expect(plan).toMatch(
        /Index Cond: \(+service_date = n\.service_date\) AND \(source_id = n\.source_id\) AND \(stop_key = /,
      );
    } finally {
      await db.destroy();
    }
  });

  it("shows a live poller an ordinary notice without an id that ends, then a neutral row at the next quarter hour", async () => {
    const writer = createDatabase({ databaseUrl, applicationName: "gerlines-api-test" });
    const hash = "6".repeat(64);
    const poll = async (now: string) => {
      const app = appAt(at(now));
      const body = StationNotices.parse(
        await (await app.request(`/api/v1/stations/${STATION}/notices?at=${at(now)}`)).json(),
      );
      return body.notices.filter((notice) => notice.train.number === "2020");
    };
    try {
      await sql
        .raw(
          insert({
            train: "2020",
            category: "IC",
            scheduled: "21:50:00",
            key: "p-2020",
            variant: "121212121212",
            kind: "delay_cause",
            cause: "operational.preceding_train",
            code: 43,
            first: "20:41:00",
            last: "20:51:00",
          }),
        )
        .execute(writer);
      const before = await poll("20:51:00");
      expect(before).toHaveLength(1);
      expect(before[0]?.neutral).toBe(false);
      expect(JSON.stringify(before)).not.toContain("p-2020");
      await sql
        .raw(`UPDATE train_notice SET notice_key = '${hash}', superseded_at = '2026-11-12T20:51:30Z'
                      WHERE notice_key = 'p-2020'`)
        .execute(writer);
      await sql
        .raw(
          insert({
            train: "2020",
            category: "IC",
            scheduled: "21:50:00",
            key: hash,
            variant: "",
            kind: "neutral",
            cause: "external.emergency",
            first: "20:51:30",
            last: "20:58:00",
          }),
        )
        .execute(writer);
      expect(await poll("20:52:00")).toEqual([]);
      expect(await poll("20:59:59")).toEqual([]);
      const after = await poll("21:00:00");
      expect(after).toHaveLength(1);
      expect(Object.keys(after[0] ?? {}).sort()).toEqual(
        ["causeCode", "eva", "neutral", "scheduledAt", "sourceId", "train"].sort(),
      );
    } finally {
      await sql.raw(`DELETE FROM train_notice WHERE train_number = '2020'`).execute(writer);
      await writer.destroy();
    }
  });

  it("reads a future instant as known now, so a persons notice keeps the quarter-hour clock", async () => {
    const app = appAt("2026-11-12T20:50:00Z");
    const future = StationNotices.parse(
      await (
        await app.request(`/api/v1/stations/${STATION}/notices?at=2026-11-12T21:06:00Z`)
      ).json(),
    );
    expect(future.notices.filter((notice) => notice.train.number === "1")).toEqual([]);
    const later = appAt("2026-11-12T21:00:00Z");
    const shown = StationNotices.parse(
      await (
        await later.request(`/api/v1/stations/${STATION}/notices?at=2026-11-12T21:06:00Z`)
      ).json(),
    );
    expect(shown.notices.filter((notice) => notice.train.number === "1")).toHaveLength(1);
  });

  it("cuts the window after the persons rows of a train are collapsed, so no cut tells how many there were", async () => {
    const db = createDatabase({ databaseUrl, applicationName: "gerlines-api-test" });
    try {
      const known = new Date(at("21:30:00"));
      const reads = [
        (limit: number) =>
          stationNoticesQuery(
            8000207,
            new Date(at("21:05:00")),
            new Date(at("23:00:00")),
            known,
            limit,
          ),
        (limit: number) => trainNoticesQuery(TRIP, known, limit),
      ];
      for (const read of reads) {
        const all = (await read(1_000).execute(db)).rows;
        const groups = serialiseNotices(all).length;
        expect(all).toHaveLength(groups);
        expect(all.filter((row) => row.neutral).length).toBeGreaterThan(0);
        for (let limit = 1; limit <= groups; limit += 1) {
          const rows = (await read(limit).execute(db)).rows;
          expect(rows).toHaveLength(Math.min(limit + 1, groups));
          expect(serialiseNotices(rows.slice(0, limit))).toHaveLength(Math.min(limit, groups));
        }
      }
    } finally {
      await db.destroy();
    }
  });
});

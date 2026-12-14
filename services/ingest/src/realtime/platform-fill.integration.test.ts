import { randomBytes } from "node:crypto";
import {
  createDatabase,
  type DB,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import { serviceInstant } from "@gerlines/schema/service-day";
import { type Kysely, sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RecorderIndex } from "../index-db.ts";
import { recorderSources } from "../sources.ts";
import type { FetchRecord } from "../storage/sidecar.ts";
import { Matcher } from "./matcher.ts";
import type { StoredPayload } from "./payload-stream.ts";
import { fillDay, platformsFromPlans } from "./platform-fill.ts";
import { type StaticTrip, Timetable } from "./timetable.ts";

const serverUrl = resolveDatabaseUrl(process.env);
const required =
  process.env.GERLINES_DB_TESTS === "required" || ["1", "true"].includes(process.env.CI ?? "");

async function reachable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: serverUrl, connectionTimeoutMillis: 3_000 });
  try {
    await client.connect();
    return true;
  } catch (error) {
    if (required) throw new Error(`database ${redactDatabaseUrl(serverUrl)} is not reachable`);
    const code = (error as { code?: string }).code ?? "";
    if (["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH"].includes(code)) return false;
    if (/timeout/i.test(String(error))) return false;
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await reachable();
const DAY = "2026-10-29";
const KOELN = "00000000-0000-5000-8000-000000000001";
const HAMBURG = "00000000-0000-5000-8000-000000000002";
const EVAS = new Map([
  [KOELN, 8000207],
  [HAMBURG, 8002549],
]);
const RAW = "00000000-0000-4000-8000-000000000001";

const TABLE = new Timetable({
  feedVersionId: 1,
  feedVersion: "v1",
  timezone: "Europe/Berlin",
  trips: ["4711", "4712"].map(
    (number) =>
      ({
        tripKey: number,
        routeKey: "R",
        serviceKey: "S",
        operatorId: "op",
        trainNumber: number,
        categoryCode: "reg",
        stopPlaces: [KOELN, HAMBURG],
        stopPoints: ["p1", "p2"],
        stopSequences: Int32Array.of(0, 1),
        arrivals: Int32Array.of(36_000, 50_400),
        departures: Int32Array.of(36_000, 50_400),
      }) as unknown as StaticTrip,
  ),
  routes: new Map(),
  calendars: new Map([
    [
      "S",
      {
        weekdays: 127,
        startDate: DAY,
        endDate: DAY,
        added: new Set<string>(),
        removed: new Set<string>(),
      },
    ],
  ]),
  stopPoints: new Map(),
  stopPlaces: new Map(
    [...EVAS].map(([id, eva]) => [
      id,
      { name: id, eva, uic: null, lon: null, lat: null, countryCode: "DE", dhid: null },
    ]),
  ),
  delfiStopPoints: new Map(),
} as unknown as ConstructorParameters<typeof Timetable>[0]);
const instanceOf = (key: string) => TABLE.runsOn(DAY).get(key)?.instanceId ?? "";

function plan(eva: number, index: number, observedAt: string, event: string): StoredPayload {
  const body = `<timetable station="X"><s id="111-2610291000-${index}" eva="${eva}"><tl f="N" t="p" o="80" c="RE" n="4711"/>${event}</s></timetable>`;
  return {
    record: { source: `db-iris-plan-${eva}`, observedAt } as unknown as FetchRecord,
    payload: Buffer.from(body),
  };
}

async function platformsOf(...payloads: StoredPayload[]) {
  async function* stream() {
    yield* payloads;
  }
  return (await platformsFromPlans(stream(), new Matcher(TABLE))).platforms;
}

const KOELN_PLAN = plan(8000207, 1, "2026-10-29T06:00:00Z", `<dp pt="2610291000" pp="4"/>`);
const HAMBURG_PLAN = plan(8002549, 2, "2026-10-29T06:00:00Z", `<ar pt="2610291400" pp="12"/>`);

describe.skipIf(!available)("platform fill against a throwaway database", () => {
  const name = `gerlines_test_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, name);
  let admin: pg.Client;
  let db: Kysely<DB>;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: serverUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)} TEMPLATE template0`);
    await migrateUp({ databaseUrl, lockWaitMs: 10_000 });
    db = createDatabase({
      databaseUrl,
      applicationName: "gerlines-ingest-test",
      maxConnections: 2,
    });
    await new RecorderIndex(db).upsertSources(
      recorderSources({ otdChApiKey: null, sncbApiKey: null }).filter(
        (source) => source.id === "delfi-gtfs-rt",
      ),
    );
    await sql`ALTER TABLE stop_event DROP CONSTRAINT stop_event_raw_object_id_fkey,
              DROP CONSTRAINT stop_event_trip_instance_id_fkey`.execute(db);
    await sql`INSERT INTO stop_place (stop_place_id, name, name_source_id, dhid) VALUES
              (${KOELN}, 'Köln Hbf', 'delfi-gtfs-rt', 'de:05315:11201'),
              (${HAMBURG}, 'Hamburg Hbf', 'delfi-gtfs-rt', 'de:02000:10950')`.execute(db);
  });

  afterAll(async () => {
    await db?.destroy();
    await admin?.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
    await admin?.end();
  });

  async function stopEvent(key: string, index: number, platform: string | null): Promise<void> {
    const time = new Date(serviceInstant(DAY, index === 0 ? 36_000 : 50_400));
    await sql`INSERT INTO stop_event (service_date, trip_instance_id, stop_index, source_id, stop_place_id,
                scheduled_arrival, scheduled_departure, platform_scheduled, cancelled, additional,
                observed_at, raw_object_id)
              VALUES (${DAY}, ${instanceOf(key)}, ${index}, 'delfi-gtfs-rt', ${index === 0 ? KOELN : HAMBURG},
                ${time}, ${time}, ${platform}, false, false, ${time}, ${RAW})`.execute(db);
  }

  async function stored(): Promise<(string | null)[]> {
    const result = await sql<{ platform: string | null }>`
      SELECT platform_scheduled AS platform FROM stop_event
       ORDER BY (trip_instance_id = ${instanceOf("4712")}), stop_index`.execute(db);
    return result.rows.map((row) => row.platform);
  }

  beforeEach(async () => {
    await sql`DELETE FROM stop_event`.execute(db);
    await stopEvent("4711", 0, "85");
    await stopEvent("4711", 1, null);
    await stopEvent("4712", 0, "86");
    await stopEvent("4712", 1, null);
  });

  it("counts without writing by default", async () => {
    const platforms = await platformsOf(KOELN_PLAN, HAMBURG_PLAN);
    expect(await fillDay(db, platforms, DAY, false)).toEqual({
      day: DAY,
      candidates: 2,
      fillable: 2,
      fillableBySource: { "delfi-gtfs-rt": 2 },
      written: 0,
    });
    expect(await stored()).toEqual(["85", null, "86", null]);
  });

  it("fills a missing track and a stop number of the planned train alone, once", async () => {
    const platforms = await platformsOf(KOELN_PLAN, HAMBURG_PLAN);
    expect((await fillDay(db, platforms, DAY, true)).written).toBe(2);
    expect(await stored()).toEqual(["4", "12", "86", null]);
    expect(await fillDay(db, platforms, DAY, true)).toMatchObject({ fillable: 0, written: 0 });
  });

  it("keeps a track of the timetable and leaves out a plan recorded after the call", async () => {
    await sql`UPDATE stop_event SET platform_scheduled = '3' WHERE stop_index = 0`.execute(db);
    const late = plan(8002549, 2, "2026-10-29T13:30:00Z", `<ar pt="2610291400" pp="12"/>`);
    const platforms = await platformsOf(KOELN_PLAN, late);
    expect(await fillDay(db, platforms, DAY, true)).toMatchObject({ fillable: 0, written: 0 });
    expect(await stored()).toEqual(["3", null, "3", null]);
  });

  it("writes nothing of a day whose update fails", async () => {
    const platforms = await platformsOf(KOELN_PLAN, HAMBURG_PLAN);
    await sql`ALTER TABLE stop_event ADD CONSTRAINT no_twelve CHECK (platform_scheduled <> '12')`.execute(
      db,
    );
    try {
      await expect(fillDay(db, platforms, DAY, true)).rejects.toThrow(/no_twelve/);
      expect(await stored()).toEqual(["85", null, "86", null]);
    } finally {
      await sql`ALTER TABLE stop_event DROP CONSTRAINT no_twelve`.execute(db);
    }
  });
});

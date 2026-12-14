import { randomBytes } from "node:crypto";
import {
  createDatabase,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DatabaseSignalStore } from "../signals/store.ts";
import { MapDataService } from "./service.ts";
import { MapDataStore } from "./store.ts";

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
const CITY = "0b0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a11";
const DISTRICT = "5c0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a55";
const HIDDEN = "9f0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a99";

const SEED = `
INSERT INTO source (source_id, name, licence, attribution) VALUES
  ('test-feed', 'Test timetable', 'CC-BY-4.0', 'Test'),
  ('dwd-cap-warnings', 'DWD CAP', 'CC-BY-4.0', 'Quelle: Deutscher Wetterdienst'),
  ('dwd-cap-warnings-de', 'DWD CAP German', 'CC-BY-4.0', 'Quelle: Deutscher Wetterdienst'),
  ('dwd-warncells', 'DWD warn cells', 'CC-BY-4.0', 'Deutscher Wetterdienst'),
  ('dwd-cdc-observations', 'DWD observations', 'CC-BY-4.0', 'Deutscher Wetterdienst'),
  ('dwd-cdc-stations', 'DWD site lists', 'CC-BY-4.0', 'Deutscher Wetterdienst');
INSERT INTO ingest_run (source_id, job, app_version) SELECT source_id, 'poll', '0.0.0-test' FROM source;
INSERT INTO raw_object (source_id, ingest_run_id, object_key, sha256, bytes, content_type, fetched_at, http_status)
  SELECT source_id, ingest_run_id, source_id || '/a', repeat('a', 64), 1, 'application/octet-stream',
         '2026-11-12T20:57:04Z', 200 FROM ingest_run;
INSERT INTO feed_version (source_id, raw_object_id, published_on, sha256, category_codes, ingest_run_id)
  SELECT 'test-feed', raw_object_id, d::date, repeat(c, 64), '{reg}', ingest_run_id
    FROM raw_object, (VALUES ('2026-11-02', 'b'), ('2026-11-16', 'c')) v (d, c) WHERE source_id = 'test-feed';
INSERT INTO stop_place (stop_place_id, name, name_source_id, geom_source_id, eva, country_code, geom)
  VALUES ('${STATION}', 'Köln Hbf', 'test-feed', 'test-feed', 8000207, 'DE', ST_SetSRID(ST_MakePoint(6.9583, 50.9430), 4326));
INSERT INTO station_tier (feed_version_id, station_id, member_ids, name, geom, tier, rule_tier, rule_version,
  decided_by, decided_source_id, service_date, trains, long_distance)
SELECT feed_version_id, '${STATION}', ARRAY['${STATION}'::uuid], 'Köln Hbf', ST_SetSRID(ST_MakePoint(6.9583, 50.9430), 4326),
  1, 1, 'test-1', 'long_distance', 'test-feed', published_on + 3, 900, 300 FROM feed_version;
INSERT INTO area (area_kind, area_id, name, cell_type, land_code, ags, county_id, geom, geometry_credit, geometry_licence,
                  outline_drawable, source_id, release_date, source_sha256)
SELECT kind, id, name, 1, 'DE-NW', ags, county, ST_Multi(ST_MakeEnvelope(west, 50, west + 1, 51, 4326)), credit, licence,
       licence = 'DL-DE-BY-2.0', 'dwd-warncells', date '2026-11-12', repeat('e', 64)
  FROM (VALUES
    ('municipality', 705315101, 'Köln-Innenstadt', '05315000', '05315', 6, 'Stadt Köln', 'CC-BY-NC-SA-3.0'),
    ('municipality', 705315102, 'Köln-Porz', '05315000', '05315', 7, 'Stadt Köln', 'CC-BY-NC-SA-3.0'),
    ('municipality', 805362020, 'Stadt Hürth', '05362028', '05362', 8, 'BKG', 'DL-DE-BY-2.0')
  ) v (kind, id, name, ags, county, west, credit, licence)
UNION ALL
SELECT 'county', 105315000, 'Stadt Köln', 1, 'DE-NW', NULL, NULL, ST_Multi(ST_MakeEnvelope(6, 50, 8, 51, 4326)), 'BKG',
       'DL-DE-BY-2.0', true, 'dwd-warncells', date '2026-11-12', repeat('e', 64);
INSERT INTO weather_site (site_id, name, state_name, geom, height_m, source_id)
  VALUES (2667, 'Köln/Bonn', 'Nordrhein-Westfalen', ST_SetSRID(ST_MakePoint(7.1575, 50.8645), 4326), 92, 'dwd-cdc-stations');
INSERT INTO weather_obs_file (source_id, product, site_id, url, sha256, bytes, fetched_at, member, first_at, last_at,
  rows_in_file, missing_in_file, periods_listed, produced_at, producer)
  VALUES ('dwd-cdc-observations', 'temperature', 2667, 'https://opendata.dwd.de/t.zip', repeat('f', 64), 1,
         '2026-11-13T01:27:44Z', 'produkt_tu_stunde_20250511_20261111_02667.txt', '2025-05-11T00:00:00Z',
         '2026-11-11T23:00:00Z', 13200, 0, false, '2026-11-13T01:30:00Z', 'gerlines-weather.obs@1');
INSERT INTO weather_obs_hour (site_id, obs_hour, temperature_c, temperature_qn, temperature_file_id,
  temperature_produced_at, producer)
  SELECT 2667, '2026-11-12T12:00:00Z'::timestamptz + h * interval '1 hour', CASE WHEN h = 2 THEN 35 ELSE 9 + h END, 3,
         file_id, '2026-11-13T01:30:00Z', 'gerlines-weather.obs@1'
    FROM weather_obs_file, generate_series(0, 4) h;`;

function warning(id: string, display: string, variant: string, cells: string) {
  return `
INSERT INTO warning_version (warning_version_id, feed, source_id, message_id, variant, msg_type, status, sender,
  sent_at, onset_at, expires_at, event_code, event_groups, severity, urgency, certainty, police, display, licence,
  attribution, known_at, last_seen_at, first_raw_object_id, producer)
SELECT '${id}', 'dwd_cap', 'dwd-cap-warnings', '2.49.0.0.276.0.DWD.PVW.${variant}', '${variant}', 'Alert', 'Actual',
  'opendata@dwd.de', '2026-11-12T16:02:00Z', '2026-11-12T17:00:00Z', '2026-11-12T23:00:00Z', '51', '{WIND}', 'Moderate',
  'Immediate', 'Likely', false, '${display}', 'CC-BY-4.0', 'Quelle: Deutscher Wetterdienst', '2026-11-12T16:05:12Z',
  '2026-11-12T20:55:00Z', raw_object_id, 'signals.warnings@1'
  FROM raw_object WHERE source_id = 'dwd-cap-warnings';
INSERT INTO warning_text (warning_version_id, language, text_variant, source_id, event, headline, sender_name, police,
  known_at, last_seen_at, first_raw_object_id)
SELECT '${id}', 'de-DE', '${variant}', 'dwd-cap-warnings-de', 'WINDBÖEN', 'Amtliche WARNUNG vor WINDBÖEN', 'DWD', false,
  '2026-11-12T16:05:12Z', '2026-11-12T20:55:00Z', raw_object_id FROM raw_object WHERE source_id = 'dwd-cap-warnings';
INSERT INTO warning_area (warning_version_id, area_kind, area_id, altitude_ft, ceiling_ft)
  SELECT '${id}', 'municipality', cell, 0, 9842.5197 FROM unnest(ARRAY[${cells}]) cell;`;
}

const suite = reachable
  ? "the map data reads against a throwaway database"
  : `map data reads (skipped: no database at ${redactDatabaseUrl(serverUrl)})`;

describe.skipIf(!reachable)(suite, () => {
  const prefix = process.env.GERLINES_TEST_DB_PREFIX ?? "gerlines_test";
  const databaseName = `${prefix}_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, databaseName);
  let admin: ReturnType<typeof createDatabase> | undefined;
  let db: ReturnType<typeof createDatabase> | undefined;
  let service: MapDataService;

  beforeAll(async () => {
    admin = createDatabase({ databaseUrl: serverUrl, applicationName: "gerlines-api-test" });
    await sql.raw(`CREATE DATABASE "${databaseName}" TEMPLATE template0`).execute(admin);
    await migrateUp({ databaseUrl, lockWaitMs: 1000 });
    db = createDatabase({ databaseUrl, applicationName: "gerlines-api-test" });
    await sql.raw(SEED).execute(db);
    const statements = [
      warning(CITY, "show", "0123456789abcdef", "705315101, 705315102, 805362020"),
      warning(DISTRICT, "show", "1123456789abcdef", "705315101"),
      warning(HIDDEN, "model_only", "2123456789abcdef", "805362020"),
    ];
    for (const statement of statements) await sql.raw(statement).execute(db);
    service = new MapDataService(new MapDataStore(db), new DatabaseSignalStore(db));
  });

  afterAll(async () => {
    await db?.destroy();
    if (admin) {
      await sql.raw(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`).execute(admin);
      await admin.destroy();
    }
  });

  it("takes the tiers of the newest timetable published by the instant", async () => {
    const before = await service.stations(1, new Date("2026-11-12T18:00:00Z"));
    const after = await service.stations(1, new Date("2026-11-17T18:00:00Z"));
    const early = await service.stations(1, new Date("2026-10-01T18:00:00Z"));
    expect(before?.serviceDate).toBe("2026-11-05");
    expect(after?.serviceDate).toBe("2026-11-19");
    expect(early?.serviceDate).toBe("2026-11-05");
    expect(before?.stations[0]?.slice(1)).toEqual(["Köln Hbf", 6.9583, 50.943, 4, 900]);
  });

  it("draws a city warned in every district by its county outline and merges its neighbour", async () => {
    const { warnings, levels } = await service.warnings(new Date("2026-11-12T20:00:00Z"));
    expect(warnings.map((held) => held.id).sort()).toEqual([CITY, DISTRICT].sort());
    const city = warnings.find((held) => held.id === CITY);
    expect(city).toMatchObject({ level: 2, fromHeightM: null, toHeightM: null });
    const points = city?.area?.coordinates.flat(2) ?? [];
    expect(city?.area?.coordinates).toHaveLength(1);
    expect(Math.min(...points.map(([lon]) => lon))).toBe(6);
    expect(Math.max(...points.map(([lon]) => lon))).toBe(9);
    expect(levels).toHaveLength(1);
  });

  it("never draws a single district whose outline may not be drawn", async () => {
    const { warnings } = await service.warnings(new Date("2026-11-12T20:00:00Z"));
    expect(warnings.find((held) => held.id === DISTRICT)?.area).toBeNull();
  });

  it("holds no warning outside its time", async () => {
    const { warnings, levels } = await service.warnings(new Date("2026-11-12T23:30:00Z"));
    expect([warnings, levels]).toEqual([[], []]);
  });

  it("gives the newest hour at or before the instant and leaves out a value far off both neighbours", async () => {
    const steady = await service.weather(new Date("2026-11-12T13:40:00Z"));
    expect(steady.hour).toBe("2026-11-12T13:00:00.000Z");
    expect(steady.sites[0]?.slice(5)).toEqual([10, null, null]);
    expect((await service.weather(new Date("2026-11-12T14:10:00Z"))).sites).toHaveLength(1);
    expect((await service.weather(new Date("2026-11-12T14:10:00Z"))).sites[0]?.[5]).toBeNull();
    expect((await service.weather(new Date("2026-11-13T14:00:00Z"))).hour).toBeNull();
  });
});

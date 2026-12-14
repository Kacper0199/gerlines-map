import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  createDatabase,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import {
  AreaWarnings,
  StationFacilities,
  StationForecast,
  StationNotices,
  StationWarnings,
  StationWeather,
  TrainNotices,
} from "@gerlines/schema/signals";
import { Hono } from "hono";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseMosmix } from "../weather/mosmix.ts";
import { registerWeatherRoutes } from "../weather/routes.ts";
import { stationWeather } from "../weather/service.ts";
import { signalsDatabaseOptions } from "./config.ts";
import { signalTables } from "./freshness.ts";
import { registerSignalRoutes } from "./routes.ts";
import { SignalsService } from "./service.ts";
import { DatabaseSignalStore } from "./store.ts";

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
const suiteName = reachable
  ? "signal and weather routes against a throwaway database"
  : `signal routes (skipped: no database at ${redactDatabaseUrl(serverUrl)})`;

const STATION = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const TRIP = "7d8c0f5e-1c2b-5a3d-9e4f-0a1b2c3d4e5f";
const SHOWN = "0b0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a11";
const MODEL_ONLY = "9f0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a99";
const HIGH = "5c0f7a0e-3f0a-5a54-9c1e-8f3f5c0e9a55";
const CELL = 805315000;
const NEUTRAL_KEY = "a".repeat(64);
const AT = "2026-11-12T21:00:00Z";

const SEED = `
INSERT INTO source (source_id, name, licence, attribution) VALUES
  ('test-feed', 'Test timetable', 'CC-BY-4.0', 'Test'),
  ('dwd-cap-warnings', 'DWD CAP', 'CC-BY-4.0', 'Quelle: Deutscher Wetterdienst'),
  ('dwd-cap-warnings-de', 'DWD CAP German', 'CC-BY-4.0', 'Quelle: Deutscher Wetterdienst'),
  ('dwd-warncells', 'DWD warn cells', 'CC-BY-4.0', 'Deutscher Wetterdienst'),
  ('strecken-info', 'strecken.info', 'NOASSERTION', 'DB InfraGO'),
  ('db-iris', 'DB Timetables', 'CC-BY-4.0', 'Deutsche Bahn AG'),
  ('db-iris-fchg-8000207', 'DB Timetables changes, Köln Hbf', 'CC-BY-4.0', 'Deutsche Bahn AG'),
  ('db-fasta-facilities', 'DB FaSta', 'CC-BY-4.0', 'Deutsche Bahn AG'),
  ('dwd-cdc-observations', 'DWD observations', 'CC-BY-4.0', 'Deutscher Wetterdienst'),
  ('dwd-cdc-stations', 'DWD site lists', 'CC-BY-4.0', 'Deutscher Wetterdienst');
INSERT INTO ingest_run (source_id, job, app_version) SELECT source_id, 'poll', '0.0.0-test' FROM source;
INSERT INTO raw_object (source_id, ingest_run_id, object_key, sha256, bytes, content_type, fetched_at, http_status)
  SELECT source_id, ingest_run_id, source_id || '/a', repeat('a', 64), 1, 'application/octet-stream',
         '2026-11-12T20:57:04Z', 200 FROM ingest_run;
INSERT INTO feed_version (source_id, raw_object_id, published_on, sha256, category_codes, ingest_run_id)
  SELECT 'test-feed', raw_object_id, '2026-10-19', repeat('c', 64), '{reg}', ingest_run_id FROM raw_object
   WHERE source_id = 'test-feed';
INSERT INTO stop_place (stop_place_id, name, name_source_id, geom_source_id, eva, country_code, geom)
  VALUES ('${STATION}', 'Köln Hbf', 'test-feed', 'test-feed', 8000207, 'DE', ST_SetSRID(ST_MakePoint(6.9583, 50.9430), 4326));
INSERT INTO stop_place_height (feed_version_id, stop_place_id, height_m, elevation_source, elevation_sha256)
  SELECT feed_version_id, '${STATION}', 53, 'test', repeat('d', 64) FROM feed_version;
INSERT INTO area (area_kind, area_id, name, cell_type, land_code, ags, geom, geometry_credit, geometry_licence,
                  outline_drawable, source_id, release_date, source_sha256)
  VALUES ('municipality', ${CELL}, 'Stadt Köln', 1, 'DE-NW', '05315000',
          ST_Multi(ST_MakeEnvelope(6.77, 50.83, 7.16, 51.08, 4326)), '© GeoBasis-DE / BKG 2021 (Daten modifiziert)',
          'DL-DE-BY-2.0', true, 'dwd-warncells', '2026-11-12', repeat('e', 64));
INSERT INTO area_place (feed_version_id, stop_place_id, area_kind, area_id, relation, cells_covering, distance_m, border_m)
  SELECT feed_version_id, '${STATION}', 'municipality', ${CELL}, 'inside', 1, 0, 1200 FROM feed_version;
`;

function warning(id: string, display: string, altitudeFt: number, variant: string) {
  return `
INSERT INTO warning_version (warning_version_id, feed, source_id, message_id, variant, msg_type, status, sender,
  sent_at, onset_at, expires_at, event_code, event_groups, severity, urgency, certainty, police, display, licence,
  attribution, known_at, last_seen_at, first_raw_object_id, producer)
SELECT '${id}', 'dwd_cap', 'dwd-cap-warnings', '2.49.0.0.276.0.DWD.PVW.${variant}', '${variant}', 'Alert', 'Actual',
  'opendata@dwd.de', '2026-11-12T16:02:00Z', '2026-11-12T17:00:00Z', '2026-11-12T23:00:00Z', '51', '{WIND}', 'Minor',
  'Immediate', 'Likely', false, '${display}', 'CC-BY-4.0', 'Quelle: Deutscher Wetterdienst', '2026-11-12T16:05:12Z',
  '2026-11-12T20:55:00Z', raw_object_id, 'signals.warnings@1'
  FROM raw_object WHERE source_id = 'dwd-cap-warnings';
INSERT INTO warning_text (warning_version_id, language, text_variant, source_id, event, headline, description,
  sender_name, police, known_at, last_seen_at, first_raw_object_id)
SELECT '${id}', 'de-DE', '${variant}', 'dwd-cap-warnings-de', 'WINDBÖEN', 'Amtliche WARNUNG vor WINDBÖEN (${display})',
  'Es treten Windböen mit Geschwindigkeiten um 55 km/h auf.', 'DWD / Nationales Warnzentrum Offenbach', false,
  '2026-11-12T16:05:12Z', '2026-11-12T20:55:00Z', raw_object_id FROM raw_object WHERE source_id = 'dwd-cap-warnings';
INSERT INTO warning_area (warning_version_id, area_kind, area_id, altitude_ft, ceiling_ft)
  VALUES ('${id}', 'municipality', ${CELL}, ${altitudeFt}, 9842.5197);`;
}

function notice(key: string, columns: string, values: string, source = "db-iris") {
  return `
INSERT INTO train_notice (service_date, source_id, stop_key, notice_key, station_eva, eva, train_category, train_number,
  scheduled_at, first_observed_at, last_observed_at, first_raw_object_id, producer, kind, cause_code ${columns})
SELECT '2026-11-12', '${source}', '-1-2611122100-4', '${key}', 8000207, 8000207, 'RE', '991250',
  '2026-11-12T21:12:00Z', '2026-11-12T20:41:00Z', '2026-11-12T20:57:00Z', raw_object_id, 'signals.iris@1' ${values}
  FROM raw_object WHERE source_id = 'db-iris';`;
}

const NOTICES = [
  notice(
    "r1",
    ", code, trip_instance_id, stop_index",
    `, 'delay_cause', 'operational.crew', 4, '${TRIP}', 4`,
  ),
  notice(
    NEUTRAL_KEY,
    ", trip_instance_id, stop_index",
    `, 'neutral', 'external.emergency', '${TRIP}', 4`,
  ),
  notice("hidden-notice", ", code", ", 'delay_cause', 'operational.crew', 4", "strecken-info"),
  `INSERT INTO signal_payload (raw_object_id, source_id, observed_at, processed_at, producer, counts)
     SELECT raw_object_id, source_id, '2026-11-12T20:57:04Z', '2026-11-13T04:40:00Z', 'signals.iris@1', '{}'
       FROM raw_object WHERE source_id = 'db-iris-fchg-8000207';`,
  `INSERT INTO notice_link (service_date, source_id, stop_key, outcome, trip_instance_id, stop_index, method,
     decided_by, competitors, reason, known_at, producer, linked_at)
   VALUES ('2026-11-12', 'db-iris', '-1-2611122100-4', 'linked', '${TRIP}', 4, 'train_number', 'only_candidate', 0,
     NULL, '2026-11-12T20:50:00Z', 'signals-link@1', '2026-11-15T01:00:00Z');
   INSERT INTO notice_link_reach (service_date, source_id, train_class, notices, by_train_number, by_stops_and_times,
     contested, unplaced, unmatched, not_read, producer, computed_at)
   VALUES ('2026-11-12', 'db-iris', 'none', 1, 1, 0, 0, 0, 0, 0, 'signals-link@1', '2026-11-15T01:00:00Z');`,
].join("\n");

const LIFTS = `
INSERT INTO station_tier (feed_version_id, station_id, member_ids, name, geom, tier, rule_tier, rule_version,
  decided_by, decided_source_id, service_date, trains, long_distance, stada_number, stada_match, stada_sha256, eva)
SELECT feed_version_id, '${STATION}', ARRAY['${STATION}'::uuid], 'Köln Hbf', ST_SetSRID(ST_MakePoint(6.9583, 50.9430), 4326),
  1, 1, 'test-1', 'long_distance', 'test-feed', '2026-11-12', 900, 300, 3320, 'eva', repeat('9', 64), 8000207 FROM feed_version;
INSERT INTO facility_state (equipment_number, observed_at, source_id, station_number, type, state, state_explanation,
  previous_state, raw_object_id, producer)
SELECT 10015811, t, 'db-fasta-facilities', 3320, 'ELEVATOR', s, e, p, raw_object_id, 'signals.fasta@1'
  FROM raw_object, (VALUES (timestamptz '2026-11-12T03:00:00Z', 'ACTIVE', NULL, NULL),
                           ('2026-11-12T09:07:30Z', 'INACTIVE', 'under maintenance', 'ACTIVE'),
                           ('2026-11-12T22:00:00Z', 'ACTIVE', NULL, 'INACTIVE')) v (t, s, e, p)
 WHERE source_id = 'db-fasta-facilities';
INSERT INTO facility_state (equipment_number, observed_at, source_id, station_number, type, state, raw_object_id, producer)
SELECT 1, '2026-11-12T03:00:00Z', 'strecken-info', 3320, 'ESCALATOR', 'INACTIVE', raw_object_id, 'signals.fasta@1'
  FROM raw_object WHERE source_id = 'strecken-info';`;

const WEATHER = `
INSERT INTO weather_site (site_id, name, state_name, geom, height_m, source_id)
  VALUES (2667, 'Köln/Bonn', 'Nordrhein-Westfalen', ST_SetSRID(ST_MakePoint(7.1575, 50.8645), 4326), 92, 'dwd-cdc-stations');
INSERT INTO weather_site_product (site_id, parameter_group, resolution, first_date, last_date, released, active,
  release_date, source_url, source_sha256)
  SELECT 2667, g, 'hourly', '2000-01-01', '2026-11-11', true, true, '2026-11-12', 'https://opendata.dwd.de/', repeat('b', 64)
    FROM unnest(ARRAY['temperature', 'precipitation', 'gust']) g;
INSERT INTO stop_place_weather_site (feed_version_id, stop_place_id, parameter_group, resolution, site_id, distance_m,
  nearest_site_id, limit_m, height_diff_m)
  SELECT feed_version_id, '${STATION}', g, 'hourly', 2667, 16487.3, 2667, 40000, 39 FROM feed_version,
         unnest(ARRAY['temperature', 'precipitation', 'gust']) g;
INSERT INTO weather_obs_file (source_id, product, site_id, url, sha256, bytes, fetched_at, member, first_at, last_at,
  rows_in_file, missing_in_file, periods_listed, produced_at, producer)
  SELECT 'dwd-cdc-observations', p, 2667, 'https://opendata.dwd.de/' || p || '.zip', repeat('f', 64), 1,
         '2026-11-13T01:27:44Z', 'produkt_' || p || '_stunde_20250511_20261111_02667.txt', '2025-05-11T00:00:00Z',
         '2026-11-11T23:00:00Z', 13200, 0, false, '2026-11-13T01:30:00Z', 'gerlines-weather.obs@1'
    FROM unnest(ARRAY['temperature', 'gust']) p;
INSERT INTO weather_obs_hour (site_id, obs_hour, temperature_c, temperature_qn, temperature_file_id,
  temperature_produced_at, gust_m_s, gust_qn, gust_file_id, gust_produced_at, producer)
  SELECT 2667, '2026-11-10T12:00:00Z'::timestamptz + h * interval '1 hour', 9.7 + h * 0.1, 3,
         (SELECT file_id FROM weather_obs_file WHERE product = 'temperature'), '2026-11-13T01:30:00Z',
         CASE WHEN h = 0 THEN 84 ELSE 5 + abs(h) * 0.3 END, 3,
         (SELECT file_id FROM weather_obs_file WHERE product = 'gust'), '2026-11-13T01:30:00Z', 'gerlines-weather.obs@1'
    FROM generate_series(-4, 4) h;`;

describe.skipIf(!reachable)(suiteName, () => {
  const databaseName = `gerlines_test_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, databaseName);
  let admin: ReturnType<typeof createDatabase> | undefined;
  let app: Hono;
  let store: DatabaseSignalStore;
  let destroy: (() => Promise<void>) | undefined;

  const get = async (path: string) => {
    const response = await app.request(path);
    return { status: response.status, text: await response.text() };
  };

  beforeAll(async () => {
    admin = createDatabase({ databaseUrl: serverUrl, applicationName: "gerlines-api-test" });
    await sql.raw(`CREATE DATABASE "${databaseName}" TEMPLATE template0`).execute(admin);
    await migrateUp({ databaseUrl, lockWaitMs: 1000 });
    const seeder = createDatabase({ databaseUrl, applicationName: "gerlines-api-test" });
    const seed = { query: (text: string) => sql.raw(text).execute(seeder) };
    try {
      await seed.query(SEED);
      await seed.query(warning(SHOWN, "show", 0, "0123456789abcdef"));
      await seed.query(warning(MODEL_ONLY, "model_only", 0, "1123456789abcdef"));
      await seed.query(warning(HIGH, "show", 2624.67192, "2123456789abcdef"));
      await seed.query(
        `INSERT INTO area (area_kind, area_id, name, cell_type, land_code, ags, geom, geometry_credit, geometry_licence,
           outline_drawable, source_id, release_date, source_sha256)
         VALUES ('municipality', 805316000, 'Stadt Leverkusen', 1, 'DE-NW', '05316000',
                 ST_Multi(ST_MakeEnvelope(6.9, 51.0, 7.1, 51.1, 4326)), '© GeoBasis-DE / BKG 2021 (Daten modifiziert)',
                 'DL-DE-BY-2.0', true, 'dwd-warncells', '2026-11-12', repeat('e', 64));
         INSERT INTO warning_area (warning_version_id, area_kind, area_id, altitude_ft, ceiling_ft)
         VALUES ('${MODEL_ONLY}', 'municipality', 805316000, 0, 9842.5197);`,
      );
      await seed.query(NOTICES);
      await seed.query(
        `INSERT INTO trip_instance (trip_instance_id, service_date, train_number, category_code, origin_stop_place_id,
           origin_departure, is_added, first_source_id, first_observed_at, first_raw_object_id)
         SELECT '${TRIP}', '2026-11-12', '991250', 'reg', '${STATION}', '2026-11-12T20:00:00Z', true, 'db-iris',
                '2026-11-12T20:00:00Z', raw_object_id FROM raw_object WHERE source_id = 'db-iris'`,
      );
      await seed.query(LIFTS);
      await seed.query(WEATHER);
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
    store = new DatabaseSignalStore(db);
    const service = new SignalsService(store, () => Date.parse(AT));
    app = new Hono();
    const deps = { service, logger: { error: () => undefined }, now: () => Date.parse(AT) };
    registerSignalRoutes(app, deps);
    const forecast = parseMosmix(
      readFileSync(
        new URL("../../test/fixtures/mosmix-l-K2221-trimmed.kml", import.meta.url),
      ).toString("latin1"),
    );
    registerWeatherRoutes(app, {
      ...deps,
      mosmix: { read: async () => ({ status: "forecast", forecast, fetchedAt: Date.parse(AT) }) },
    });
  });

  it("places the station's forecast point by its stored position and ground height", async () => {
    const { status, text } = await get(`/api/v1/stations/${STATION}/weather/forecast?hours=2`);
    expect(status).toBe(200);
    const body = StationForecast.parse(JSON.parse(text));
    expect(body.station.name).toBe("Köln Hbf");
    expect(body.point).toMatchObject({ id: "K2221", role: "band", heightDifferenceM: -8 });
    expect(body.run?.issuedAt).toBe("2026-11-17T21:00:00.000Z");
    expect(await store.stationPlace(STATION)).toEqual({ lat: 50.943, lon: 6.9583, height_m: 53 });
    expect(await store.stationPlace("11111111-2222-4333-8444-555555555555")).toBeNull();
  });

  afterAll(async () => {
    await destroy?.();
    if (admin) {
      await sql.raw(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`).execute(admin);
      await admin.destroy();
    }
  });

  it("serves the warning in force at the station through its cell and height, never the model-only one", async () => {
    const { status, text } = await get(`/api/v1/stations/${STATION}/warnings?at=${AT}`);
    expect(status).toBe(200);
    const body = StationWarnings.parse(JSON.parse(text));
    expect(body.warnings.map((row) => row.id)).toEqual([SHOWN]);
    expect(body.outsideHeight).toBe(1);
    expect(body.warnings[0]).toMatchObject({
      relation: "inside",
      heightRule: "no_limit",
      sourceLine: "Quelle: Deutscher Wetterdienst",
      texts: [{ headline: "Amtliche WARNUNG vor WINDBÖEN (show)" }],
    });
    expect(text).not.toContain(MODEL_ONLY);
    expect(text).not.toContain("(model_only)");
    const before = StationWarnings.parse(
      JSON.parse((await get(`/api/v1/stations/${STATION}/warnings?at=2026-11-12T16:00:00Z`)).text),
    );
    expect(before.warnings).toEqual([]);
  });

  it("serves areas with their warnings, with geometry only when asked", async () => {
    const plain = AreaWarnings.parse(
      JSON.parse((await get(`/api/v1/warnings?land=DE-NW&at=${AT}`)).text),
    );
    expect(plain.areas).toEqual([
      expect.objectContaining({ id: CELL, warningIds: [HIGH, SHOWN].sort(), geometry: null }),
    ]);
    expect(plain.size).toEqual({ areas: 1, warnings: 2, total: 1, truncated: false });
    const drawn = AreaWarnings.parse(
      JSON.parse(
        (await get(`/api/v1/warnings?bbox=6.5,50.5,7.5,51.5&geometry=true&at=${AT}`)).text,
      ),
    );
    expect(drawn.areas[0]?.geometry).toMatchObject({ type: "MultiPolygon" });
    expect(drawn.areas[0]?.geometryCredit).toBe("© GeoBasis-DE / BKG 2021 (Daten modifiziert)");
    expect(JSON.stringify(drawn)).not.toContain(MODEL_ONLY);
  });

  it("serves a station's notices with the neutral one as its class only, from the next quarter hour", async () => {
    const early = StationNotices.parse(
      JSON.parse((await get(`/api/v1/stations/${STATION}/notices?at=2026-11-12T20:44:00Z`)).text),
    );
    expect(early.notices.map((row) => row.neutral)).toEqual([false]);
    const { text } = await get(`/api/v1/stations/${STATION}/notices?at=${AT}`);
    const body = StationNotices.parse(JSON.parse(text));
    expect(body.notices.map((row) => row.neutral)).toEqual([false, true]);
    expect(body.notices[1]).toEqual({
      neutral: true,
      causeCode: "external.emergency",
      eva: 8000207,
      train: { category: "RE", number: "991250", line: null },
      scheduledAt: "2026-11-12T21:12:00.000Z",
      sourceId: "db-iris",
    });
    expect(text).not.toContain(NEUTRAL_KEY);
    expect(text).not.toContain("hidden-notice");
    expect(body.coverage).toMatchObject({ filledBy: "replay", live: false, covered: true });
    const train = TrainNotices.parse(
      JSON.parse((await get(`/api/v1/trains/${TRIP}/notices?at=${AT}`)).text),
    );
    expect(train.notices.map((row) => row.neutral)).toEqual([false, true]);
    expect(train.notices[0]).toMatchObject({
      tripInstanceId: TRIP,
      stopIndex: 4,
      linkMethod: "train_number",
    });
    expect(train.coverage.reason).toBeNull();
    expect(train.reach).toEqual({
      serviceDate: "2026-11-12",
      computedAt: "2026-11-15T01:00:00.000Z",
      classes: [
        {
          trainClass: "none",
          notices: 1,
          byTrainNumber: 1,
          byStopsAndTimes: 0,
          contested: 0,
          unplaced: 0,
          unmatched: 0,
          notRead: 0,
        },
      ],
    });
    expect(body.notices[0]).toMatchObject({ tripInstanceId: TRIP, linkMethod: "train_number" });
  });

  it("serves a link only from the quarter hour after it was known", async () => {
    const before = "2026-11-12T20:59:59Z";
    const train = TrainNotices.parse(
      JSON.parse((await get(`/api/v1/trains/${TRIP}/notices?at=${before}`)).text),
    );
    expect(train.notices).toEqual([]);
    const station = StationNotices.parse(
      JSON.parse((await get(`/api/v1/stations/${STATION}/notices?at=${before}`)).text),
    );
    expect(station.notices[0]).toMatchObject({
      neutral: false,
      tripInstanceId: null,
      stopIndex: null,
      linkMethod: null,
    });
    const known = TrainNotices.parse(
      JSON.parse((await get(`/api/v1/trains/${TRIP}/notices?at=2026-11-12T21:00:00Z`)).text),
    );
    expect(known.notices.map((row) => row.neutral)).toEqual([false, true]);
  });

  it("serves each lift's state at the instant, never a model-only source's", async () => {
    const body = StationFacilities.parse(
      JSON.parse((await get(`/api/v1/stations/${STATION}/facilities?at=${AT}`)).text),
    );
    expect(body.station.stadaNumber).toBe(3320);
    expect(body.facilities).toEqual([
      expect.objectContaining({
        equipment: 10015811,
        state: "INACTIVE",
        explanation: "under maintenance",
        since: "2026-11-12T09:07:30.000Z",
      }),
    ]);
  });

  it("serves the hour's weather through migration 0104, a suspect gust without its number", async () => {
    const body = StationWeather.parse(
      JSON.parse(
        (
          await get(
            `/api/v1/stations/${STATION}/weather?hour=2026-11-10T12:00:00Z&at=2026-11-13T12:00:00Z`,
          )
        ).text,
      ),
    );
    expect(body.values.map((value) => [value.parameter, value.status, value.value])).toEqual([
      ["temperature_c", "value", expect.closeTo(9.7, 1)],
      ["precipitation_mm", "no_file", null],
      ["gust_m_s", "suspect", null],
      ["snow_depth_cm", "no_file", null],
    ]);
    const early = StationWeather.parse(
      JSON.parse(
        (
          await get(
            `/api/v1/stations/${STATION}/weather?hour=2026-11-10T12:00:00Z&at=2026-11-12T00:00:00Z`,
          )
        ).text,
      ),
    );
    expect(early.values[0]?.status).toBe("produced_later");
    const held = await stationWeather(
      store,
      STATION,
      new Date("2026-11-10T12:00:00Z"),
      new Date("2026-11-10T12:05:00Z"),
      null,
    );
    expect(held?.values[0]).toMatchObject({ status: "value", availableAt: null });
  });

  it("serves nothing known after the instant, one second either side of each change", async () => {
    const warningIds = async (at: string) =>
      StationWarnings.parse(
        JSON.parse((await get(`/api/v1/stations/${STATION}/warnings?at=${at}`)).text),
      ).warnings.map((row) => row.id);
    expect(await warningIds("2026-11-12T16:05:11Z")).toEqual([]);
    expect(await warningIds("2026-11-12T17:00:00Z")).toEqual([SHOWN]);
    expect(await warningIds("2026-11-12T22:59:59Z")).toEqual([SHOWN]);
    expect(await warningIds("2026-11-12T23:00:00Z")).toEqual([]);
    const areaIds = async (at: string) =>
      AreaWarnings.parse(
        JSON.parse((await get(`/api/v1/warnings?land=DE-NW&at=${at}`)).text),
      ).areas.flatMap((row) => row.warningIds);
    expect(await areaIds("2026-11-12T16:05:11Z")).toEqual([]);
    expect(await areaIds("2026-11-12T22:59:59Z")).toEqual([HIGH, SHOWN].sort());
    expect(await areaIds("2026-11-12T23:00:00Z")).toEqual([]);
    const lift = async (at: string) =>
      StationFacilities.parse(
        JSON.parse((await get(`/api/v1/stations/${STATION}/facilities?at=${at}`)).text),
      ).facilities.map((row) => [row.state, row.since]);
    expect(await lift("2026-11-12T09:07:29Z")).toEqual([["ACTIVE", "2026-11-12T03:00:00.000Z"]]);
    expect(await lift("2026-11-12T09:07:30Z")).toEqual([["INACTIVE", "2026-11-12T09:07:30.000Z"]]);
    expect(await lift("2026-11-12T21:59:59Z")).toEqual([["INACTIVE", "2026-11-12T09:07:30.000Z"]]);
    expect(await lift("2026-11-12T22:00:00Z")).toEqual([["ACTIVE", "2026-11-12T22:00:00.000Z"]]);
    const weather = async (at: string) =>
      StationWeather.parse(
        JSON.parse(
          (await get(`/api/v1/stations/${STATION}/weather?hour=2026-11-10T12:00:00Z&at=${at}`))
            .text,
        ),
      ).values[0];
    expect(await weather("2026-11-13T01:29:59Z")).toMatchObject({
      status: "produced_later",
      value: null,
      availableAt: null,
    });
    expect(await weather("2026-11-13T01:30:00Z")).toMatchObject({
      status: "value",
      availableAt: "2026-11-13T01:30:00.000Z",
    });
  });

  it("says per signal table when its newest row became known and that none is live", async () => {
    const tables = await signalTables(store, Date.parse(AT));
    expect(tables).toEqual([
      {
        table: "warning_version",
        newestKnownAt: "2026-11-12T16:05:12.000Z",
        filledBy: "replay",
        live: false,
      },
      {
        table: "train_notice",
        newestKnownAt: "2026-11-12T20:57:04.000Z",
        filledBy: "replay",
        live: false,
      },
      { table: "facility_state", newestKnownAt: null, filledBy: "replay", live: false },
      { table: "weather_obs_hour", newestKnownAt: null, filledBy: "files", live: false },
    ]);
  });
});

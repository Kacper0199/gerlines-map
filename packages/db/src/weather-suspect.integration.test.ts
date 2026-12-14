import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { redactDatabaseUrl, resolveDatabaseUrl, withDatabase } from "./config.ts";
import { probeDatabase } from "./probe.ts";
import { migrateUp } from "./runner.ts";

const serverUrl = resolveDatabaseUrl(process.env);
const required =
  process.env.GERLINES_DB_TESTS === "required" || ["1", "true"].includes(process.env.CI ?? "");
const reachable = await probeDatabase(serverUrl);
if (!reachable && required) {
  throw new Error(
    `database ${redactDatabaseUrl(serverUrl)} is not reachable and database tests are required`,
  );
}
const suiteName = reachable
  ? "weather suspect rule (0104) on real DWD cuts"
  : `weather suspect rule (skipped: no database at ${redactDatabaseUrl(serverUrl)}, run pnpm infra:up)`;

interface Cuts {
  readonly sites: { site: number; name: string; height: number }[];
  readonly files: {
    site: number;
    product: string;
    url: string;
    sha256: string;
    member: string;
    fetchedAt: string;
  }[];
  readonly hours: [
    number,
    string,
    number | null,
    number | null,
    number | null,
    number | null,
    number | null,
    number | null,
  ][];
  readonly snowDays: [number, string, number | null, number | null][];
  readonly snowPeriods: { product: string; first: string; last: string; fileLast: string }[];
}

const cuts = JSON.parse(
  await readFile(new URL("../test/fixtures/weather-suspect/cuts.json", import.meta.url), "utf8"),
) as Cuts;

const placeOf = (site: number) => `00000000-0000-5000-8000-${site.toString(16).padStart(12, "0")}`;
const stampOf = (stamp: string) =>
  `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)} ${stamp.slice(8, 10)}:00+00`;
const GROUPS: Record<string, string> = {
  temperature: "temperature",
  precipitation: "precipitation",
  gust: "gust",
  snow_depth: "precipitation",
};

type Run = <T extends object>(text: string, values?: unknown[]) => Promise<T[]>;
const LOADED_AT = "2026-11-13 02:00+00";

async function seedFeed(run: Run): Promise<number> {
  await run(
    `INSERT INTO source (source_id, name, licence, attribution) VALUES
       ('test-feed', 'Test timetable', 'CC-BY-4.0', 'Test'),
       ('dwd-cdc-observations', 'DWD observations', 'CC-BY-4.0', 'Deutscher Wetterdienst')`,
  );
  const [ingest] = await run<{ id: string }>(
    `INSERT INTO ingest_run (source_id, job, app_version) VALUES ('test-feed', 'poll', '0.0.0-test')
     RETURNING ingest_run_id AS id`,
  );
  const [raw] = await run<{ id: string }>(
    `INSERT INTO raw_object (source_id, ingest_run_id, object_key, sha256, bytes, content_type, fetched_at,
       http_status)
     VALUES ('test-feed', $1, 'inputs/feed.zip', repeat('a', 64), 1, 'application/zip', '2026-10-19', 200)
     RETURNING raw_object_id AS id`,
    [ingest?.id],
  );
  const [version] = await run<{ id: number }>(
    `INSERT INTO feed_version (source_id, raw_object_id, published_on, sha256, category_codes, ingest_run_id)
     VALUES ('test-feed', $1, '2026-10-19', repeat('c', 64), '{reg}', $2) RETURNING feed_version_id AS id`,
    [raw?.id, ingest?.id],
  );
  for (const site of cuts.sites) {
    await run(
      `INSERT INTO weather_site (site_id, name, state_name, geom, height_m, source_id)
       VALUES ($1, $2, 'Test', ST_SetSRID(ST_MakePoint(10, 50), 4326), $3, 'dwd-cdc-observations')`,
      [site.site, site.name, site.height],
    );
    await run(
      `INSERT INTO stop_place (stop_place_id, name, name_source_id) VALUES ($1, $2, 'test-feed')`,
      [placeOf(site.site), `Place of ${site.name}`],
    );
  }
  return version?.id ?? 0;
}

async function seedFile(run: Run, feed: number, file: Cuts["files"][number]): Promise<number> {
  const group = GROUPS[file.product] ?? file.product;
  await run(
    `INSERT INTO weather_site_product (site_id, parameter_group, resolution, first_date, last_date, released,
       active, release_date, source_url, source_sha256)
     VALUES ($1, $2, 'hourly', '2000-01-01', '2026-11-11', true, true, '2026-11-12', 'https://opendata.dwd.de/',
             repeat('b', 64))
     ON CONFLICT DO NOTHING`,
    [file.site, group],
  );
  await run(
    `INSERT INTO stop_place_weather_site (feed_version_id, stop_place_id, parameter_group, resolution, site_id,
       distance_m, nearest_site_id, limit_m, height_diff_m)
     VALUES ($1, $2, $3, 'hourly', $4, 1000, $4, 40000, 0)
     ON CONFLICT DO NOTHING`,
    [feed, placeOf(file.site), group, file.site],
  );
  const listed = cuts.snowPeriods.find(
    (period) => period.product === file.product && file.site === 522,
  );
  const fileLast =
    listed?.fileLast ??
    (file.product === "snow_depth" ? "2026-11-11 06:00+00" : "2026-11-11 23:00+00");
  const [inserted] = await run<{ id: number }>(
    `INSERT INTO weather_obs_file (source_id, product, site_id, url, sha256, bytes, fetched_at, member, first_at,
       last_at, rows_in_file, missing_in_file, periods_listed, produced_at, producer)
     VALUES ('dwd-cdc-observations', $1, $2, $3, $4, 1, $5, $6, '2025-05-11 00:00+00', $7, 13200, 0, $8,
             $5::timestamptz + interval '1 hour', 'gerlines-weather.obs@1')
     RETURNING file_id AS id`,
    [
      file.product,
      file.site,
      file.url,
      file.sha256,
      file.fetchedAt,
      file.member,
      fileLast,
      !!listed,
    ],
  );
  if (listed) {
    await run(
      `INSERT INTO weather_obs_period (file_id, first_date, last_date) VALUES ($1, $2, $3)`,
      [inserted?.id, listed.first, listed.last],
    );
  }
  return inserted?.id ?? 0;
}

async function seedValues(run: Run, fileIds: ReadonlyMap<string, number>): Promise<void> {
  for (const [site, stamp, t, tq, r, rq, g, gq] of cuts.hours) {
    const of = (product: string) => fileIds.get(`${site}|${product}`) ?? null;
    const [tf, rf, gf] = [of("temperature"), of("precipitation"), of("gust")];
    await run(
      `INSERT INTO weather_obs_hour (site_id, obs_hour, temperature_c, temperature_qn, temperature_file_id,
         temperature_produced_at, precipitation_mm, precipitation_qn, precipitation_file_id,
         precipitation_produced_at, gust_m_s, gust_qn, gust_file_id, gust_produced_at, producer)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $5::int IS NULL THEN NULL ELSE $12::timestamptz END,
               $6, $7, $8, CASE WHEN $8::int IS NULL THEN NULL ELSE $12::timestamptz END,
               $9, $10, $11, CASE WHEN $11::int IS NULL THEN NULL ELSE $12::timestamptz END,
               'gerlines-weather.obs@1')`,
      [
        site,
        stampOf(stamp),
        tf === null ? null : t,
        tf === null ? null : tq,
        tf,
        rf === null ? null : r,
        rf === null ? null : rq,
        rf,
        gf === null ? null : g,
        gf === null ? null : gq,
        gf,
        LOADED_AT,
      ],
    );
  }
  for (const [site, day, depth, quality] of cuts.snowDays) {
    await run(
      `INSERT INTO weather_obs_day (site_id, obs_date, snow_depth_cm, snow_depth_qn, snow_depth_file_id,
         snow_depth_produced_at, producer)
       VALUES ($1, $2, $3, $4, $5, $6, 'gerlines-weather.obs@1')`,
      [site, day, depth, quality, fileIds.get(`${site}|snow_depth`), LOADED_AT],
    );
  }
}

describe.skipIf(!reachable)(suiteName, () => {
  const databaseName = `gerlines_test_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, databaseName);
  let admin: pg.Client | undefined;
  let client: pg.Client;
  let feed = 0;

  const rows: Run = async <T extends object>(text: string, values: unknown[] = []) =>
    (await client.query<T & pg.QueryResultRow>(text, values)).rows;

  const read = async (site: number, hour: string, parameter: string, asOf?: string) => {
    const [row] = await rows<{ status: string; value: number | null }>(
      `SELECT status, value FROM weather_at_stop_place($1, $2, $3, $4) WHERE parameter = $5`,
      [feed, placeOf(site), hour, asOf ?? null, parameter],
    );
    return row;
  };

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: serverUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(databaseName)} TEMPLATE template0`);
    await migrateUp({ databaseUrl, lockWaitMs: 1000 });
    client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    feed = await seedFeed(rows);
    const fileIds = new Map<string, number>();
    for (const file of cuts.files) {
      fileIds.set(`${file.site}|${file.product}`, await seedFile(rows, feed, file));
    }
    await seedValues(rows, fileIds);
  });

  afterAll(async () => {
    await client?.end();
    if (admin) {
      await admin.query(
        `DROP DATABASE IF EXISTS ${admin.escapeIdentifier(databaseName)} WITH (FORCE)`,
      );
      await admin.end();
    }
  });

  it("keeps the five errors of the earlier rule marked", async () => {
    const marks = [
      [769, "2026-09-21 00:00+00", "temperature_c", 21.2],
      [1490, "2026-04-21 11:00+00", "gust_m_s", 98.5],
      [1757, "2026-03-28 20:00+00", "gust_m_s", 42.1],
      [1757, "2026-07-10 11:00+00", "gust_m_s", 84],
      [3513, "2026-01-29 21:00+00", "gust_m_s", 80.3],
    ] as const;
    for (const [site, hour, parameter, value] of marks) {
      const row = await read(site, hour, parameter);
      expect({ site, hour, ...row }).toEqual({
        site,
        hour,
        status: "suspect",
        value: expect.closeTo(value, 1),
      });
    }
  });

  it("catches the bad gusts beside the Neuhaus am Rennweg spike and leaves the calm hours", async () => {
    const statuses: Record<string, string | undefined> = {};
    for (const hour of [16, 17, 18, 19, 20, 21, 22, 23]) {
      statuses[hour] = (await read(3513, `2026-01-29 ${hour}:00+00`, "gust_m_s"))?.status;
    }
    expect(statuses).toEqual({
      16: "value",
      17: "value",
      18: "value",
      19: "value",
      20: "suspect",
      21: "suspect",
      22: "suspect",
      23: "value",
    });
  });

  it("leaves the two thunderstorm temperatures and a hot hour before a storm unmarked", async () => {
    expect(await read(3083, "2026-06-28 15:00+00", "temperature_c")).toEqual({
      status: "value",
      value: expect.closeTo(30.5, 1),
    });
    expect(await read(3426, "2026-06-19 14:00+00", "temperature_c")).toEqual({
      status: "value",
      value: expect.closeTo(23.3, 1),
    });
    expect((await read(3426, "2026-06-19 17:00+00", "temperature_c"))?.status).toBe("value");
  });

  it("does not mark a deeper drop in an hour with rain, unless the rain was not known yet", async () => {
    await rows(
      `UPDATE weather_obs_hour SET temperature_c = 25.0
        WHERE site_id = 3083 AND obs_hour = '2026-06-28 15:00+00'`,
    );
    await rows(
      `UPDATE weather_obs_hour SET precipitation_produced_at = '2026-12-01 00:00+00'
        WHERE site_id = 3083 AND obs_hour = '2026-06-28 15:00+00'`,
    );
    try {
      expect((await read(3083, "2026-06-28 15:00+00", "temperature_c"))?.status).toBe("value");
      expect(
        (await read(3083, "2026-06-28 15:00+00", "temperature_c", "2026-11-20 00:00+00"))?.status,
      ).toBe("suspect");
      expect(
        (await read(3083, "2026-06-28 15:00+00", "temperature_c", "2026-12-02 00:00+00"))?.status,
      ).toBe("value");
    } finally {
      await rows(
        `UPDATE weather_obs_hour SET temperature_c = 30.5,
           precipitation_produced_at = '2026-11-13 02:00+00'
          WHERE site_id = 3083 AND obs_hour = '2026-06-28 15:00+00'`,
      );
    }
  });

  it("reads only neighbours known at the as-of instant", async () => {
    await rows(
      `UPDATE weather_obs_hour SET gust_produced_at = '2026-12-01 00:00+00'
        WHERE site_id = 3513 AND obs_hour >= '2026-01-29 21:00+00'`,
    );
    try {
      expect((await read(3513, "2026-01-29 20:00+00", "gust_m_s"))?.status).toBe("suspect");
      expect(
        (await read(3513, "2026-01-29 20:00+00", "gust_m_s", "2026-11-20 00:00+00"))?.status,
      ).toBe("value");
      expect(
        (await read(3513, "2026-01-29 21:00+00", "gust_m_s", "2026-11-20 00:00+00"))?.status,
      ).toBe("produced_later");
    } finally {
      await rows(
        `UPDATE weather_obs_hour SET gust_produced_at = '2026-11-13 02:00+00'
          WHERE site_id = 3513 AND gust_file_id IS NOT NULL`,
      );
    }
  });

  it("reads the newest unreported snow days as missing, not as not measured", async () => {
    expect(await read(522, "2026-11-05 12:00+00", "snow_depth_cm")).toEqual({
      status: "value",
      value: 0,
    });
    expect((await read(522, "2026-11-08 12:00+00", "snow_depth_cm"))?.status).toBe("missing");
    expect((await read(522, "2026-11-12 12:00+00", "snow_depth_cm"))?.status).toBe("no_hour");
  });
});

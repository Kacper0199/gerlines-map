import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { redactDatabaseUrl, resolveDatabaseUrl, withDatabase } from "./config.ts";
import { probeDatabase } from "./probe.ts";
import { migrateDown, migrateUp } from "./runner.ts";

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
  ? "the persons rule held by the database (0111) on a compressed hypertable"
  : `the persons rule held by the database (skipped: no database at ${redactDatabaseUrl(serverUrl)}, run pnpm infra:up)`;

/** The migration before the guard: rows an older build stored exist only in a database that was at it. */
const BEFORE_GUARD = 110;

/** The IRIS codes the cause map of migrations 0100 and 0106 sends to the neutral class. */
const NEUTRAL_CODES = [2, 3, 5, 6, 7, 8, 13, 19, 23, 67];

/** Invented days, stations and trains: nothing here is a recorded notice. */
const DAYS = ["2020-02-03", "2020-02-04", "2020-02-05"] as const;
const MATRIX_DAY = "2020-02-06";
const NEW_DAY = "2020-03-09";
const KINDS = [
  "delay_cause",
  "quality",
  "him",
  "free",
  "ibis",
  "other_message",
  "platform_change",
  "cancelled",
];
const CATEGORIES = [
  null,
  "BAUARBEITEN",
  "URSACHE_UNSPEZIFIZIERT",
  "POLIZEIEINSATZ",
  "MEDIZINISCHER_NOTFALL",
  "ERFUNDENE_KATEGORIE",
];

interface ChunkState {
  chunk: string;
  status: number;
  compressed: boolean;
  rows: string;
}

interface Refusal {
  code?: string;
  constraint?: string;
  message: string;
  detail?: string;
}

interface Notice {
  day?: string;
  stop: string;
  key: string;
  kind: string;
  cause: string | null;
  code?: number | null;
  category?: string | null;
}

describe.skipIf(!reachable)(suiteName, () => {
  const databaseName = `gerlines_test_persons_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, databaseName);
  let admin: pg.Client | undefined;
  let client: pg.Client;
  let before: ChunkState[] = [];
  let after: ChunkState[] = [];

  const rows = async <T extends object>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await client.query<T & pg.QueryResultRow>(text, values)).rows;

  const chunkStates = () =>
    rows<ChunkState>(
      `SELECT c.relid::regclass::text AS chunk, c.status, (c.status & 1) = 1 AS compressed,
              (SELECT count(*) FROM train_notice n WHERE n.tableoid = c.relid)::text AS rows
         FROM _timescaledb_catalog.chunk c
        WHERE c.hypertable_id = (SELECT id FROM _timescaledb_catalog.hypertable WHERE table_name = 'train_notice')
        ORDER BY 1`,
    );

  const chunkOf = async (day: string) =>
    (
      await rows<{ chunk: string }>(
        `SELECT format('%I.%I', chunk_schema, chunk_name) AS chunk FROM timescaledb_information.chunks
          WHERE hypertable_name = 'train_notice' AND range_start <= $1::date AND range_end > $1::date`,
        [day],
      )
    )[0]?.chunk ?? "";

  const insert = (notice: Notice) =>
    client.query(
      `INSERT INTO train_notice (service_date, source_id, stop_key, notice_key, kind, cause_code, code, category,
         station_eva, eva, train_category, train_number, scheduled_at, first_observed_at, last_observed_at,
         first_raw_object_id, producer)
       SELECT $1::date, 'db-iris', $2, $3, $4, $5, $6, $7, 9900001, 9900001, 'XX', '990001',
              $1::date + interval '10 hours', $1::date + interval '9 hours', $1::date + interval '9 hours 5 minutes',
              raw_object_id, 'signals.iris@1'
         FROM raw_object`,
      [
        notice.day ?? DAYS[0],
        notice.stop,
        notice.key,
        notice.kind,
        notice.cause,
        notice.code ?? null,
        notice.category ?? null,
      ],
    );

  async function refusal(run: () => Promise<unknown>): Promise<Refusal | null> {
    try {
      await run();
      return null;
    } catch (error) {
      return error as Refusal;
    }
  }

  const refusedBy = (constraint: string) =>
    expect.objectContaining({ code: "23514", constraint }) as unknown as Refusal;

  const olderRows = async () =>
    (
      await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM train_notice WHERE notice_key LIKE 'older-%' AND code = 67`,
      )
    )[0]?.n;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: serverUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(databaseName)} TEMPLATE template0`);
    await migrateUp({ databaseUrl, targetVersion: BEFORE_GUARD, lockWaitMs: 1000 });
    client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    await client.query(
      `SELECT alter_job(job_id, scheduled => false) FROM timescaledb_information.jobs
        WHERE hypertable_name = 'train_notice' AND proc_name = 'policy_compression'`,
    );
    await client.query(
      `INSERT INTO source (source_id, name, licence, attribution)
       VALUES ('db-iris', 'Invented notices', 'CC-BY-4.0', 'Test')`,
    );
    await client.query(
      `INSERT INTO ingest_run (source_id, job, app_version) VALUES ('db-iris', 'poll', '0.0.0-test')`,
    );
    await client.query(
      `INSERT INTO raw_object (source_id, ingest_run_id, object_key, sha256, bytes, content_type, fetched_at,
         http_status)
       SELECT source_id, ingest_run_id, 'invented/a', repeat('a', 64), 1, 'application/xml', '2020-02-03T10:00:00Z',
              200 FROM ingest_run`,
    );
    await client.query(
      `INSERT INTO train_notice (service_date, source_id, stop_key, notice_key, kind, cause_code, code, station_eva,
         eva, train_category, train_number, scheduled_at, first_observed_at, last_observed_at, first_raw_object_id,
         producer)
       SELECT d::date, 'db-iris', 'inv-' || g || '-' || to_char(d, 'YYMMDD'), 'm' || g, 'delay_cause',
              'operational.preceding_train', 43, 9900001 + g % 40, 9900001 + g % 40, 'XX', (990000 + g)::text,
              d + interval '10 hours', d + interval '9 hours', d + interval '9 hours 5 minutes', r.raw_object_id,
              'signals.iris@1'
         FROM unnest($1::date[]) d, generate_series(1, 400) g, raw_object r`,
      [DAYS],
    );
    await client.query(
      `INSERT INTO train_notice (service_date, source_id, stop_key, notice_key, kind, cause_code, station_eva, eva,
         train_category, train_number, scheduled_at, first_observed_at, last_observed_at, first_raw_object_id,
         producer)
       SELECT d::date, 'db-iris', 'inv-n' || g || '-' || to_char(d, 'YYMMDD'),
              encode(sha256(('invented' || g || d)::bytea), 'hex'), 'neutral', 'external.emergency', 9900001,
              9900001, 'XX', (980000 + g)::text, d + interval '11 hours', d + interval '9 hours',
              d + interval '9 hours 5 minutes', r.raw_object_id, 'signals.iris@1'
         FROM unnest($1::date[]) d, generate_series(1, 20) g, raw_object r`,
      [DAYS],
    );
    await client.query(
      `INSERT INTO train_notice (service_date, source_id, stop_key, notice_key, kind, cause_code, code, station_eva,
         eva, train_category, train_number, scheduled_at, first_observed_at, last_observed_at, first_raw_object_id,
         producer)
       SELECT d::date, 'db-iris', 'inv-o' || g || '-' || to_char(d, 'YYMMDD'), 'older-' || g, 'delay_cause',
              'external.authority', 67, 9900001, 9900001, 'XX', (970000 + g)::text, d + interval '12 hours',
              d + interval '9 hours', d + interval '9 hours 5 minutes', r.raw_object_id, 'signals.iris@1'
         FROM unnest($1::date[]) d, generate_series(1, 7) g, raw_object r`,
      [DAYS],
    );
    await client.query(
      `INSERT INTO train_notice (service_date, source_id, stop_key, notice_key, kind, cause_code, code, category,
         station_eva, eva, train_category, train_number, scheduled_at, first_observed_at, last_observed_at,
         first_raw_object_id, producer)
       SELECT $1::date, 'db-iris', 'inv-case-' || row_number() OVER (), 'case', k, 'unknown', c, cat, 9900002,
              9900002, 'XX', 'case-' || row_number() OVER (), $1::date + interval '10 hours',
              $1::date + interval '9 hours', $1::date + interval '9 hours 5 minutes', r.raw_object_id,
              'signals.iris@1'
         FROM unnest($2::text[]) k,
              (SELECT generate_series(0, 120)::smallint UNION ALL SELECT NULL) AS codes(c),
              unnest($3::text[]) cat, raw_object r`,
      [MATRIX_DAY, KINDS, CATEGORIES],
    );
    await client.query(`SELECT compress_chunk(c) FROM show_chunks('train_notice') c`);
    before = await chunkStates();
    await migrateUp({ databaseUrl, lockWaitMs: 1000 });
    after = await chunkStates();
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

  it("adds the guard without taking a chunk out of the columnstore or touching a stored row", async () => {
    expect(before).toHaveLength(4);
    expect(before.every((chunk) => chunk.compressed && chunk.status === 1)).toBe(true);
    expect(after).toEqual(before);
    expect(await olderRows()).toBe(21);
    const triggers = await rows<{ rel: string; name: string; enabled: string }>(
      `SELECT CASE WHEN tgrelid = 'train_notice'::regclass THEN 'train_notice' ELSE 'chunk' END AS rel,
              tgname AS name, tgenabled AS enabled
         FROM pg_trigger
        WHERE NOT tgisinternal AND tgname = 'notice_persons_guard' ORDER BY 1 DESC, tgrelid`,
    );
    expect(triggers).toEqual([
      { rel: "train_notice", name: "notice_persons_guard", enabled: "O" },
      ...before.map(() => ({ rel: "chunk", name: "notice_persons_guard", enabled: "O" })),
    ]);
  });

  it("knows the neutral codes from the cause map, not from a list of its own", async () => {
    const neutral = await rows<{ code: number }>(
      `SELECT m.source_value::int AS code FROM cause_map_current m JOIN cause_code c ON c.cause_code = m.cause_code
        WHERE m.scheme = 'iris_code' AND c.neutral ORDER BY 1`,
    );
    expect(neutral.map((row) => row.code)).toEqual(NEUTRAL_CODES);
  });

  it.each(NEUTRAL_CODES)(
    "refuses a row outside the neutral kind that carries the neutral code %i, in a compressed chunk that stays as it was",
    async (code) => {
      for (const kind of ["delay_cause", "quality", "him", "free"]) {
        const stop = `inv-refused-${kind}-${code}`;
        const refused = await refusal(() =>
          insert({ stop, key: `plain-${code}`, kind, cause: "unknown", code }),
        );
        expect(refused, `${kind} ${code}`).toEqual(refusedBy("notice_persons_guard"));
        expect(`${refused?.message} ${refused?.detail ?? ""}`).not.toMatch(
          new RegExp(`${stop}|plain-${code}|9900001|990001`),
        );
      }
      expect(await chunkStates()).toEqual(before);
    },
  );

  it("refuses by default: a HIM category the map sends to the neutral class or does not hold, a delay or quality code it does not hold", async () => {
    const denied: Notice[] = [
      { stop: "inv-d1", key: "d1", kind: "him", cause: "unknown", category: "POLIZEIEINSATZ" },
      {
        stop: "inv-d2",
        key: "d2",
        kind: "him",
        cause: "unknown",
        category: "MEDIZINISCHER_NOTFALL",
      },
      { stop: "inv-d3", key: "d3", kind: "him", cause: "unknown", category: "ERFUNDENE_KATEGORIE" },
      { stop: "inv-d4", key: "d4", kind: "delay_cause", cause: "unknown", code: 150 },
      { stop: "inv-d5", key: "d5", kind: "quality", cause: "unknown", code: 150 },
      {
        stop: "inv-d6",
        key: "d6",
        kind: "delay_cause",
        cause: "operational.preceding_train",
        code: 43,
        category: "POLIZEIEINSATZ",
      },
    ];
    for (const notice of denied) {
      expect(await refusal(() => insert(notice)), notice.key).toEqual(
        refusedBy("notice_persons_guard"),
      );
    }
    expect(await chunkStates()).toEqual(before);
  });

  it("judges a row's own values exactly as the board view judges a stored row", async () => {
    const [found] = await rows<{ cases: number; persons: number; differ: number }>(
      `SELECT count(*)::int AS cases,
              (count(*) FILTER (WHERE notice_source_persons(n.kind, n.code, n.category)))::int AS persons,
              (count(*) FILTER (WHERE notice_source_persons(n.kind, n.code, n.category) IS DISTINCT FROM b.neutral))::int
                AS differ
         FROM train_notice n
         JOIN train_notice_board b ON b.service_date = n.service_date AND b.train_number = n.train_number
        WHERE n.service_date = $1`,
      [MATRIX_DAY],
    );
    expect(found?.cases).toBe(KINDS.length * 122 * CATEGORIES.length);
    expect(found?.differ).toBe(0);
    expect(found?.persons).toBeGreaterThan(1000);
    expect(found?.persons).toBeLessThan(found?.cases ?? 0);
  });

  it("stores the neutral kind and a cause that involves no person, also into a compressed chunk, which stays compressed", async () => {
    await insert({
      stop: "inv-ok-1",
      key: "ok1",
      kind: "delay_cause",
      cause: "operational.preceding_train",
      code: 43,
    });
    await insert({
      stop: "inv-ok-2",
      key: "ok2",
      kind: "him",
      cause: "construction",
      category: "BAUARBEITEN",
    });
    await insert({ stop: "inv-ok-3", key: "ok3", kind: "free", cause: null, code: 150 });
    await insert({
      stop: "inv-ok-4",
      key: "a".repeat(64),
      kind: "neutral",
      cause: "external.emergency",
    });
    const states = await chunkStates();
    expect(states.map((chunk) => chunk.compressed)).toEqual(before.map(() => true));
    expect(Number(states[0]?.rows)).toBe(Number(before[0]?.rows) + 4);
  });

  it("lets the link pass and a closing time update a row an older build stored, and judges an update of kind, code or category", async () => {
    const linked = await client.query(
      `UPDATE train_notice SET trip_instance_id = '00000000-0000-4000-8000-000000000001', stop_index = 3
        WHERE service_date = $1 AND notice_key = 'older-1'`,
      [DAYS[1]],
    );
    expect(linked.rowCount).toBe(1);
    const closed = await client.query(
      `UPDATE train_notice SET withdrawn_at = last_observed_at + interval '1 minute'
        WHERE service_date = $1 AND notice_key = 'older-2'`,
      [DAYS[1]],
    );
    expect(closed.rowCount).toBe(1);
    for (const change of [
      `UPDATE train_notice SET code = 13 WHERE service_date = '${DAYS[1]}' AND notice_key = 'older-3'`,
      `UPDATE train_notice SET code = 67 WHERE service_date = '${DAYS[1]}' AND notice_key = 'm1'`,
      `UPDATE train_notice SET kind = 'him', category = 'POLIZEIEINSATZ' WHERE service_date = '${DAYS[1]}' AND notice_key = 'm2'`,
      `UPDATE train_notice SET kind = kind WHERE service_date = '${DAYS[1]}' AND notice_key = 'older-4'`,
    ]) {
      expect(await refusal(() => client.query(change)), change).toEqual(
        refusedBy("notice_persons_guard"),
      );
    }
    expect(await olderRows()).toBe(21);
  });

  it("holds the upsert a notice parser writes with", async () => {
    const upsert = (code: number, cause: string) =>
      client.query(
        `INSERT INTO train_notice AS t (service_date, source_id, stop_key, notice_key, kind, cause_code, code,
           station_eva, eva, first_observed_at, last_observed_at, first_raw_object_id, producer)
         SELECT $1::date, 'db-iris', 'inv-7-200205', 'm7', 'delay_cause', $2, $3, 9900008, 9900008,
                $1::date + interval '9 hours', $1::date + interval '9 hours 6 minutes', raw_object_id,
                'signals.iris@1'
           FROM raw_object
         ON CONFLICT (service_date, source_id, stop_key, notice_key, variant) DO UPDATE SET
           code = excluded.code, cause_code = excluded.cause_code, last_observed_at = excluded.last_observed_at`,
        [DAYS[2], cause, code],
      );
    expect(await refusal(() => upsert(67, "external.authority"))).toEqual(
      refusedBy("notice_persons_guard"),
    );
    expect((await upsert(43, "operational.preceding_train")).rowCount).toBe(1);
  });

  it("holds a row written straight into a chunk and every chunk created later", async () => {
    const chunk = await chunkOf(DAYS[1]);
    const direct = await refusal(() =>
      client.query(
        `INSERT INTO ${chunk} (service_date, source_id, stop_key, notice_key, kind, cause_code, code, station_eva,
           eva, first_observed_at, last_observed_at, first_raw_object_id, producer)
         SELECT $1::date, 'db-iris', 'inv-direct', 'direct', 'delay_cause', 'unknown', 67, 9900001, 9900001,
                $1::date + interval '9 hours', $1::date + interval '9 hours 5 minutes', raw_object_id,
                'signals.iris@1' FROM raw_object`,
        [DAYS[1]],
      ),
    );
    expect(direct).toEqual(refusedBy("notice_persons_guard"));

    await insert({
      day: NEW_DAY,
      stop: "inv-new-1",
      key: "new1",
      kind: "delay_cause",
      cause: "operational.preceding_train",
      code: 43,
    });
    expect(
      await refusal(() =>
        insert({
          day: NEW_DAY,
          stop: "inv-new-2",
          key: "new2",
          kind: "delay_cause",
          cause: "unknown",
          code: 2,
        }),
      ),
    ).toEqual(refusedBy("notice_persons_guard"));
    const enabled = await rows<{ enabled: string; n: number }>(
      `SELECT tgenabled AS enabled, count(*)::int AS n FROM pg_trigger
        WHERE tgname = 'notice_persons_guard' AND NOT tgisinternal GROUP BY 1`,
    );
    expect(enabled).toEqual([{ enabled: "O", n: before.length + 2 }]);
  });

  it("leaves compression working beside the rows an older build stored", async () => {
    await client.query(
      `SELECT compress_chunk(c, recompress => true) FROM show_chunks('train_notice', older_than => $1::date) c`,
      [NEW_DAY],
    );
    const chunk = await chunkOf(DAYS[1]);
    await client.query(`SELECT decompress_chunk($1::regclass)`, [chunk]);
    await client.query(`SELECT compress_chunk($1::regclass)`, [chunk]);
    const states = (await chunkStates()).filter((state) =>
      before.some((b) => b.chunk === state.chunk),
    );
    expect(states.every((state) => state.compressed && state.status === 1)).toBe(true);
    expect(await olderRows()).toBe(21);
  });

  describe("the cause map only gets stricter", () => {
    const add = (scheme: string, value: string, version: number, cause: string | null) =>
      client.query(
        `INSERT INTO cause_map (scheme, source_value, map_version, cause_code) VALUES ($1, $2, $3, $4)`,
        [scheme, value, version, cause],
      );
    const stricter = refusedBy("cause_map_only_stricter");

    it("never changes, removes or empties a stored row", async () => {
      const mapBefore = await rows(`SELECT * FROM cause_map ORDER BY 1, 2, 3`);
      for (const change of [
        `UPDATE cause_map SET cause_code = 'external.authority' WHERE scheme = 'iris_code' AND source_value = '67' AND map_version = 2`,
        `UPDATE cause_map SET map_version = 9 WHERE scheme = 'iris_code' AND source_value = '43'`,
        `DELETE FROM cause_map WHERE scheme = 'iris_code' AND source_value = '13' AND map_version = 2`,
        `DELETE FROM cause_map`,
        `TRUNCATE cause_map`,
      ]) {
        expect(await refusal(() => client.query(change)), change).toEqual(stricter);
      }
      expect(await rows(`SELECT * FROM cause_map ORDER BY 1, 2, 3`)).toEqual(mapBefore);
    });

    it("refuses a later version that sends a neutral value to a harmless cause or to none", async () => {
      for (const [scheme, value, version, cause] of [
        ["iris_code", "67", 3, "external.authority"],
        ["iris_code", "13", 3, "operational.border_control"],
        ["iris_code", "2", 2, null],
        ["iris_him_category", "POLIZEIEINSATZ", 2, "construction"],
        ["iris_him_category", "MEDIZINISCHER_NOTFALL", 2, "unknown"],
        ["gtfs_rt_cause", "POLICE_ACTIVITY", 2, "unknown"],
      ] as const) {
        expect(await refusal(() => add(scheme, value, version, cause)), `${value}`).toEqual(
          stricter,
        );
      }
      expect(await rows(`SELECT 1 FROM cause_map WHERE map_version > 2`)).toEqual([]);
    });

    it("is not switched off by the replica role", async () => {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      const refused = await refusal(() => add("iris_code", "67", 3, "external.authority"));
      await client.query("ROLLBACK");
      expect(refused).toEqual(stricter);
    });

    it("takes a stricter version, which the notice guard follows at once, and never lets it go back", async () => {
      const row: Notice = {
        stop: "inv-43",
        key: "k43",
        kind: "delay_cause",
        cause: "operational.preceding_train",
        code: 44,
      };
      await insert(row);
      await add("iris_code", "44", 2, "external.emergency");
      expect(await refusal(() => insert({ ...row, stop: "inv-44" }))).toEqual(
        refusedBy("notice_persons_guard"),
      );
      expect(await refusal(() => add("iris_code", "44", 3, "operational.crossing"))).toEqual(
        stricter,
      );
      await add("iris_code", "44", 5, "external.emergency");
      expect(await refusal(() => add("iris_code", "44", 4, "external.emergency"))).toEqual(
        stricter,
      );
      await add("iris_him_category", "POLIZEIEINSATZ", 2, null);
      expect(
        await refusal(() => add("iris_him_category", "POLIZEIEINSATZ", 3, "construction")),
      ).toEqual(stricter);
    });

    it("keeps the neutral cause code itself: its row is never changed or removed, and no second code turns neutral", async () => {
      const fixed = refusedBy("cause_code_neutral_fixed");
      const codesBefore = await rows(`SELECT * FROM cause_code ORDER BY 1`);
      for (const change of [
        `UPDATE cause_code SET neutral = false WHERE cause_code = 'external.emergency'`,
        `UPDATE cause_code SET neutral = false`,
        `UPDATE cause_code SET is_primary = false WHERE neutral`,
        `DELETE FROM cause_code WHERE neutral`,
      ]) {
        expect(await refusal(() => client.query(change)), change).toEqual(fixed);
      }
      const emptied = await refusal(() => client.query(`TRUNCATE cause_code CASCADE`));
      expect(emptied?.code).toBe("23514");
      expect(emptied?.constraint).toMatch(/^cause_(code_neutral_fixed|map_only_stricter)$/);
      await client.query("BEGIN");
      await client.query("DROP TRIGGER cause_map_only_stricter_truncate ON cause_map");
      const alone = await refusal(() => client.query(`TRUNCATE cause_code CASCADE`));
      await client.query("ROLLBACK");
      expect(alone).toEqual(fixed);
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      const replica = await refusal(() =>
        client.query(`UPDATE cause_code SET neutral = false WHERE neutral`),
      );
      await client.query("ROLLBACK");
      expect(replica).toEqual(fixed);
      const second = await refusal(() =>
        client.query(
          `UPDATE cause_code SET neutral = true WHERE cause_code = 'external.authority'`,
        ),
      );
      expect(second).toEqual(
        expect.objectContaining({ code: "23505", constraint: "cause_code_one_neutral" }),
      );
      expect(await rows(`SELECT * FROM cause_code ORDER BY 1`)).toEqual(codesBefore);
      expect(await rows(`SELECT cause_code FROM cause_code WHERE neutral`)).toEqual([
        { cause_code: "external.emergency" },
      ]);
    });

    it("takes a value the map never held with any cause, the way the reviewed list grows", async () => {
      const row: Notice = {
        stop: "inv-new-category",
        key: "nc",
        kind: "him",
        cause: "construction",
        category: "ERFUNDENE_KATEGORIE",
      };
      expect(await refusal(() => insert(row))).toEqual(refusedBy("notice_persons_guard"));
      await add("iris_him_category", "ERFUNDENE_KATEGORIE", 1, "construction");
      await insert(row);
    });
  });

  describe("a session's own objects cannot stand in the guards' way", () => {
    const shadowed = async (create: string, drop: string, attempt: () => Promise<unknown>) => {
      await client.query(create);
      try {
        return await refusal(attempt);
      } finally {
        await client.query(drop);
      }
    };
    const looser = () =>
      client.query(
        `INSERT INTO public.cause_map (scheme, source_value, map_version, cause_code)
         VALUES ('iris_code', '67', 9, 'external.authority')`,
      );
    const neutralCode = (stop: string) => () =>
      insert({ stop, key: stop, kind: "him", cause: "unknown", code: 67 });

    it("judges a notice by the real cause map behind a temporary view or table of the same name", async () => {
      expect(
        await shadowed(
          `CREATE TEMP VIEW cause_map_current AS
             SELECT scheme, source_value, map_version, cause_code FROM public.cause_map WHERE false`,
          `DROP VIEW pg_temp.cause_map_current`,
          neutralCode("inv-shadow-1"),
        ),
      ).toEqual(refusedBy("notice_persons_guard"));
      expect(
        await shadowed(
          `CREATE TEMP TABLE cause_code AS
             SELECT cause_code, family, is_primary, false AS neutral, label_key FROM public.cause_code`,
          `DROP TABLE pg_temp.cause_code`,
          neutralCode("inv-shadow-2"),
        ),
      ).toEqual(refusedBy("notice_persons_guard"));
      expect(
        await shadowed(
          `CREATE FUNCTION pg_temp.notice_source_persons(text, smallint, text) RETURNS boolean
             LANGUAGE sql AS 'SELECT false'`,
          `DROP FUNCTION pg_temp.notice_source_persons(text, smallint, text)`,
          neutralCode("inv-shadow-3"),
        ),
      ).toEqual(refusedBy("notice_persons_guard"));
    });

    it("judges a cause map row by the real map and the real codes behind temporary tables of the same names", async () => {
      expect(
        await shadowed(
          `CREATE TEMP TABLE cause_map (LIKE public.cause_map)`,
          `DROP TABLE pg_temp.cause_map`,
          looser,
        ),
      ).toEqual(refusedBy("cause_map_only_stricter"));
      expect(
        await shadowed(
          `CREATE TEMP TABLE cause_code AS
             SELECT cause_code, family, is_primary, true AS neutral, label_key FROM public.cause_code`,
          `DROP TABLE pg_temp.cause_code`,
          looser,
        ),
      ).toEqual(refusedBy("cause_map_only_stricter"));
      expect(await rows(`SELECT 1 FROM public.cause_map WHERE map_version = 9`)).toEqual([]);
    });

    it("runs every guard function with a fixed search path that puts temporary objects last", async () => {
      const settings = await rows<{ name: string; config: string[] | null }>(
        `SELECT proname AS name, proconfig AS config FROM pg_proc
          WHERE proname IN ('notice_source_persons', 'notice_persons_guard', 'cause_map_only_stricter',
                            'cause_code_neutral_fixed') ORDER BY 1`,
      );
      expect(settings).toEqual(
        [
          "cause_code_neutral_fixed",
          "cause_map_only_stricter",
          "notice_persons_guard",
          "notice_source_persons",
        ].map((name) => ({ name, config: ["search_path=pg_catalog, public, pg_temp"] })),
      );
      const bodies = await rows<{ name: string; body: string }>(
        `SELECT proname AS name, prosrc AS body FROM pg_proc
          WHERE proname IN ('notice_source_persons', 'notice_persons_guard', 'cause_map_only_stricter')`,
      );
      expect(bodies).toHaveLength(3);
      for (const { name, body } of bodies) {
        const unqualified = body
          .replace(/'(?:[^']|'')*'/g, "''")
          .match(
            /(?<![\w.])(?:cause_map_current|cause_map|cause_code|notice_source_persons)\b(?!\s*=)/g,
          );
        expect(unqualified, name).toBeNull();
      }
    });
  });

  it("makes two writers of one cause map value wait for each other, so the second is judged by what the first stored", async () => {
    const other = new pg.Client({ connectionString: databaseUrl });
    await other.connect();
    try {
      await other.query("BEGIN");
      await other.query(
        `INSERT INTO cause_map (scheme, source_value, map_version, cause_code)
         VALUES ('iris_code', '45', 2, 'external.emergency')`,
      );
      let settled = false;
      const second = refusal(() =>
        client.query(
          `INSERT INTO cause_map (scheme, source_value, map_version, cause_code)
           VALUES ('iris_code', '45', 3, 'operational.overtaking')`,
        ),
      ).finally(() => {
        settled = true;
      });
      const waiting = async () =>
        (
          await other.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`,
          )
        ).rows[0]?.n ?? 0;
      for (let tries = 0; tries < 100 && !settled && (await waiting()) === 0; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(settled).toBe(false);
      expect(await waiting()).toBe(1);
      await other.query("COMMIT");
      expect(await second).toEqual(refusedBy("cause_map_only_stricter"));
      expect(
        await rows(`SELECT map_version FROM cause_map WHERE scheme = 'iris_code' AND source_value = '45'
                     ORDER BY 1`),
      ).toEqual([{ map_version: 1 }, { map_version: 2 }]);
    } finally {
      await other.query("ROLLBACK").catch(() => undefined);
      await other.end();
    }
  });

  it("takes a cause map row only from a transaction that sees what was committed before it", async () => {
    for (const level of ["REPEATABLE READ", "SERIALIZABLE"]) {
      await client.query(`BEGIN ISOLATION LEVEL ${level}`);
      const refused = await refusal(() =>
        client.query(
          `INSERT INTO cause_map (scheme, source_value, map_version, cause_code)
           VALUES ('iris_code', '46', 2, 'external.emergency')`,
        ),
      );
      await client.query("ROLLBACK");
      expect(refused, level).toEqual(refusedBy("cause_map_only_stricter"));
    }
  });

  it("goes away with its down migration, which reopens the base table, and comes back", async () => {
    const ours = () =>
      rows<{ name: string }>(
        `SELECT proname AS name FROM pg_proc
          WHERE proname IN ('notice_source_persons', 'notice_persons_guard', 'cause_map_only_stricter',
                            'cause_code_neutral_fixed')
          UNION ALL
         SELECT DISTINCT tgname FROM pg_trigger
          WHERE tgname IN ('notice_persons_guard', 'cause_map_only_stricter', 'cause_map_only_stricter_truncate',
                           'cause_code_neutral_fixed', 'cause_code_neutral_fixed_truncate')
          ORDER BY 1`,
      );
    expect((await ours()).map((row) => row.name)).toEqual([
      "cause_code_neutral_fixed",
      "cause_code_neutral_fixed",
      "cause_code_neutral_fixed_truncate",
      "cause_map_only_stricter",
      "cause_map_only_stricter",
      "cause_map_only_stricter_truncate",
      "notice_persons_guard",
      "notice_persons_guard",
      "notice_source_persons",
    ]);
    await client.end();
    await migrateDown({ databaseUrl, steps: 1, lockWaitMs: 1000 });
    client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    expect(await ours()).toEqual([]);
    await insert({
      stop: "inv-down",
      key: "down",
      kind: "delay_cause",
      cause: "external.authority",
      code: 67,
    });
    await client.end();
    await migrateUp({ databaseUrl, lockWaitMs: 1000 });
    client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    expect((await ours()).length).toBe(9);
    expect(
      await refusal(() =>
        insert({
          stop: "inv-up",
          key: "up",
          kind: "delay_cause",
          cause: "external.authority",
          code: 67,
        }),
      ),
    ).toEqual(refusedBy("notice_persons_guard"));
  });
});

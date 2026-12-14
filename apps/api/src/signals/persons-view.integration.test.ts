import { randomBytes } from "node:crypto";
import {
  createDatabase,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import {
  HARMLESS_HIM_CATEGORIES,
  NEUTRAL_HIM_CATEGORIES,
  noticeSourceInvolvesPersons,
} from "@gerlines/schema/signals/persons";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The second layer of rule 1 in the API's serialiser judges a notice's own kind, code and category by the lists of
 * the schema package; the notice views judge a stored row by the cause map of the database. This holds the two equal
 * on a migrated database, over every kind, every code from 0 to 120 and categories of each class. The rows are
 * invented and stored before the guard of 0111, which refuses most of them.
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
  ...HARMLESS_HIM_CATEGORIES,
  ...NEUTRAL_HIM_CATEGORIES,
  "ERFUNDENE_KATEGORIE",
];

describe.skipIf(!reachable)("the serialiser's rule and the notice views on one database", () => {
  const databaseName = `gerlines_test_persons_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, databaseName);
  let admin: ReturnType<typeof createDatabase> | undefined;
  let db: ReturnType<typeof createDatabase> | undefined;

  beforeAll(async () => {
    admin = createDatabase({ databaseUrl: serverUrl, applicationName: "gerlines-api-test" });
    await sql.raw(`CREATE DATABASE "${databaseName}" TEMPLATE template0`).execute(admin);
    await migrateUp({ databaseUrl, targetVersion: BEFORE_NOTICE_GUARD, lockWaitMs: 1000 });
    db = createDatabase({ databaseUrl, applicationName: "gerlines-api-test" });
    await sql`
      INSERT INTO source (source_id, name, licence, attribution)
      VALUES ('db-iris', 'Invented notices', 'CC-BY-4.0', 'Test')`.execute(db);
    await sql`
      INSERT INTO ingest_run (source_id, job, app_version) VALUES ('db-iris', 'poll', '0.0.0-test')`.execute(
      db,
    );
    await sql`
      INSERT INTO raw_object (source_id, ingest_run_id, object_key, sha256, bytes, content_type, fetched_at,
        http_status)
      SELECT source_id, ingest_run_id, 'invented/a', repeat('a', 64), 1, 'application/xml',
             '2020-02-06T10:00:00Z', 200 FROM ingest_run`.execute(db);
    await sql`
      INSERT INTO train_notice (service_date, source_id, stop_key, notice_key, kind, cause_code, code, category,
        station_eva, eva, train_category, train_number, scheduled_at, first_observed_at, last_observed_at,
        first_raw_object_id, producer)
      SELECT '2020-02-06', 'db-iris', 'inv-case-' || row_number() OVER (), 'case', k, 'unknown', c, cat, 9900002,
             9900002, 'XX', 'case-' || row_number() OVER (), '2020-02-06T10:00:00Z', '2020-02-06T09:00:00Z',
             '2020-02-06T09:05:00Z', r.raw_object_id, 'signals.iris@1'
        FROM unnest(${KINDS}::text[]) k,
             (SELECT generate_series(0, 120)::smallint UNION ALL SELECT NULL) AS codes(c),
             unnest(${CATEGORIES}::text[]) cat, raw_object r`.execute(db);
    await migrateUp({ databaseUrl, lockWaitMs: 1000 });
  });

  afterAll(async () => {
    await db?.destroy();
    if (admin) {
      await sql.raw(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`).execute(admin);
      await admin.destroy();
    }
  });

  it("judge every kind, code and category alike", async () => {
    if (!db) throw new Error("no database");
    const stored = await sql<{
      kind: string;
      code: number | null;
      category: string | null;
      neutral: boolean;
    }>`
      SELECT n.kind, n.code, n.category, b.neutral
        FROM train_notice n
        JOIN train_notice_board b ON b.service_date = n.service_date AND b.train_number = n.train_number
       WHERE n.service_date = '2020-02-06'`.execute(db);
    expect(stored.rows).toHaveLength(KINDS.length * 122 * CATEGORIES.length);
    const differ = stored.rows.filter((row) => noticeSourceInvolvesPersons(row) !== row.neutral);
    expect(differ).toEqual([]);
    const held = stored.rows.filter((row) => row.neutral).length;
    expect(held).toBeGreaterThan(1000);
    expect(held).toBeLessThan(stored.rows.length);
  });
});

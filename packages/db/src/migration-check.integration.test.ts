import { randomBytes } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { redactDatabaseUrl, resolveDatabaseUrl, withDatabase } from "./config.ts";
import { defaultMigrationsDir, loadMigrations } from "./migrations.ts";
import { probeDatabase } from "./probe.ts";
import { checkMigrations, migrateUp, migrationLockKey } from "./runner.ts";

const serverUrl = resolveDatabaseUrl(process.env);
const required =
  process.env.GERLINES_DB_TESTS === "required" || ["1", "true"].includes(process.env.CI ?? "");

const reachable = await probeDatabase(serverUrl);
if (!reachable && required) {
  throw new Error(
    `database ${redactDatabaseUrl(serverUrl)} is not reachable and database tests are required`,
  );
}

const versions = (await loadMigrations()).map((migration) => migration.version);
const newest = versions.at(-1) ?? 0;
const previous = versions.at(-2) ?? 0;
const probeVersion = newest + 1;

describe.skipIf(!reachable)("check-only migration comparison against a throwaway database", () => {
  const databaseName = `gerlines_test_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, databaseName);
  let admin: pg.Client;
  let ahead: string;

  async function query<T extends pg.QueryResultRow>(text: string): Promise<T[]> {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      return (await client.query<T>(text)).rows;
    } finally {
      await client.end();
    }
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: serverUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(databaseName)} TEMPLATE template0`);
    ahead = await mkdtemp(join(tmpdir(), "gerlines-ahead-"));
    await cp(defaultMigrationsDir, ahead, { recursive: true });
    const file = (direction: string) =>
      join(ahead, `${String(probeVersion).padStart(4, "0")}_check_probe.${direction}.sql`);
    await writeFile(file("up"), "CREATE TABLE check_probe (id int);\n");
    await writeFile(file("down"), "DROP TABLE check_probe;\n");
  });

  afterAll(async () => {
    await admin?.query(
      `DROP DATABASE IF EXISTS ${admin.escapeIdentifier(databaseName)} WITH (FORCE)`,
    );
    await admin?.end();
    if (ahead) await rm(ahead, { recursive: true, force: true });
  });

  it("finds a new database behind by every file and creates nothing in it", async () => {
    const comparison = await checkMigrations({ databaseUrl });

    expect(comparison).toMatchObject({ state: "behind", databaseNewest: 0, codeNewest: newest });
    expect(comparison.pending).toEqual(versions);
    expect(await query("SELECT 1 FROM pg_namespace WHERE nspname = 'gerlines_meta'")).toEqual([]);
  });

  it("finds a database one migration short behind by that migration", async () => {
    await migrateUp({ databaseUrl, targetVersion: previous, lockWaitMs: 10_000 });

    expect(await checkMigrations({ databaseUrl })).toMatchObject({
      state: "behind",
      databaseNewest: previous,
      pending: [newest],
    });
  });

  it("finds a migrated database equal", async () => {
    await migrateUp({ databaseUrl, lockWaitMs: 10_000 });

    expect(await checkMigrations({ databaseUrl })).toEqual({
      state: "equal",
      codeNewest: newest,
      databaseNewest: newest,
      pending: [],
      unknown: [],
      changed: [],
    });
  });

  it("compares without taking the lock or waiting while a migrate run holds it", async () => {
    const holder = new pg.Client({ connectionString: databaseUrl });
    await holder.connect();
    try {
      await holder.query("SELECT pg_advisory_lock($1::bigint)", [migrationLockKey]);
      const started = Date.now();

      const comparison = await checkMigrations({ databaseUrl });

      expect(comparison.state).toBe("equal");
      expect(Date.now() - started).toBeLessThan(2_000);
      await expect(migrateUp({ databaseUrl, lockWaitMs: 300 })).rejects.toThrow(/holds the lock/);
    } finally {
      await holder.end();
    }
  });

  it("finds a database with a migration this code lacks ahead", async () => {
    await migrateUp({ databaseUrl, migrationsDir: ahead, lockWaitMs: 10_000 });

    expect(await checkMigrations({ databaseUrl })).toMatchObject({
      state: "ahead",
      codeNewest: newest,
      databaseNewest: probeVersion,
      unknown: [probeVersion],
      pending: [],
    });
  });
});

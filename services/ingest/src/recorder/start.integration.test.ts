import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  defaultMigrationsDir,
  loadMigrations,
  migrateUp,
  migrationLockKey,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../env.ts";
import type { Logger } from "../log.ts";
import { readIndexState } from "../storage/index-state.ts";
import {
  advance,
  advanceSlots,
  captureLog,
  fetchedAtLeast,
  type LocalFeed,
  type LogLine,
  localConfig,
  localSource,
  recordedFetches,
  recordedObjects,
  startLocalFeed,
} from "../testing/local-feed.ts";
import { until } from "../testing/until.ts";
import { VirtualClock } from "../testing/virtual-clock.ts";
import { startRecorder } from "./start.ts";

const serverUrl = resolveDatabaseUrl(process.env);
const required =
  process.env.GERLINES_DB_TESTS === "required" || ["1", "true"].includes(process.env.CI ?? "");

async function reachable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: serverUrl, connectionTimeoutMillis: 3_000 });
  try {
    await client.connect();
    return true;
  } catch (error) {
    const code = (error as { code?: string }).code ?? "";
    if (
      ["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH"].includes(code) ||
      /timeout/i.test(String(error))
    )
      return false;
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await reachable();
if (!available && required) {
  throw new Error(
    `database ${redactDatabaseUrl(serverUrl)} is not reachable and database tests are required`,
  );
}

const versions = (await loadMigrations()).map((migration) => migration.version);
const newest = versions.at(-1) ?? 0;
const previous = versions.at(-2) ?? 0;
const probeVersion = newest + 1;
const START = Date.parse("2026-11-14T22:00:00.000Z");
const SOURCE = "start-db";
const cli = fileURLToPath(new URL("../cli.ts", import.meta.url));

describe.skipIf(!available)(
  "the recorder's start against a throwaway database",
  { timeout: 60_000 },
  () => {
    const created: string[] = [];
    let admin: pg.Client;
    let feed: LocalFeed;
    let root: string;
    let ahead: string;
    let broken: string;

    async function probeFolder(name: string, up: string): Promise<string> {
      const dir = await mkdtemp(join(tmpdir(), `gerlines-${name}-`));
      await cp(defaultMigrationsDir, dir, { recursive: true });
      const file = (direction: string) =>
        join(dir, `${String(probeVersion).padStart(4, "0")}_${name}.${direction}.sql`);
      await writeFile(file("up"), up);
      await writeFile(file("down"), `DROP TABLE IF EXISTS ${name};\n`);
      return dir;
    }

    async function freshDatabase(): Promise<string> {
      const name = `gerlines_test_${randomBytes(6).toString("hex")}`;
      await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)} TEMPLATE template0`);
      created.push(name);
      return withDatabase(serverUrl, name);
    }

    async function query<T extends pg.QueryResultRow>(url: string, text: string): Promise<T[]> {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        return (await client.query<T>(text)).rows;
      } finally {
        await client.end();
      }
    }

    async function indexedFor(url: string, ids: readonly string[]): Promise<string[]> {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        const { rows } = await client.query<{ id: string }>(
          "SELECT raw_object_id::text AS id FROM raw_object WHERE source_id = ANY($1)",
          [ids],
        );
        return rows.map((row) => row.id).sort();
      } finally {
        await client.end();
      }
    }

    const indexed = (url: string) => indexedFor(url, [SOURCE]);

    async function appliedNewest(url: string): Promise<number> {
      const [row] = await query<{ v: number }>(
        url,
        "SELECT coalesce(max(version), 0)::int AS v FROM gerlines_meta.migration",
      );
      return row?.v ?? 0;
    }

    /** A TCP proxy to the database that refuses connections until `open` is called. */
    async function laterProxy(databaseUrl: string) {
      const target = new URL(databaseUrl);
      const sockets: Socket[] = [];
      const server = createServer((socket) => {
        const upstream = connect(Number(target.port), target.hostname);
        sockets.push(socket, upstream);
        socket.pipe(upstream);
        upstream.pipe(socket);
        socket.on("error", () => upstream.destroy());
        upstream.on("error", () => socket.destroy());
      });
      const probe = createServer();
      await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
      const port = (probe.address() as { port: number }).port;
      await new Promise((resolve) => probe.close(resolve));
      const proxied = new URL(databaseUrl);
      proxied.port = String(port);
      return {
        url: proxied.toString(),
        open: () => server.listen(port, "127.0.0.1"),
        close: async () => {
          for (const socket of sockets) socket.destroy();
          if (server.listening) await new Promise((resolve) => server.close(resolve));
        },
      };
    }

    /** The real start path against the local feed, on virtual time that the test moves on. */
    function begin(
      env: Env,
      options: {
        periodMs?: number;
        onLine?: (line: LogLine) => void;
        ids?: string[];
        maxInFlight?: number;
        startAt?: number;
      } = {},
    ) {
      const periodMs = options.periodMs ?? 15_000;
      const ids = options.ids ?? [SOURCE];
      const origin = options.startAt ?? START;
      const clock = new VirtualClock(origin);
      const { logger: captured, lines } = captureLog();
      const logger: Logger = {
        log: (level, message, fields) => {
          captured.log(level, message, fields);
          const line = lines.at(-1);
          if (line) options.onLine?.(line);
        },
      };
      const controller = new AbortController();
      const startedAt = Date.now();
      const running = startRecorder({
        config: { ...localConfig(root), maxInFlight: options.maxInFlight ?? 2 },
        env,
        clock,
        logger,
        signal: controller.signal,
        random: () => 0,
        sources: ids.map((id) => localSource(feed.base, id, periodMs)),
        providerLimits: Object.fromEntries(
          ids.map((id) => [id, { capacity: 100, refillEveryMs: 1 }]),
        ),
        freeBytes: async () => 10,
      });
      const started = until(
        () => lines.some((line) => line.message === "recorder started"),
        "the start",
      ).then(() => Date.now() - startedAt);
      let passed = 0;
      return {
        lines,
        started,
        fetched: (id = ids[0]) =>
          lines.filter((line) => line.message === "fetched" && line.fields.source === id).length,
        to: async (seconds: number, stepMs = 1_000, pauseMs = 15) => {
          await started;
          await advance(clock, origin + seconds * 1_000, stepMs, pauseMs);
        },
        /**
         * Moves `count` slots on; each slot only after every source logged its fetch and, with
         * `indexedIn`, every recorded object is in that database's index.
         */
        slots: async (count: number, indexedIn?: string) => {
          await started;
          const done = passed;
          await advanceSlots(clock, {
            from: origin + done * periodMs,
            periodMs,
            slots: count,
            ready: async (slot) => {
              if (!fetchedAtLeast(lines, ids, done + slot + 1)) return false;
              if (!indexedIn) return true;
              const rows = new Set(await indexedFor(indexedIn, ids));
              return (await recordedObjects(root, ids)).every((id) => rows.has(id));
            },
          });
          passed += count;
        },
        stop: async () => {
          controller.abort();
          await running;
          return recordedObjects(root, ids);
        },
      };
    }

    /** Real time for index writes under way when virtual time stopped. */
    async function settled(url: string, recorded: () => Promise<string[]>): Promise<void> {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const ids = await recorded();
        const rows = new Set(await indexed(url));
        if (ids.length > 0 && ids.every((id) => rows.has(id))) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }

    const named = (lines: LogLine[], pattern: RegExp) =>
      lines.filter((line) => pattern.test(line.message));

    beforeAll(async () => {
      admin = new pg.Client({ connectionString: serverUrl });
      await admin.connect();
      feed = await startLocalFeed();
      ahead = await probeFolder("start_probe", "CREATE TABLE start_probe (id int);\n");
      broken = await probeFolder(
        "broken_probe",
        "CREATE TABLE broken_probe (id int);\nSELECT 1 / 0;\n",
      );
    });

    async function dropCreated(): Promise<void> {
      for (const name of created.splice(0)) {
        await admin?.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
      }
    }

    afterAll(async () => {
      await dropCreated();
      await admin?.end();
      await feed?.close();
      for (const dir of [ahead, broken]) if (dir) await rm(dir, { recursive: true, force: true });
    });

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "gerlines-start-db-"));
    });

    afterEach(async () => {
      await dropCreated();
      await rm(root, { recursive: true, force: true });
    });

    it("migrates at start by default, indexes every object, and migrates again at the hourly reconcile only", async () => {
      const url = await freshDatabase();
      const run = begin(
        { DATABASE_URL: url, RECORDER_MIGRATIONS_DIR: defaultMigrationsDir },
        { periodMs: 600_000 },
      );

      await run.slots(3, url);
      const atHalfHour = named(run.lines, /^migrations/).map((line) => line.fields.applied);
      await run.slots(4, url);
      const recorded = await run.stop();

      expect(atHalfHour).toEqual([versions]);
      expect(named(run.lines, /^migrations/).map((line) => line.fields.applied)).toEqual([
        versions,
        [],
      ]);
      const order = run.lines.map((line) => line.message);
      expect(order.indexOf("migrations checked")).toBeLessThan(order.indexOf("recorder started"));
      expect(run.fetched()).toBe(8);
      expect(recorded).toHaveLength(8);
      expect(await indexed(url)).toEqual(recorded);
    });

    it("applies the migrations at the first reconcile when the database comes up after a failed start run", async () => {
      const url = await freshDatabase();
      await migrateUp({ databaseUrl: url, targetVersion: previous, lockWaitMs: 10_000 });
      const proxy = await laterProxy(url);
      try {
        const run = begin(
          { DATABASE_URL: proxy.url, RECORDER_MIGRATIONS_DIR: defaultMigrationsDir },
          {
            periodMs: 600_000,
            onLine: (line) => {
              if (/^migrations not applied/.test(line.message)) proxy.open();
            },
          },
        );

        await run.to(60);
        const atMinute = await appliedNewest(url);
        await run.stop();

        expect(atMinute).toBe(newest);
        expect(named(run.lines, /^migrations/)).toEqual([
          expect.objectContaining({
            level: "warn",
            fields: { error: expect.stringMatching(/ECONNREFUSED/) },
          }),
          expect.objectContaining({
            level: "info",
            message: "migrations checked",
            fields: expect.objectContaining({ applied: [newest] }),
          }),
        ]);
      } finally {
        await proxy.close();
      }
    });

    const many = Array.from({ length: 240 }, (_, n) => `b-${n}`);
    const warnings = (lines: LogLine[]) =>
      lines.filter((line) => line.level === "warn" || line.level === "error");

    it("logs a handful of lines when ingest_run is locked at the start of 240 sources, and heals", async () => {
      const url = await freshDatabase();
      await migrateUp({ databaseUrl: url, lockWaitMs: 10_000 });
      const locker = new pg.Client({ connectionString: url });
      await locker.connect();
      await locker.query("BEGIN");
      await locker.query("LOCK TABLE ingest_run IN ACCESS EXCLUSIVE MODE");
      const lockedAt = Date.now();
      let run: ReturnType<typeof begin>;
      try {
        run = begin(
          { DATABASE_URL: url, RECORDER_MIGRATIONS_DIR: defaultMigrationsDir },
          { ids: many, periodMs: 60_000, maxInFlight: 3 },
        );
        await run.slots(2);
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, 12_000 - (Date.now() - lockedAt))),
        );
        await locker.query("COMMIT");
      } finally {
        await locker.end();
      }
      await run.slots(8);
      await until(
        async () => {
          const rows = new Set(await indexedFor(url, many));
          return (await recordedObjects(root, many)).every((id) => rows.has(id));
        },
        "the healed index",
        30_000,
      ).catch(() => undefined);
      const recorded = await run.stop();

      expect(warnings(run.lines).length).toBeLessThanOrEqual(5);
      expect(recorded).toHaveLength(many.length * 11);
      expect(await indexedFor(url, many)).toEqual(recorded);
    }, 120_000);

    it("starts 240 sources on a healthy database without a failed write or a failed reconcile", async () => {
      const url = await freshDatabase();
      await migrateUp({ databaseUrl: url, lockWaitMs: 10_000 });
      const run = begin(
        { DATABASE_URL: url, RECORDER_MIGRATIONS_DIR: defaultMigrationsDir },
        { ids: many, periodMs: 60_000, maxInFlight: 3 },
      );

      await run.slots(3, url);
      const recorded = await run.stop();

      expect(warnings(run.lines)).toEqual([]);
      expect(recorded).toHaveLength(many.length * 4);
      expect(await indexedFor(url, many)).toEqual(recorded);
    }, 120_000);

    it("keeps fetching every slot while a migration holds raw_object locked, and heals what the lock timeout refused", async () => {
      const url = await freshDatabase();
      await migrateUp({ databaseUrl: url, lockWaitMs: 10_000 });
      const ids = ["lk-a", "lk-b", "lk-c"];
      const run = begin(
        { DATABASE_URL: url, RECORDER_MIGRATIONS_DIR: defaultMigrationsDir },
        { ids, periodMs: 5_000, maxInFlight: 2 },
      );
      const fetched = () => run.lines.filter((line) => line.message === "fetched").length;
      const locker = new pg.Client({ connectionString: url });
      await locker.connect();
      let whileLocked: number;
      let lockedMs: number;
      try {
        await run.slots(6, url);
        const before = fetched();
        await locker.query("BEGIN");
        await locker.query("LOCK TABLE raw_object IN ACCESS EXCLUSIVE MODE");
        const lockedAt = Date.now();
        await run.slots(12);
        whileLocked = fetched() - before;
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, 6_000 - (Date.now() - lockedAt))),
        );
        lockedMs = Date.now() - lockedAt;
        await locker.query("COMMIT");
      } finally {
        await locker.end();
      }
      await run.slots(24);
      await until(
        async () => {
          const rows = new Set(await indexedFor(url, ids));
          return (await recordedObjects(root, ids)).every((id) => rows.has(id));
        },
        "the healed index",
        10_000,
      ).catch(() => undefined);
      const recorded = await run.stop();

      expect(lockedMs).toBeGreaterThan(5_000);
      expect(whileLocked).toBe(ids.length * 12);
      expect(
        run.lines.some(
          (line) =>
            line.message === "database index write failed, will reconcile from files" &&
            /lock timeout/.test(String(line.fields.error)),
        ),
      ).toBe(true);
      expect(run.lines.map((line) => line.message)).toContain("database index healed from files");
      expect(recorded).toHaveLength(ids.length * 43);
      expect(await indexedFor(url, ids)).toEqual(recorded);
    });

    it("indexes every day the gate refused when it opens after a restart, three days back included", async () => {
      const url = await freshDatabase();
      await migrateUp({ databaseUrl: url, targetVersion: previous, lockWaitMs: 10_000 });
      const env = {
        DATABASE_URL: url,
        RECORDER_MIGRATIONS: "check",
        RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
      };
      const sixHours = 6 * 3_600_000;
      const first = begin(env, { periodMs: sixHours });
      await first.slots(12);
      await first.stop();
      const afterRestart = START + 3 * 86_400_000 + 3_600_000;
      const second = begin(env, { periodMs: sixHours, startAt: afterRestart });
      await second.started;
      await migrateUp({ databaseUrl: url, lockWaitMs: 10_000 });
      await second.to(2 * 3_600, 60_000);
      await until(
        async () => (await indexed(url)).length === (await recordedObjects(root, [SOURCE])).length,
        "the healed index",
        20_000,
      ).catch(() => undefined);
      const recorded = await second.stop();

      const days = new Set(
        (await recordedFetches(root, SOURCE)).map((record) => record.startedAt.slice(0, 10)),
      );
      expect([...days]).toEqual(
        expect.arrayContaining(["2026-11-14", "2026-11-15", "2026-11-16", "2026-11-17"]),
      );
      expect(await indexed(url)).toEqual(recorded);
      expect((await readIndexState(root))?.unindexedSince).toBeNull();
    });

    it("indexes every day the gate refused once it opens, three days back included", async () => {
      const url = await freshDatabase();
      await migrateUp({ databaseUrl: url, targetVersion: previous, lockWaitMs: 10_000 });
      const run = begin(
        {
          DATABASE_URL: url,
          RECORDER_MIGRATIONS: "check",
          RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
        },
        { periodMs: 6 * 3_600_000 },
      );

      await run.slots(12);
      const days = new Set(
        (await recordedFetches(root, SOURCE)).map((record) => record.startedAt.slice(0, 10)),
      );
      const indexedWhileBehind = await indexed(url);
      await migrateUp({ databaseUrl: url, lockWaitMs: 10_000 });
      await run.to(3 * 86_400 + 2 * 3_600, 60_000);
      await until(
        async () => (await indexed(url)).length === (await recordedObjects(root, [SOURCE])).length,
        "the healed index",
        20_000,
      ).catch(() => undefined);
      const recorded = await run.stop();

      expect([...days].sort()).toEqual(["2026-11-14", "2026-11-15", "2026-11-16", "2026-11-17"]);
      expect(run.fetched()).toBe(14);
      expect(indexedWhileBehind).toEqual([]);
      expect(recorded).toHaveLength(14);
      expect(await indexed(url)).toEqual(recorded);
    });

    it("keeps today's warning by default on a database ahead, at start and at the first reconcile, and indexes", async () => {
      const url = await freshDatabase();
      await migrateUp({ databaseUrl: url, migrationsDir: ahead, lockWaitMs: 10_000 });
      const run = begin({ DATABASE_URL: url, RECORDER_MIGRATIONS_DIR: defaultMigrationsDir });

      await run.slots(3, url);
      const recorded = await run.stop();

      const warning = {
        level: "warn",
        message: "migrations not applied, recording continues and the index reconciles later",
        fields: { error: `applied migration ${probeVersion} start_probe has no file` },
      };
      expect(named(run.lines, /^migrations/)).toEqual([warning, warning]);
      expect(recorded).toHaveLength(4);
      expect(await indexed(url)).toEqual(recorded);
    });

    it("logs a failed migration by default at start and at the first reconcile, records, and indexes into the schema it reached", async () => {
      const url = await freshDatabase();
      const run = begin({ DATABASE_URL: url, RECORDER_MIGRATIONS_DIR: broken });

      await run.slots(3, url);
      const recorded = await run.stop();

      const failed = expect.objectContaining({
        level: "warn",
        fields: {
          error: expect.stringMatching(
            new RegExp(`migration ${probeVersion} broken_probe \\(up\\) failed: division by zero`),
          ),
        },
      });
      expect(named(run.lines, /^migrations/)).toEqual([failed, failed]);
      expect(await appliedNewest(url)).toBe(newest);
      expect(recorded).toHaveLength(4);
      expect(await indexed(url)).toEqual(recorded);
    });

    it("starts in check mode on an equal database while a migrate run holds the lock, and indexes", async () => {
      const url = await freshDatabase();
      await migrateUp({ databaseUrl: url, lockWaitMs: 10_000 });
      const holder = new pg.Client({ connectionString: url });
      await holder.connect();
      try {
        await holder.query("SELECT pg_advisory_lock($1::bigint)", [migrationLockKey]);
        const run = begin({
          DATABASE_URL: url,
          RECORDER_MIGRATIONS: "check",
          RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
        });

        const startMs = await run.started;
        await run.slots(3, url);
        const recorded = await run.stop();

        expect(startMs).toBeLessThan(3_000);
        expect(named(run.lines, /^migrations|^database schema/)).toEqual([
          {
            level: "info",
            message: "database schema checked, migrations are left to the deploy step",
            fields: expect.objectContaining({
              state: "equal",
              databaseNewest: newest,
              codeNewest: newest,
            }),
          },
        ]);
        expect(recorded).toHaveLength(4);
        expect(await indexed(url)).toEqual(recorded);
      } finally {
        await holder.end();
      }
    });

    it("starts in check mode on a database ahead and indexes", async () => {
      const url = await freshDatabase();
      await migrateUp({ databaseUrl: url, migrationsDir: ahead, lockWaitMs: 10_000 });
      const run = begin({
        DATABASE_URL: url,
        RECORDER_MIGRATIONS: "check",
        RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
      });

      await run.slots(3, url);
      const recorded = await run.stop();

      expect(named(run.lines, /^database schema/)).toEqual([
        expect.objectContaining({
          level: "info",
          fields: expect.objectContaining({ state: "ahead", unknown: [probeVersion] }),
        }),
      ]);
      expect(recorded).toHaveLength(4);
      expect(await indexed(url)).toEqual(recorded);
    });

    it("refuses the index in check mode while the database is behind, records, and heals after the deploy step", async () => {
      const url = await freshDatabase();
      await migrateUp({ databaseUrl: url, targetVersion: previous, lockWaitMs: 10_000 });
      const run = begin({
        DATABASE_URL: url,
        RECORDER_MIGRATIONS: "check",
        RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
      });

      await run.slots(3);
      const whileBehind = await recordedObjects(root, [SOURCE]);
      const indexedWhileBehind = await indexed(url);
      const newestWhileBehind = await appliedNewest(url);
      const stateWhileBehind = await readIndexState(root);
      await migrateUp({ databaseUrl: url, lockWaitMs: 10_000 });
      await run.slots(17);
      await settled(url, () => recordedObjects(root, [SOURCE]));
      const stateAfter = await readIndexState(root);
      const recorded = await run.stop();

      expect(whileBehind).toHaveLength(4);
      expect(recorded).toHaveLength(21);
      expect(indexedWhileBehind).toEqual([]);
      expect(newestWhileBehind).toBe(previous);
      expect(stateWhileBehind).toMatchObject({
        mode: "check",
        state: "closed",
        reason: "the database schema is behind this build's migrations",
        pending: [newest],
      });
      expect(stateAfter).toMatchObject({ mode: "check", state: "open", reason: null, pending: [] });
      expect(named(run.lines, /^database schema/)).toEqual([
        {
          level: "error",
          message:
            "database schema is behind this build's migrations, recording continues and index writes wait for the deploy step",
          fields: expect.objectContaining({ databaseNewest: previous, pending: [newest] }),
        },
        expect.objectContaining({
          level: "info",
          message: "database schema checked, index writes resume",
        }),
      ]);
      expect(run.lines.map((line) => line.message)).toContain("database index healed from files");
      expect(await indexed(url)).toEqual(recorded);
    });

    it("gives the deploy step migrate and migrate --check with their exit codes", async () => {
      const url = await freshDatabase();
      const command = (args: string[]) =>
        new Promise<{ code: number | null; stdout: string }>((resolve) => {
          let stdout = "";
          const proc = spawn(process.execPath, [cli, ...args], {
            env: {
              PATH: process.env.PATH ?? "",
              RECORDINGS_DIR: root,
              DATABASE_URL: url,
              RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
            },
            stdio: ["ignore", "pipe", "inherit"],
          });
          proc.stdout.on("data", (chunk) => {
            stdout += chunk;
          });
          proc.on("exit", (code) => resolve({ code, stdout }));
        });

      const behind = await command(["migrate", "--check"]);
      const applied = await command(["migrate"]);
      const equal = await command(["migrate", "--check"]);

      expect(behind.code).toBe(1);
      expect(JSON.parse(behind.stdout)).toMatchObject({ state: "behind", databaseNewest: 0 });
      expect(applied.code).toBe(0);
      expect(
        (JSON.parse(applied.stdout) as { applied: Array<{ version: number }> }).applied.map(
          (m) => m.version,
        ),
      ).toEqual(versions);
      expect(equal.code).toBe(0);
      expect(JSON.parse(equal.stdout)).toMatchObject({ state: "equal", databaseNewest: newest });
      const password = new URL(url).password;
      for (const output of [behind, applied, equal]) {
        if (password) expect(output.stdout).not.toContain(password);
      }
    });
  },
);

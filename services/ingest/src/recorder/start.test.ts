import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { defaultMigrationsDir } from "@gerlines/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Env, loadRecorderConfig, type RecorderConfig } from "../env.ts";
import { describeIndexState, type IndexState, readIndexState } from "../storage/index-state.ts";
import { LOCK_PATH } from "../storage/paths.ts";
import {
  advanceSlots,
  captureLog,
  fetchedAtLeast,
  type LocalFeed,
  type LogLine,
  localConfig,
  localSource,
  recordedObjects,
  startLocalFeed,
} from "../testing/local-feed.ts";
import { until } from "../testing/until.ts";
import { VirtualClock } from "../testing/virtual-clock.ts";
import { migrationsSetting, startRecorder } from "./start.ts";

const START = Date.parse("2026-11-14T22:00:00.000Z");
const PERIOD_MS = 15_000;
const SOURCE = "start-a";
const SETTING_REFUSED =
  "database setting refused, recording continues to disk without the database index";
const NOT_APPLIED = "migrations not applied, recording continues and the index reconciles later";
const NOT_CHECKED =
  "database schema not checked, recording continues and index writes wait for a check";

let feed: LocalFeed;
let root: string;
let refusedUrl: string;
let silentUrl: string;
let silent: Server;
const sockets: Socket[] = [];

beforeAll(async () => {
  feed = await startLocalFeed();
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const closedPort = (closed.address() as { port: number }).port;
  await new Promise((resolve) => closed.close(resolve));
  refusedUrl = `postgres://u:p@127.0.0.1:${closedPort}/gerlines_refused`;
  silent = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  silentUrl = `postgres://u:p@127.0.0.1:${(silent.address() as { port: number }).port}/gerlines_silent`;
});

afterAll(async () => {
  await feed.close();
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => silent.close(resolve));
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-start-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/**
 * Runs the recorder's real start path against the local feed for `slots` periods of virtual time, moving to
 * the next slot only after the fetch of this one was logged: the first fetch comes at the start, so a run of
 * n slots records exactly n + 1 objects.
 */
async function record(
  env: Env,
  options: { config?: RecorderConfig; slots?: number; startAt?: number } = {},
): Promise<{ lines: LogLine[]; recorded: string[]; index: IndexState | null }> {
  const from = options.startAt ?? START;
  const clock = new VirtualClock(from);
  const { logger, lines } = captureLog();
  const controller = new AbortController();
  const running = startRecorder({
    config: options.config ?? localConfig(root),
    env,
    clock,
    logger,
    signal: controller.signal,
    random: () => 0,
    sources: [localSource(feed.base, SOURCE, PERIOD_MS)],
    providerLimits: { [SOURCE]: { capacity: 100, refillEveryMs: 1 } },
    freeBytes: async () => 10,
    connectTimeoutMs: 300,
  });
  try {
    await until(() => lines.some((line) => line.message === "recorder started"), "the start");
    await advanceSlots(clock, {
      from,
      periodMs: PERIOD_MS,
      slots: options.slots ?? 3,
      ready: (slot) => fetchedAtLeast(lines, [SOURCE], slot + 1),
    });
  } finally {
    controller.abort();
    await running;
  }
  return {
    lines,
    recorded: await recordedObjects(root, [SOURCE]),
    index: await readIndexState(root),
  };
}

const about = (lines: LogLine[], pattern: RegExp) =>
  lines.filter((line) => pattern.test(line.message));

describe("migrationsSetting", () => {
  it.each([
    [{}, "apply", null],
    [{ RECORDER_MIGRATIONS: "" }, "apply", null],
    [{ RECORDER_MIGRATIONS: "apply" }, "apply", null],
    [{ RECORDER_MIGRATIONS: " check " }, "check", null],
    [
      { RECORDER_MIGRATIONS: "CHECK" },
      "check",
      'RECORDER_MIGRATIONS must be apply or check, got "CHECK"',
    ],
    [
      { RECORDER_MIGRATIONS: "yes" },
      "check",
      'RECORDER_MIGRATIONS must be apply or check, got "yes"',
    ],
  ])("reads %j as %s", (env, mode, problem) => {
    expect(migrationsSetting(env)).toEqual({ mode, dir: null, problem });
  });

  it("reads the migrations folder, trimmed", () => {
    expect(migrationsSetting({ RECORDER_MIGRATIONS_DIR: " /app/migrations " }).dir).toBe(
      "/app/migrations",
    );
  });
});

describe("the recorder's start with a database setting it refuses", () => {
  it.each([
    [
      "mysql://u@127.0.0.1:5433/x",
      "database URL must use postgres:// or postgresql://, got mysql://",
    ],
    ["not a url", "database URL is not a valid URL"],
    ["postgres://u@127.0.0.1:5433/", "database URL must name a database"],
    [
      ["postgres://gerlines:2026", "horse-battery-staple@127.0.0.1:5433/gerlines"].join("/"),
      "database URL has an @ after its host: write a / or @ in a user name or password as %2F or %40",
    ],
  ])("records %s to disk in both modes and logs the setting once", async (url, reason) => {
    for (const mode of ["apply", "check"]) {
      const { lines, recorded } = await record({
        DATABASE_URL: url,
        RECORDER_MIGRATIONS: mode,
        RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
      });

      expect(recorded).toHaveLength(4);
      expect(lines.filter((line) => line.level === "error")).toEqual([
        { level: "error", message: SETTING_REFUSED, fields: { error: reason } },
      ]);
      expect(about(lines, /migrat|schema|index write/)).toEqual([]);
      expect(JSON.stringify(lines)).not.toContain("horse-battery-staple");
      await rm(root, { recursive: true, force: true });
    }
  });

  it("records with an unknown RECORDER_DATABASE value and logs it once", async () => {
    const env = { RECORDINGS_DIR: root, RECORDER_DATABASE: "of", DATABASE_URL: refusedUrl };
    const loaded = loadRecorderConfig(env, { lenientDatabase: true });
    const config: RecorderConfig = {
      ...localConfig(root),
      database: loaded.database,
      databaseProblem: loaded.databaseProblem ?? null,
    };

    const { lines, recorded } = await record(env, { config });

    expect(loaded.database).toBe("off");
    expect(recorded).toHaveLength(4);
    expect(lines.filter((line) => line.level === "error")).toEqual([
      {
        level: "error",
        message: SETTING_REFUSED,
        fields: { error: 'RECORDER_DATABASE must be on or off, got "of"' },
      },
    ]);
  });

  it("never logs a refused value that could carry a password", () => {
    const pasted = new URL("postgres://db/gerlines");
    pasted.username = "u";
    pasted.password = "0123456789abcdef";
    const loaded = loadRecorderConfig(
      { RECORDINGS_DIR: root, RECORDER_DATABASE: pasted.href },
      { lenientDatabase: true },
    );

    expect(loaded.databaseProblem).toBe(
      "RECORDER_DATABASE must be on or off, got a value that is not a switch",
    );
    expect(migrationsSetting({ RECORDER_MIGRATIONS: pasted.href }).problem).toBe(
      "RECORDER_MIGRATIONS must be apply or check, got a value that is not a switch",
    );
  });

  it("keeps refusing an unknown RECORDER_DATABASE value for every other command", () => {
    expect(() => loadRecorderConfig({ RECORDINGS_DIR: root, RECORDER_DATABASE: "of" })).toThrow(
      "RECORDER_DATABASE must be on or off",
    );
  });
});

describe("the recorder's start with a database that refuses connections", () => {
  it("tries the migrations again at the first reconcile after a failed start run, and records", async () => {
    const { lines, recorded } = await record({
      DATABASE_URL: refusedUrl,
      RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
    });

    expect(recorded).toHaveLength(4);
    const refused = {
      level: "warn",
      message: NOT_APPLIED,
      fields: { error: expect.stringMatching(/ECONNREFUSED/) },
    };
    expect(about(lines, /^migrations/)).toEqual([refused, refused]);
    const order = lines.map((line) => line.message);
    expect(order.indexOf(NOT_APPLIED)).toBeLessThan(order.indexOf("recorder started"));
    expect(order.lastIndexOf(NOT_APPLIED)).toBeGreaterThan(order.indexOf("recorder started"));
  });

  it("checks without migrating in check mode, logs it once and records", async () => {
    const { lines, recorded } = await record({
      DATABASE_URL: refusedUrl,
      RECORDER_MIGRATIONS: "check",
      RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
    });

    expect(recorded).toHaveLength(4);
    expect(about(lines, /^migrations|^database schema/)).toEqual([
      {
        level: "warn",
        message: NOT_CHECKED,
        fields: {
          database: expect.stringMatching(/gerlines_refused$/),
          error: expect.stringMatching(/ECONNREFUSED/),
        },
      },
    ]);
  });

  it("treats an unknown RECORDER_MIGRATIONS value as check and says so once", async () => {
    const { lines, recorded } = await record({
      DATABASE_URL: refusedUrl,
      RECORDER_MIGRATIONS: "aply",
      RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
    });

    expect(recorded).toHaveLength(4);
    expect(about(lines, /^migrations|^database schema/).map((line) => line.message)).toEqual([
      "migrations setting refused, the recorder checks the schema and never migrates",
      NOT_CHECKED,
    ]);
  });

  it("refuses index writes in check mode without a migrations folder and records", async () => {
    const { lines, recorded } = await record({
      DATABASE_URL: refusedUrl,
      RECORDER_MIGRATIONS: "check",
    });

    expect(recorded).toHaveLength(4);
    expect(about(lines, /^database schema/)).toEqual([
      expect.objectContaining({
        message: NOT_CHECKED,
        fields: expect.objectContaining({
          error:
            "RECORDER_MIGRATIONS=check compares with RECORDER_MIGRATIONS_DIR, which is not set",
        }),
      }),
    ]);
  });
});

describe("the recorder's start with a database that accepts connections and never answers", () => {
  it.each([
    ["apply", NOT_APPLIED, 2],
    ["check", NOT_CHECKED, 1],
  ])(
    "gives up after the connect timeout in %s mode and records",
    async (mode, message, times) => {
      const { lines, recorded } = await record(
        {
          DATABASE_URL: silentUrl,
          RECORDER_MIGRATIONS: mode,
          RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
        },
        { slots: 2 },
      );

      expect(recorded).toHaveLength(3);
      const line = expect.objectContaining({
        level: "warn",
        message,
        fields: expect.objectContaining({ error: expect.stringMatching(/timeout/i) }),
      });
      expect(about(lines, /^migrations|^database schema/)).toEqual(Array(times).fill(line));
    },
    30_000,
  );
});

describe("the recorder's start with the database off", () => {
  it("records files only and logs nothing about the database", async () => {
    const { lines, recorded } = await record(
      { DATABASE_URL: refusedUrl, RECORDER_MIGRATIONS_DIR: defaultMigrationsDir },
      { config: { ...localConfig(root), database: "off" } },
    );

    expect(recorded).toHaveLength(4);
    expect(about(lines, /migrat|schema|database/)).toEqual([]);
  });
});

describe("the index state the recorder leaves for status and health", () => {
  const ours = { pid: process.pid, host: hostname() };

  it("is closed in check mode while the schema cannot be checked, with the reason", async () => {
    const { index } = await record({
      DATABASE_URL: refusedUrl,
      RECORDER_MIGRATIONS: "check",
      RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
    });

    expect(index).toEqual({
      ...ours,
      mode: "check",
      state: "closed",
      since: new Date(START).toISOString(),
      reason: expect.stringMatching(/^the schema check failed: connect ECONNREFUSED/),
      pending: [],
      database: expect.stringMatching(/gerlines_refused$/),
      unindexedSince: new Date(START).toISOString(),
      failingSince: new Date(START).toISOString(),
      failedWrites: expect.any(Number),
      recoveredAt: null,
    });
  });

  it("is open in the default mode and names a failed migrate run", async () => {
    const { index } = await record({
      DATABASE_URL: refusedUrl,
      RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
    });

    expect(index).toMatchObject({
      ...ours,
      mode: "apply",
      state: "open",
      reason: expect.stringMatching(/^migrations not applied: connect ECONNREFUSED/),
    });
  });

  it("says in the default mode since when index writes fail, and how many", async () => {
    const { index } = await record({
      DATABASE_URL: refusedUrl,
      RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
    });

    expect(index).toMatchObject({
      mode: "apply",
      state: "open",
      failingSince: new Date(START).toISOString(),
      failedWrites: expect.any(Number),
      recoveredAt: null,
    });
    expect(index?.failedWrites).toBeGreaterThanOrEqual(4);
    expect(describeIndexState(index, ours)).toMatch(
      /^index: open since .* \(apply mode, .*\): migrations not applied: .*; writes failing since 2026-11-14T22:00:00\.000Z \(\d+ failed\); rows missing since 2026-11-14T22:00:00\.000Z, the reconcile writes them$/,
    );
  });

  it("is refused with the reason when a database setting cannot be used", async () => {
    const { index } = await record({ DATABASE_URL: "not a url" });

    expect(index).toMatchObject({
      ...ours,
      mode: "off",
      state: "refused",
      reason: "database URL is not a valid URL",
      database: null,
    });
  });

  it("is off when the database is switched off", async () => {
    const { index } = await record(
      { DATABASE_URL: refusedUrl },
      { config: { ...localConfig(root), database: "off" } },
    );

    expect(index).toMatchObject({ ...ours, mode: "off", state: "off", reason: null });
  });

  it("keeps the oldest unindexed instant across a restart while the index stays closed", async () => {
    const env = {
      DATABASE_URL: refusedUrl,
      RECORDER_MIGRATIONS: "check",
      RECORDER_MIGRATIONS_DIR: defaultMigrationsDir,
    };

    const first = await record(env);
    const second = await record(env, { startAt: START + 2 * 86_400_000 });

    expect(first.index?.unindexedSince).toBe(new Date(START).toISOString());
    expect(second.index?.unindexedSince).toBe(new Date(START).toISOString());
  });

  it("marks the whole process unindexed when a database setting is refused", async () => {
    const { index } = await record({ DATABASE_URL: "not a url" });

    expect(index?.unindexedSince).toBe(new Date(START).toISOString());
  });

  it("is not written while another recorder holds the recordings lock", async () => {
    const at = new Date(START).toISOString();
    await writeFile(
      join(root, LOCK_PATH),
      JSON.stringify({ pid: process.pid + 1, host: hostname(), startedAt: at, heartbeatAt: at }),
    );
    const { logger, lines } = captureLog();
    const controller = new AbortController();
    const running = startRecorder({
      config: localConfig(root),
      env: { DATABASE_URL: refusedUrl, RECORDER_MIGRATIONS: "check" },
      clock: new VirtualClock(START),
      logger,
      signal: controller.signal,
      sources: [localSource(feed.base, SOURCE, PERIOD_MS)],
      connectTimeoutMs: 300,
    });
    await until(
      () => lines.some((line) => line.message === "another recorder holds the lock, waiting"),
      "the wait for the lock",
    );
    const whileWaiting = await readIndexState(root);
    controller.abort();
    await running;

    expect(whileWaiting).toBeNull();
    expect(await readIndexState(root)).toBeNull();
  });
});

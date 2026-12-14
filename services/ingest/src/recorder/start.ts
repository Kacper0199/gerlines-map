import { hostname } from "node:os";
import { checkMigrations, createDatabase, migrateUp, resolveDatabaseUrl } from "@gerlines/db";
import type { Clock } from "../clock.ts";
import { type Env, shownSetting } from "../env.ts";
import { type IndexWriter, RecorderIndex } from "../index-db.ts";
import { errorMessage, type Logger } from "../log.ts";
import { type IndexState, readIndexState, writeIndexState } from "../storage/index-state.ts";
import { RECORDER_CONNECT_TIMEOUT_MS, recorderDatabaseOptions } from "./database.ts";
import type { IndexHealth } from "./index-sink.ts";
import { type RecorderDeps, runRecorder } from "./recorder.ts";
import { SchemaGate } from "./schema-gate.ts";

export type MigrationsMode = "apply" | "check";

/** `RECORDER_MIGRATIONS` and `RECORDER_MIGRATIONS_DIR`, with the reason when the mode was not understood. */
export interface MigrationsSetting {
  readonly mode: MigrationsMode;
  readonly dir: string | null;
  readonly problem: string | null;
}

/**
 * `apply` (the default, also when empty) migrates at start and before each reconcile; `check` only
 * compares. An unknown value is taken as `check`, which never changes the schema.
 */
export function migrationsSetting(env: Env): MigrationsSetting {
  const raw = env.RECORDER_MIGRATIONS?.trim() ?? "";
  const dir = env.RECORDER_MIGRATIONS_DIR?.trim() || null;
  if (raw === "" || raw === "apply") return { mode: "apply", dir, problem: null };
  if (raw === "check") return { mode: "check", dir, problem: null };
  return {
    mode: "check",
    dir,
    problem: `RECORDER_MIGRATIONS must be apply or check, got ${shownSetting(raw)}`,
  };
}

export interface StartDeps
  extends Omit<
    RecorderDeps,
    "index" | "migrate" | "onLocked" | "reconcileIndex" | "unindexedSince" | "onIndexHealth"
  > {
  readonly env: Env;
  /** Connecting to the database, and each query of the schema check, fails after this long. */
  readonly connectTimeoutMs?: number;
}

interface RecorderDatabase {
  readonly index: IndexWriter | null;
  readonly reconcileIndex?: IndexWriter;
  readonly migrate?: () => Promise<void>;
  close(): Promise<void>;
}

const MIGRATION_LOCK_WAIT_MS = 30_000;
/** The check connects and runs two queries, each bounded by the timeout; the gate gives up after one more. */
const CHECK_TIMEOUTS = 4;

const withoutDatabase: RecorderDatabase = { index: null, close: async () => undefined };

type Reported = Omit<
  IndexState,
  "pid" | "host" | "since" | "unindexedSince" | "failingSince" | "failedWrites" | "recoveredAt"
>;

const iso = (epochMs: number | null) => (epochMs === null ? null : new Date(epochMs).toISOString());

/**
 * Keeps the latest index state and writes it to the recordings folder for `status` and `health`, only once
 * this process holds the recordings lock, so a recorder waiting for the lock never overwrites the state of
 * the one recording. Once it holds the lock it first reads the state the previous process left, so the
 * instant since which the index is incomplete survives a restart. A failed write is logged and never stops
 * recording.
 */
class IndexStateReporter {
  private reported: Reported | null = null;
  private since = "";
  private locked = false;
  private stopped = false;
  private unindexed: number | null = null;
  private failingSince: number | null = null;
  private failedWrites = 0;
  private recoveredAt: number | null = null;
  private writes: Promise<void> = Promise.resolve();
  private readonly root: string;
  private readonly clock: Clock;
  private readonly logger: Logger;

  constructor(root: string, clock: Clock, logger: Logger) {
    this.root = root;
    this.clock = clock;
    this.logger = logger;
  }

  report(next: Reported): void {
    if (this.reported?.state !== next.state) this.since = new Date(this.clock.now()).toISOString();
    this.reported = next;
    if (next.state === "refused") {
      const start = Date.parse(this.since);
      this.unindexed = Math.min(this.unindexed ?? start, start);
    }
    if (this.locked) this.flush();
  }

  /** The sink's view: since when the index is incomplete, and since when its writes fail. */
  readonly health = (health: IndexHealth): void => {
    if (this.failingSince !== null && health.failingSince === null) {
      this.recoveredAt = this.clock.now();
    }
    this.unindexed = health.unindexedSince;
    this.failingSince = health.failingSince;
    this.failedWrites = health.failedWrites;
    if (this.locked) this.flush();
  };

  /** The oldest unindexed instant the previous process left, for the sink of this one. */
  readonly inherited = (): number | null => this.unindexed;

  readonly onLocked = async (): Promise<void> => {
    const previous = await readIndexState(this.root);
    const left = previous?.unindexedSince ? Date.parse(previous.unindexedSince) : Number.NaN;
    if (Number.isFinite(left)) this.unindexed = Math.min(this.unindexed ?? left, left);
    this.locked = true;
    this.flush();
    await this.writes;
  };

  /** Waits for the writes under way and writes nothing more: the recorder has stopped. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.writes;
  }

  private flush(): void {
    if (!this.reported || this.stopped) return;
    const state: IndexState = {
      pid: process.pid,
      host: hostname(),
      since: this.since,
      ...this.reported,
      unindexedSince: iso(this.unindexed),
      failingSince: iso(this.failingSince),
      failedWrites: this.failedWrites,
      recoveredAt: iso(this.recoveredAt),
    };
    this.writes = this.writes
      .then(() => writeIndexState(this.root, state))
      .catch((error: unknown) => {
        this.logger.log("warn", "index state not written, status and health cannot show it", {
          error: errorMessage(error),
        });
      });
  }
}

function databaseLabel(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  return `${url.host}${url.pathname}`;
}

function settingRefused(
  logger: Logger,
  reporter: IndexStateReporter,
  reason: string,
): RecorderDatabase {
  logger.log(
    "error",
    "database setting refused, recording continues to disk without the database index",
    { error: reason },
  );
  reporter.report({ mode: "off", state: "refused", reason, pending: [], database: null });
  return withoutDatabase;
}

/** Runs the migrations and logs the outcome; resolves the error message, or null when they ran. */
async function applyMigrations(
  databaseUrl: string,
  migrationsDir: string,
  logger: Logger,
  connectTimeoutMs: number,
): Promise<string | null> {
  try {
    const applied = await migrateUp({
      databaseUrl,
      migrationsDir,
      lockWaitMs: MIGRATION_LOCK_WAIT_MS,
      connectTimeoutMs,
    });
    logger.log("info", "migrations checked", {
      database: databaseLabel(databaseUrl),
      applied: applied.map((m) => m.version),
    });
    return null;
  } catch (error) {
    const reason = errorMessage(error);
    logger.log(
      "warn",
      "migrations not applied, recording continues and the index reconciles later",
      { error: reason },
    );
    return reason;
  }
}

/**
 * The database side of the start, which never throws: a setting it cannot use gives no index (logged
 * once); in apply mode the migrations run at start and before every reconcile, except the one right after
 * a start run that succeeded; in check mode the index is a `SchemaGate` that compares at start and before
 * every reconcile.
 */
async function openDatabase(
  deps: StartDeps,
  reporter: IndexStateReporter,
): Promise<RecorderDatabase> {
  const { config, env, logger, clock } = deps;
  if (config.database === "off") {
    if (config.databaseProblem) return settingRefused(logger, reporter, config.databaseProblem);
    reporter.report({ mode: "off", state: "off", reason: null, pending: [], database: null });
    return withoutDatabase;
  }
  let databaseUrl: string;
  try {
    databaseUrl = resolveDatabaseUrl(env);
  } catch (error) {
    return settingRefused(logger, reporter, errorMessage(error));
  }
  const database = databaseLabel(databaseUrl);
  const timeoutMs = deps.connectTimeoutMs ?? RECORDER_CONNECT_TIMEOUT_MS;
  const setting = migrationsSetting(env);
  if (setting.problem) {
    logger.log(
      "error",
      "migrations setting refused, the recorder checks the schema and never migrates",
      { error: setting.problem },
    );
  }
  const db = createDatabase(recorderDatabaseOptions(databaseUrl, logger, timeoutMs));
  const reconcileDb = createDatabase(recorderDatabaseOptions(databaseUrl, logger, timeoutMs, 1));
  const index = new RecorderIndex(db);
  const reconcileIndex = new RecorderIndex(reconcileDb);
  const close = async () => {
    await Promise.all([db.destroy(), reconcileDb.destroy()]);
  };
  const migrationsDir = setting.dir;
  if (setting.mode === "apply") {
    const opened = (reason: string | null) =>
      reporter.report({ mode: "apply", state: "open", reason, pending: [], database });
    if (!migrationsDir) {
      opened(null);
      return { index, reconcileIndex, close };
    }
    const apply = async () => {
      const failure = await applyMigrations(databaseUrl, migrationsDir, logger, timeoutMs);
      opened(failure === null ? null : `migrations not applied: ${failure}`);
      return failure === null;
    };
    let skipNext = await apply();
    const migrate = async () => {
      if (skipNext) {
        skipNext = false;
        return;
      }
      await apply();
    };
    return { index, reconcileIndex, close, migrate };
  }
  const gate = new SchemaGate({
    index,
    clock,
    logger,
    checkTimeoutMs: CHECK_TIMEOUTS * timeoutMs,
    database,
    onState: ({ open, reason, pending }) =>
      reporter.report({
        mode: "check",
        state: open ? "open" : "closed",
        reason,
        pending,
        database,
      }),
    check: migrationsDir
      ? () => checkMigrations({ databaseUrl, migrationsDir, timeoutMs })
      : async () => {
          throw new Error(
            "RECORDER_MIGRATIONS=check compares with RECORDER_MIGRATIONS_DIR, which is not set",
          );
        },
  });
  await gate.recheck();
  return {
    index: gate,
    reconcileIndex: gate.over(reconcileIndex),
    close,
    migrate: () => gate.ensureOpen(),
  };
}

/**
 * The `run` command: the database side of the start, then the recorder until the signal aborts. No
 * database failure ends it; without the database the recorder records to disk and the index reconciles
 * from the files later. The index state is left in the recordings folder for `status` and `health`.
 */
export async function startRecorder(deps: StartDeps): Promise<void> {
  const { env: _env, connectTimeoutMs: _timeout, ...recorder } = deps;
  const reporter = new IndexStateReporter(deps.config.recordingsDir, deps.clock, deps.logger);
  const database = await openDatabase(deps, reporter);
  try {
    await runRecorder({
      ...recorder,
      index: database.index,
      onLocked: reporter.onLocked,
      unindexedSince: reporter.inherited,
      onIndexHealth: reporter.health,
      ...(database.reconcileIndex ? { reconcileIndex: database.reconcileIndex } : {}),
      ...(database.migrate ? { migrate: database.migrate } : {}),
    });
  } finally {
    await database.close();
    await reporter.stop();
  }
}

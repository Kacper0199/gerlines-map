import { mkdir, rm } from "node:fs/promises";
import { type Clock, utcDate } from "../clock.ts";
import { IRIS_PROVIDER, IrisLease } from "../db-apis/iris-lease.ts";
import type { RecorderConfig } from "../env.ts";
import { hazardSources } from "../hazards/sources.ts";
import { SweepRunner } from "../hazards/sweep-runner.ts";
import type { IndexWriter } from "../index-db.ts";
import { errorMessage, type Logger } from "../log.ts";
import { travelPlan } from "../policy/travel.ts";
import { reindexAll } from "../reindex.ts";
import {
  dbApiSources,
  type MobilithekAccess,
  PROVIDER_LIMITS,
  type ProviderLimit,
  recorderSources,
  type SourceDefinition,
} from "../sources.ts";
import { appendJsonLine, resolveInside } from "../storage/files.ts";
import { STORAGE_FORMAT_VERSION } from "../storage/frame.ts";
import { type ModeSetting, readMode } from "../storage/mode.ts";
import { EVENTS_PATH, LOCK_PATH, TMP_DIR } from "../storage/paths.ts";
import { RunLog } from "../storage/runs.ts";
import { uuidv7 } from "../uuid.ts";
import { worksSources } from "../works/sources.ts";
import { DiskGuard, type FreeBytes, statfsFreeBytes } from "./disk-guard.ts";
import { type IndexHealth, IndexSink } from "./index-sink.ts";
import { HeartbeatLock, LockLostError } from "./lock.ts";
import { ProviderGate, type ProviderLease } from "./provider-gate.ts";
import { reconcileLoop } from "./reconcile.ts";
import { Semaphore } from "./semaphore.ts";
import { type RunnerContext, SourceRunner } from "./source-runner.ts";

const JOB = "record";
const HEARTBEAT_MS = 30_000;
const LOCK_STALE_MS = 90_000;
const DISK_CHECK_MS = 60_000;
const MODE_CHECK_MS = 60_000;
/** How long a stop waits for index writes under way; under `stop_grace_period` (30 s) with room to spare. */
const INDEX_DRAIN_MS = 20_000;

export interface RecorderDeps {
  readonly config: RecorderConfig;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly index: IndexWriter | null;
  readonly signal: AbortSignal;
  readonly random?: () => number;
  readonly freeBytes?: FreeBytes;
  readonly sources?: readonly SourceDefinition[];
  readonly providerLimits?: Readonly<Record<string, ProviderLimit>>;
  readonly migrate?: () => Promise<void>;
  /** Called once the recordings lock is held, before any source starts. */
  readonly onLocked?: () => Promise<void>;
  /** The index the reconcile rewrites through, on a connection of its own; `index` when absent. */
  readonly reconcileIndex?: IndexWriter;
  /** The oldest instant a previous process left unindexed, asked once the lock is held. */
  readonly unindexedSince?: () => number | null;
  /** Sees every change of the index's health (unindexed since, failing since). */
  readonly onIndexHealth?: (health: IndexHealth) => void;
  /** How often the mode file is read. */
  readonly modeCheckMs?: number;
  readonly travelPeriods?: (runningIds: readonly string[]) => ReadonlyMap<string, number>;
}

/**
 * Every source this configuration knows. The DB API sources (IRIS, StaDa, FaSta) join only with
 * `RECORDER_DB_APIS=1`, so a recorder rebuilt from main never starts polling IRIS by accident: the IRIS
 * plan allows 60 requests per minute for the whole application, and only one poller may hold that budget.
 */
function mobilithekAccess(config: RecorderConfig): MobilithekAccess {
  const { missing, subscriptionId } = config.mobilithek;
  if (missing) return { certificate: null, subscriptionId, problem: `${missing} is empty` };
  try {
    return { certificate: config.mobilithek.openCertificate(), subscriptionId, problem: null };
  } catch (error) {
    return { certificate: null, subscriptionId, problem: errorMessage(error) };
  }
}

export function configuredSources(config: RecorderConfig): SourceDefinition[] {
  return [
    ...recorderSources({
      otdChApiKey: config.otdChApiKey,
      sncbApiKey: config.sncbApiKey,
      mobilithek: mobilithekAccess(config),
    }),
    ...(config.hazards ? hazardSources({ seedDir: config.seedDir }) : []),
    ...(config.works ? worksSources() : []),
    ...(config.dbApis
      ? dbApiSources({
          dbCredentials: config.dbCredentials,
          irisCatchUp: config.irisCatchUp ?? true,
        })
      : []),
  ];
}

/**
 * What `RECORDER_SOURCES_OFF` names: ids the recorder knows, ids it does not (typos), and how many values do not
 * look like a source id at all (a pasted URL or key), which are never shown.
 */
export interface SourcesOff {
  readonly known: readonly string[];
  readonly unknown: readonly string[];
  readonly notSourceIds: number;
}

/** A source id: lower-case words of letters and digits joined by hyphens, starting with a letter, none long. */
const SOURCE_ID_SHAPE = /^[a-z][a-z0-9]{0,15}(?:-[a-z0-9]{1,16})+$/;

export function looksLikeSourceId(value: string): boolean {
  return value.length <= 64 && SOURCE_ID_SHAPE.test(value);
}

/**
 * The `RECORDER_SOURCES_OFF` ids split into known and unknown, against every source id this code knows, the
 * groups switched off now included (`RECORDER_HAZARDS=0`, `RECORDER_DB_APIS=0`), so the rollback list stays
 * valid beside the kill switch.
 */
export function sourcesOff(config: RecorderConfig): SourcesOff {
  const every = new Set(
    [
      ...recorderSources({ otdChApiKey: null, sncbApiKey: null, mobilithek: null }),
      ...hazardSources(),
      ...worksSources(),
      ...dbApiSources({ dbCredentials: null }),
    ].map((source) => source.id),
  );
  const named = [...(config.sourcesOff ?? [])];
  const others = named.filter((id) => !every.has(id));
  return {
    known: named.filter((id) => every.has(id)),
    unknown: others.filter(looksLikeSourceId),
    notSourceIds: others.filter((value) => !looksLikeSourceId(value)).length,
  };
}

/**
 * The sources this recorder starts: the configured ones, narrowed by `RECORDER_SOURCES`, without those
 * `RECORDER_SOURCES_OFF` names (logged) and those that cannot run (`skipReason`). An id of
 * `RECORDER_SOURCES_OFF` that no source has is logged as a warning and ignored: a typo must not keep the
 * recorder, and the train history, down.
 */
export function selectSources(config: RecorderConfig, logger: Logger): SourceDefinition[] {
  const configured = configuredSources(config);
  const { unknown, notSourceIds } = sourcesOff(config);
  if (unknown.length > 0 || notSourceIds > 0) {
    logger.log("warn", "RECORDER_SOURCES_OFF names unknown source ids, ignored", {
      unknown,
      notSourceIds,
    });
  }
  return configured.filter((source) => {
    if (config.onlySources && !config.onlySources.has(source.id)) return false;
    if (config.sourcesOff?.has(source.id)) {
      logger.log("info", "source switched off", {
        source: source.id,
        reason: "RECORDER_SOURCES_OFF",
      });
      return false;
    }
    if (source.skipReason) {
      logger.log("info", "source skipped", { source: source.id, reason: source.skipReason });
      return false;
    }
    return true;
  });
}

/** The IRIS lease, logged when another process takes it from the recorder or leaves it again. */
function loggedLease(lease: IrisLease, logger: Logger): ProviderLease {
  let last: string | null = null;
  return {
    hold: async () => {
      const heldBy = await lease.hold();
      if (heldBy !== last) {
        if (heldBy) {
          logger.log("warn", "IRIS sources skipped while another process holds the lease", {
            provider: IRIS_PROVIDER,
            heldBy,
          });
        } else {
          logger.log("info", "IRIS lease taken, IRIS sources run", { provider: IRIS_PROVIDER });
        }
        last = heldBy;
      }
      return heldBy;
    },
  };
}

function every(
  deps: RecorderDeps,
  signal: AbortSignal,
  name: string,
  ms: number,
  task: () => Promise<void>,
): Promise<void> {
  const { clock, logger } = deps;
  return (async () => {
    while (!signal.aborted) {
      await clock.sleep(ms, signal);
      if (signal.aborted) break;
      try {
        await task();
      } catch (error) {
        logger.log("error", "background task failed, retrying on its next turn", {
          task: name,
          error: errorMessage(error),
        });
      }
    }
  })();
}

async function recordEvent(
  root: string,
  repaired: Set<string>,
  event: Record<string, unknown>,
): Promise<void> {
  await appendJsonLine(
    resolveInside(root, EVENTS_PATH),
    { v: STORAGE_FORMAT_VERSION, ...event },
    repaired,
  );
}

interface Session {
  readonly deps: RecorderDeps;
  readonly root: string;
  readonly startedAt: string;
  readonly runs: RunLog;
  readonly index: IndexSink;
  readonly eventFiles: Set<string>;
}

async function startRun(session: Session, source: SourceDefinition): Promise<string> {
  const { deps, runs, index, startedAt } = session;
  const runId = uuidv7(deps.clock.now());
  const crashed = await runs.closeUnfinished(source.id, JOB, startedAt);
  if (crashed.length > 0) {
    deps.logger.log("warn", "closed runs left by a crash", { source: source.id, runs: crashed });
  }
  await runs.start({
    run: runId,
    source: source.id,
    job: JOB,
    appVersion: deps.config.appVersion,
    at: startedAt,
  });
  await index.failStaleRuns(source.id, JOB, runId, new Date(startedAt));
  await index.run({
    id: runId,
    source: source.id,
    job: JOB,
    appVersion: deps.config.appVersion,
    startedAt,
    status: "running",
    finishedAt: null,
    error: null,
  });
  return runId;
}

/** What the recorder runs per source: one URL a slot, or a sweep of many documents. */
interface RecorderRunner {
  readonly source: SourceDefinition;
  readonly runId: string;
  init(): Promise<void>;
  loop(): Promise<void>;
}

async function createRunners(
  session: Session,
  sources: readonly SourceDefinition[],
  context: RunnerContext,
): Promise<RecorderRunner[]> {
  const runners: RecorderRunner[] = [];
  for (const source of sources) {
    const runId = await startRun(session, source);
    runners.push(
      source.sweep
        ? new SweepRunner(source, context, runId)
        : new SourceRunner(source, context, runId),
    );
  }
  return runners;
}

async function finishRun(
  session: Session,
  runner: RecorderRunner,
  result: PromiseSettledResult<void> | undefined,
  finishedAt: string,
): Promise<void> {
  const failed = result?.status === "rejected";
  const error = failed ? errorMessage(result.reason) : null;
  const status = failed ? "failed" : "succeeded";
  await session.runs.end({
    run: runner.runId,
    source: runner.source.id,
    status,
    at: finishedAt,
    ...(error ? { error } : {}),
  });
  await session.index.run({
    id: runner.runId,
    source: runner.source.id,
    job: JOB,
    appVersion: session.deps.config.appVersion,
    startedAt: session.startedAt,
    status,
    finishedAt,
    error,
  });
}

function diskChecker(session: Session, guard: DiskGuard): () => Promise<void> {
  const { clock, logger } = session.deps;
  return async () => {
    const change = await guard.check();
    if (!change) return;
    const detail = { freeBytes: change.freeBytes, floorBytes: guard.floorBytes };
    if (change.paused)
      logger.log("error", "recording paused: free disk space below the floor", detail);
    else logger.log("info", "recording resumed", detail);
    await recordEvent(session.root, session.eventFiles, {
      type: change.paused ? "disk-pause" : "disk-resume",
      at: new Date(clock.now()).toISOString(),
      ...detail,
    });
  };
}

/** Follows the mode file; logs and records each change, the first reading included. */
class ModeFollower {
  setting: ModeSetting | null = null;
  private readonly session: Session;

  constructor(session: Session) {
    this.session = session;
  }

  async check(): Promise<void> {
    const next = await readMode(this.session.root);
    if (this.setting?.mode === next.mode) return;
    this.setting = next;
    const { clock, logger } = this.session.deps;
    logger.log(next.mode === "full" ? "info" : "warn", "recorder mode", {
      mode: next.mode,
      reason: next.reason,
    });
    await recordEvent(this.session.root, this.session.eventFiles, {
      type: "mode",
      mode: next.mode,
      at: new Date(clock.now()).toISOString(),
      setAt: next.at,
      reason: next.reason,
    });
  }

  periodFor(travel: ReadonlyMap<string, number>): (source: SourceDefinition) => number | null {
    return (source) => {
      const mode = this.setting?.mode ?? "full";
      if (mode === "paused") return null;
      if (mode === "travel") return travel.get(source.id) ?? null;
      return source.periodMs;
    };
  }
}

/**
 * Rebuilds the index from the files, stopping between sources on abort: yesterday and today (UTC), or from
 * the day of the oldest write the index refused when that is earlier.
 */
function reconciler(
  session: Session,
  index: IndexWriter,
  sources: readonly SourceDefinition[],
): (signal: AbortSignal) => Promise<void> {
  const { deps } = session;
  return async (signal) => {
    await deps.migrate?.();
    if (signal.aborted) return;
    const yesterday = deps.clock.now() - 86_400_000;
    await reindexAll(session.root, index, sources, {
      sinceDate: utcDate(Math.min(yesterday, session.index.unindexedSince ?? yesterday)),
      signal,
    });
  };
}

function reconcileInBackground(
  session: Session,
  sources: readonly SourceDefinition[],
  signal: AbortSignal,
): Promise<void> {
  const { deps } = session;
  if (!deps.index) return Promise.resolve();
  return reconcileLoop({
    clock: deps.clock,
    signal,
    logger: deps.logger,
    sink: session.index,
    reconcile: reconciler(session, deps.reconcileIndex ?? deps.index, sources),
  });
}

async function cleanTemp(root: string): Promise<void> {
  await rm(resolveInside(root, TMP_DIR), { recursive: true, force: true });
  await mkdir(resolveInside(root, TMP_DIR), { recursive: true });
}

/** The recorder's index sink: detached, starting from what a previous process left unindexed. */
function recorderSink(deps: RecorderDeps): IndexSink {
  return new IndexSink(deps.index, deps.logger, {
    detached: true,
    now: () => deps.clock.now(),
    unindexedSince: deps.unindexedSince?.() ?? null,
    ...(deps.onIndexHealth ? { onChange: deps.onIndexHealth } : {}),
  });
}

/** Runs every source until the signal aborts, then closes each run as succeeded. */
export async function runRecorder(deps: RecorderDeps): Promise<void> {
  const { config, clock, logger } = deps;
  const root = config.recordingsDir;
  const stop = new AbortController();
  const signal = stop.signal;
  if (deps.signal.aborted) stop.abort();
  deps.signal.addEventListener("abort", () => stop.abort(), { once: true });
  await mkdir(root, { recursive: true });
  const lock = new HeartbeatLock({ root, path: LOCK_PATH, clock, staleAfterMs: LOCK_STALE_MS });
  const acquired = await lock.acquire(signal, (owner) =>
    logger.log("warn", "another recorder holds the lock, waiting", {
      pid: owner.pid,
      host: owner.host,
      heartbeatAt: owner.heartbeatAt,
    }),
  );
  if (!acquired) return;
  await cleanTemp(root);
  await deps.onLocked?.();
  let lockLost: LockLostError | null = null;
  const heartbeat = async () => {
    try {
      await lock.heartbeat();
    } catch (error) {
      if (!(error instanceof LockLostError)) throw error;
      lockLost = error;
      logger.log("error", "another writer took the recordings lock over, stopping", {
        error: error.message,
      });
      stop.abort();
    }
  };

  const sources = deps.sources ?? selectSources(config, logger);
  const session: Session = {
    deps,
    root,
    startedAt: new Date(clock.now()).toISOString(),
    runs: new RunLog(root),
    index: recorderSink(deps),
    eventFiles: new Set<string>(),
  };
  const irisLease = sources.some((source) => source.provider === IRIS_PROVIDER)
    ? new IrisLease({ root, clock })
    : null;
  const guard = new DiskGuard(root, config.diskFloorBytes, deps.freeBytes ?? statfsFreeBytes);
  const modes = new ModeFollower(session);
  const travel = (deps.travelPeriods ?? travelPlan)(sources.map((source) => source.id));
  const context = {
    root,
    userAgent: config.userAgent,
    clock,
    random: deps.random ?? Math.random,
    logger,
    index: session.index,
    gate: new ProviderGate({
      clock,
      limits: deps.providerLimits ?? PROVIDER_LIMITS,
      inFlight: new Semaphore(config.maxInFlight),
      leases: irisLease ? { [IRIS_PROVIDER]: loggedLease(irisLease, logger) } : {},
    }),
    isPaused: () => guard.paused,
    periodFor: modes.periodFor(travel),
    seedDir: config.seedDir,
    signal,
  };
  await session.index.sources(sources);
  const runners = await createRunners(session, sources, context);
  await recordEvent(root, session.eventFiles, {
    type: "recorder-start",
    at: session.startedAt,
    sources: sources.map((s) => s.id),
    appVersion: config.appVersion,
  });

  const checkDisk = diskChecker(session, guard);
  await checkDisk();
  await modes.check();
  await Promise.all(runners.map((runner) => runner.init()));
  logger.log("info", "recorder started", {
    sources: sources.map((source) => source.id),
    recordingsDir: root,
  });
  const background = [
    every(deps, signal, "heartbeat", HEARTBEAT_MS, heartbeat),
    every(deps, signal, "disk check", DISK_CHECK_MS, checkDisk),
    every(deps, signal, "mode check", deps.modeCheckMs ?? MODE_CHECK_MS, () => modes.check()),
    reconcileInBackground(session, sources, signal),
  ];
  const results = await Promise.allSettled(runners.map((runner) => runner.loop()));
  await Promise.allSettled(background);

  const finishedAt = new Date(clock.now()).toISOString();
  const lost: LockLostError | null = lockLost;
  for (const [position, runner] of runners.entries()) {
    const result = lost ? { status: "rejected" as const, reason: lost } : results[position];
    await finishRun(session, runner, result, finishedAt);
  }
  if (!(await session.index.drain(INDEX_DRAIN_MS))) {
    logger.log("warn", "index writes still under way at shutdown, the next start reconciles them");
  }
  await irisLease?.release();
  await recordEvent(root, session.eventFiles, { type: "recorder-stop", at: finishedAt });
  if (lost) throw lost;
  await lock.release();
  logger.log("info", "recorder stopped", { at: finishedAt });
}

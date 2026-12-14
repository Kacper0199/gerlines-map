import { utcDate } from "./clock.ts";
import { type CatchUpStatus, catchUpStatus, countsAsFailure } from "./db-apis/plan-catch-up.ts";
import { findGaps, type Gap, openGap } from "./gaps.ts";
import { type SweepSummary, sweepSummary } from "./hazards/sweep.ts";
import { travelPlan } from "./policy/travel.ts";
import type { SourceDefinition } from "./sources.ts";
import { readJsonLinesFile, readTextIfExists, resolveInside } from "./storage/files.ts";
import { type ModeSetting, type RecorderMode, readMode } from "./storage/mode.ts";
import { EVENTS_PATH, LOCK_PATH } from "./storage/paths.ts";
import { listSidecars, readFetchRecords } from "./storage/reader.ts";
import { type FetchRecord, isSuccess } from "./storage/sidecar.ts";
import { foldState, lastSuccessBefore } from "./storage/state.ts";

export interface DayCounts {
  attempts: number;
  stored: number;
  unchanged: number;
  notModified: number;
  failed: number;
  payloadBytes: number;
  storedBytes: number;
}

export interface SourceStatus {
  readonly source: string;
  readonly cadenceSeconds: number;
  readonly lastSuccess: string | null;
  readonly lastError: { at: string; outcome: string; status: number | null; error: string } | null;
  readonly today: DayCounts;
  readonly feedTimestamp: string | null;
  readonly feedUnchangedSeconds: number | null;
  /** For a document source with a staleness threshold: how long its payload has stayed the same. */
  readonly payloadUnchangedSeconds: number | null;
  /**
   * `held`: the current mode does not fetch this source; its time becomes a gap, not a failure.
   * `not-configured`: a sweep source whose input is missing or invalid; it fetches nothing.
   */
  readonly condition: "ok" | "failing" | "stale" | "held" | "not-configured";
  readonly heldBy: RecorderMode | null;
  readonly stale: string | null;
  readonly staleAfterSeconds: number;
  readonly openGap: { from: string; seconds: number } | null;
  readonly gaps: { from: string; to: string; seconds: number }[];
  /** For a sweep source: its plan held against its records (owed, given up, today's requests and caps). */
  readonly sweep: SweepSummary | null;
  /** For a DB Timetables plan source: the plan hours its catch-up owes and those it found not available. */
  readonly catchUp: CatchUpStatus | null;
}

export interface RecorderStatus {
  readonly at: string;
  readonly heartbeat: { at: string; ageSeconds: number; host: string } | null;
  readonly lastDiskEvent: Record<string, unknown> | null;
  readonly mode: ModeSetting;
  /** `RECORDER_SOURCES_OFF`: the ids switched off, and the ids no source has (ignored, a typo). */
  readonly sourcesOff: {
    readonly known: readonly string[];
    readonly unknown: readonly string[];
    /** Values that do not look like a source id (a pasted URL or key): counted, never shown. */
    readonly notSourceIds?: number;
  };
  /** The optional settings that were malformed and took their default, as the status command read them. */
  readonly settings: { readonly malformed: readonly MalformedSetting[] };
  readonly sources: SourceStatus[];
}

/** A malformed optional setting: the variable, what it expects and the default used; never its value. */
export interface MalformedSetting {
  readonly variable: string;
  readonly expected: string;
  readonly default: string;
}

function unknownSourcesOffLine(off: RecorderStatus["sourcesOff"]): string[] {
  const others = off.notSourceIds ?? 0;
  if (off.unknown.length === 0 && others === 0) return [];
  const ids = off.unknown.length > 0 ? off.unknown.join(", ") : "none";
  const rest =
    others > 0 ? `; and ${others} value${others === 1 ? "" : "s"} that are not source ids` : "";
  return [`RECORDER_SOURCES_OFF names unknown ids, ignored: ${ids}${rest}`];
}

/** One line naming every malformed optional setting, for `status` and `health`. */
export function formatMalformedSettings(settings: readonly MalformedSetting[]): string {
  const named = settings.map(
    (setting) => `${setting.variable} (expected ${setting.expected}, default ${setting.default})`,
  );
  return `optional settings malformed, defaults used: ${named.join(", ")}`;
}

function emptyCounts(): DayCounts {
  return {
    attempts: 0,
    stored: 0,
    unchanged: 0,
    notModified: 0,
    failed: 0,
    payloadBytes: 0,
    storedBytes: 0,
  };
}

function countRecord(counts: DayCounts, record: FetchRecord): void {
  counts.attempts += 1;
  if (record.outcome === "stored") {
    counts.stored += 1;
    counts.payloadBytes += record.bytes ?? 0;
    counts.storedBytes += record.object?.length ?? record.bytes ?? 0;
  } else if (record.outcome === "unchanged") counts.unchanged += 1;
  else if (record.outcome === "not-modified") counts.notModified += 1;
  else if (!isSuccess(record)) counts.failed += 1;
}

/** The newest failure of the source; a catch-up's expected answer (a 404 for an hour gone) is none. */
function lastErrorOf(records: readonly FetchRecord[]): SourceStatus["lastError"] {
  const failed = records.findLast(countsAsFailure);
  return failed
    ? {
        at: failed.startedAt,
        outcome: failed.outcome,
        status: failed.status,
        error: failed.error ?? "",
      }
    : null;
}

const iso = (t: number) => new Date(t).toISOString();
const seconds = (ms: number) => Math.round(ms / 1000);

const MIN_STALE_MS = 5 * 60_000;

/** How long a feed header may stand still before the source counts as stale. */
export function staleThresholdMs(source: SourceDefinition): number {
  return source.staleAfterMs ?? Math.max(MIN_STALE_MS, 3 * source.periodMs);
}

/** The cadence the current mode fetches a source at, or null when the mode holds it. */
export interface EffectiveCadence {
  readonly mode: RecorderMode;
  readonly periodMs: number | null;
}

export function effectiveCadences(
  mode: RecorderMode,
  sources: readonly SourceDefinition[],
): Map<string, EffectiveCadence> {
  const travel = travelPlan(sources.map((source) => source.id));
  const periodOf = (source: SourceDefinition): number | null => {
    if (mode === "paused") return null;
    if (mode === "travel") return travel.get(source.id) ?? null;
    return source.periodMs;
  };
  return new Map(
    sources.map((source): [string, EffectiveCadence] => [
      source.id,
      { mode, periodMs: periodOf(source) },
    ]),
  );
}

/** A document feed whose publisher renews it, so a payload that stops changing means a stalled producer. */
function watchesPayload(source: SourceDefinition): boolean {
  return source.kind === "http-document" && source.staleAfterMs !== undefined;
}

interface Unchanged {
  readonly feedMs: number | null;
  readonly payloadMs: number | null;
}

function staleness(
  source: SourceDefinition,
  periodMs: number,
  now: number,
  open: Gap | null,
  unchanged: Unchanged,
): string | null {
  if (open) return `no successful fetch for ${seconds(now - open.start)} s`;
  const threshold = Math.max(staleThresholdMs(source), 3 * periodMs);
  if (source.kind === "gtfs-rt" && unchanged.feedMs !== null && unchanged.feedMs > threshold) {
    return `feed header timestamp has not advanced for ${seconds(unchanged.feedMs)} s`;
  }
  if (unchanged.payloadMs !== null && unchanged.payloadMs > threshold) {
    return `payload has not changed for ${seconds(unchanged.payloadMs)} s`;
  }
  return null;
}

/**
 * How long a watched payload has stayed the same up to the last success: since the last stored payload, or at
 * least since the first fetch read when none of them stored one.
 */
function payloadUnchangedMs(
  source: SourceDefinition,
  live: readonly FetchRecord[],
  state: { readonly payloadSince: number | null; readonly lastSuccessAt: number | null },
): number | null {
  if (!watchesPayload(source) || state.lastSuccessAt === null) return null;
  const first = live.find(isSuccess);
  const since = state.payloadSince ?? (first ? Date.parse(first.observedAt) : null);
  return since === null ? null : state.lastSuccessAt - since;
}

async function readRecent(root: string, source: SourceDefinition, now: number, days: number) {
  const since = utcDate(now - days * 86_400_000);
  const records = await readFetchRecords(root, await listSidecars(root, source.id, since));
  records.sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const live = records.filter((record) => record.writer === "live");
  const folded = foldState(live);
  const state =
    folded.lastSuccessAt === null
      ? { ...folded, lastSuccessAt: await lastSuccessBefore(root, source.id, now) }
      : folded;
  const today = emptyCounts();
  const todayDate = utcDate(now);
  for (const record of records) {
    if (record.observedAt.startsWith(todayDate)) countRecord(today, record);
  }
  return { records, live, state, today };
}

function conditionOf(
  held: boolean,
  notConfigured: boolean,
  stale: string | null,
  failing: boolean,
): SourceStatus["condition"] {
  if (held) return "held";
  if (notConfigured) return "not-configured";
  if (stale) return "stale";
  return failing ? "failing" : "ok";
}

/** A follower fetches only when its parent shows something new: no fetch for hours is no gap. */
function followsParent(source: SourceDefinition): boolean {
  return source.sweep?.mode === "follow";
}

/**
 * A follower whose oldest owed fetch waited longer than its limit, or a periodic sweep that still owes items
 * longer than its limit after its slot began (a sweep that never finishes is not ok).
 */
function owedStaleness(sweep: SweepSummary | null, source: SourceDefinition): string | null {
  const limitMs = source.sweep?.owedStaleMs ?? 0;
  if (!sweep || limitMs <= 0 || sweep.problem) return null;
  if (sweep.mode === "periodic") {
    const age = sweep.slotAgeSeconds;
    return sweep.owed > 0 && age !== null && age * 1000 > limitMs
      ? `${sweep.owed} items still owed ${age} s after their slot began`
      : null;
  }
  if (sweep.oldestOwedSeconds === null) return null;
  return sweep.oldestOwedSeconds * 1000 > limitMs
    ? `an owed fetch has waited ${sweep.oldestOwedSeconds} s`
    : null;
}

interface Timing {
  readonly open: Gap | null;
  readonly gaps: Gap[];
  readonly staleAfterMs: number;
}

/** Gaps and the staleness threshold; a follower has neither gaps nor an open gap, only its owed age. */
function timingOf(
  source: SourceDefinition,
  records: readonly FetchRecord[],
  lastSuccessAt: number | null,
  periodMs: number,
  now: number,
  held: boolean,
): Timing {
  if (followsParent(source)) {
    return { open: null, gaps: [], staleAfterMs: source.sweep?.owedStaleMs ?? 0 };
  }
  return {
    open: held ? null : openGap(lastSuccessAt, now, periodMs),
    gaps: findGaps(
      records.filter(isSuccess).map((record) => Date.parse(record.observedAt)),
      periodMs,
    ),
    staleAfterMs: Math.max(staleThresholdMs(source), 3 * periodMs),
  };
}

export async function sourceStatus(
  root: string,
  source: SourceDefinition,
  now: number,
  days: number,
  cadence: EffectiveCadence = { mode: "full", periodMs: source.periodMs },
): Promise<SourceStatus> {
  const held = cadence.periodMs === null;
  const periodMs = cadence.periodMs ?? source.periodMs;
  const { records, live, state, today } = await readRecent(root, source, now, days);
  const sweep = source.sweep ? await sweepSummary(source, source.sweep, root, now) : null;
  const catchUp = source.catchUp
    ? catchUpStatus(live, await source.catchUp.owed(root, source.id, now))
    : null;
  const { open, gaps, staleAfterMs } = timingOf(
    source,
    records,
    state.lastSuccessAt,
    periodMs,
    now,
    held,
  );
  const unchangedMs =
    state.feedTimestampSince === null
      ? null
      : (state.lastSuccessAt ?? now) - state.feedTimestampSince;
  const payloadMs = payloadUnchangedMs(source, live, state);
  const lastError = lastErrorOf(live);
  const failing =
    lastError !== null &&
    Date.parse(lastError.at) > (state.lastSuccessAt ?? Number.NEGATIVE_INFINITY);
  const stale = held
    ? null
    : (owedStaleness(sweep, source) ??
      staleness(source, periodMs, now, open, { feedMs: unchangedMs, payloadMs }));
  return {
    source: source.id,
    cadenceSeconds: seconds(periodMs),
    lastSuccess: state.lastSuccessAt === null ? null : iso(state.lastSuccessAt),
    lastError,
    condition: conditionOf(held, sweep?.problem != null, stale, failing),
    heldBy: held ? cadence.mode : null,
    today,
    feedTimestamp: state.feedTimestamp === null ? null : iso(state.feedTimestamp * 1000),
    feedUnchangedSeconds: unchangedMs === null ? null : seconds(unchangedMs),
    payloadUnchangedSeconds: payloadMs === null ? null : seconds(payloadMs),
    stale,
    staleAfterSeconds: seconds(staleAfterMs),
    openGap: open ? { from: iso(open.start), seconds: seconds(now - open.start) } : null,
    gaps: gaps.map((gap) => ({
      from: iso(gap.start),
      to: iso(gap.end),
      seconds: seconds(gap.end - gap.start),
    })),
    sweep,
    catchUp,
  };
}

export async function recorderStatus(
  root: string,
  sources: readonly SourceDefinition[],
  now: number,
  days = 3,
  sourcesOff: RecorderStatus["sourcesOff"] = { known: [], unknown: [] },
  malformedSettings: readonly MalformedSetting[] = [],
): Promise<RecorderStatus> {
  const lockText = await readTextIfExists(resolveInside(root, LOCK_PATH));
  const lock = lockText ? (JSON.parse(lockText) as { heartbeatAt: string; host: string }) : null;
  const events = await readJsonLinesFile<Record<string, unknown>>(resolveInside(root, EVENTS_PATH));
  const disk =
    events.findLast((event) => event.type === "disk-pause" || event.type === "disk-resume") ?? null;
  const mode = await readMode(root);
  const cadences = effectiveCadences(mode.mode, sources);
  const statuses: SourceStatus[] = [];
  for (const source of sources) {
    statuses.push(await sourceStatus(root, source, now, days, cadences.get(source.id)));
  }
  return {
    at: iso(now),
    heartbeat: lock
      ? {
          at: lock.heartbeatAt,
          ageSeconds: seconds(now - Date.parse(lock.heartbeatAt)),
          host: lock.host,
        }
      : null,
    lastDiskEvent: disk,
    mode,
    sourcesOff,
    settings: { malformed: malformedSettings },
    sources: statuses,
  };
}

const MIB = 1024 * 1024;

function conditionText(status: SourceStatus): string {
  if (status.condition === "held") return `held (${status.heldBy})`;
  if (status.condition === "not-configured") return `NOT CONFIGURED, ${status.sweep?.problem}`;
  if (status.condition === "stale") return `STALE, ${status.stale}`;
  if (status.condition === "failing")
    return `FAILING, latest fetch failed at ${status.lastError?.at}`;
  return "ok";
}

function formatSweep(sweep: SweepSummary): string[] {
  if (sweep.problem) return [];
  const owed =
    sweep.oldestOwedSeconds === null
      ? `${sweep.owed} owed`
      : `${sweep.owed} owed (oldest ${sweep.oldestOwedSeconds} s)`;
  const slot = sweep.slotStart ? ` in the slot since ${sweep.slotStart}` : "";
  const requests =
    sweep.sharedRequests === null
      ? `today ${sweep.todayRequests} of ${sweep.maxPerDay} requests`
      : `today ${sweep.todayRequests} requests, ${sweep.sharedRequests} of ${sweep.maxPerDay} shared by ${sweep.sharedBy} sources`;
  return [
    `  sweep: ${sweep.candidates} items${slot}: ${sweep.done} done, ${owed}, ${sweep.gaveUp} given up, ${sweep.refused} refused; ${requests}, ${(sweep.todayBytes / MIB).toFixed(2)} of ${(sweep.maxBytesPerDay / MIB).toFixed(0)} MiB`,
    ...sweep.notes.map((note) => `  sweep input unreadable: ${note}`),
  ];
}

function formatCatchUp(catchUp: CatchUpStatus): string {
  const owed =
    catchUp.owed === 0
      ? "nothing owed"
      : `${catchUp.owed} plan hours owed, newest ${catchUp.newestOwed}, oldest ${catchUp.oldestOwed}`;
  const gone =
    catchUp.notAvailable === 0
      ? "none found not available"
      : `${catchUp.notAvailable} found not available, newest ${catchUp.newestNotAvailable}`;
  return `  catch-up: ${owed}; ${gone}`;
}

function formatSource(status: SourceStatus): string[] {
  const t = status.today;
  const lines = [
    `${status.source} (every ${status.cadenceSeconds} s, stale after ${status.staleAfterSeconds} s): ${conditionText(status)}`,
    `  last success ${status.lastSuccess ?? "never"}; feed header ${status.feedTimestamp ?? "n/a"}${status.feedUnchangedSeconds ? `, unchanged for ${status.feedUnchangedSeconds} s` : ""}${status.payloadUnchangedSeconds === null ? "" : `; payload unchanged for ${status.payloadUnchangedSeconds} s`}`,
    `  today: ${t.attempts} fetches, ${t.stored} stored, ${t.unchanged} unchanged, ${t.notModified} not modified, ${t.failed} failed; payload ${(t.payloadBytes / MIB).toFixed(1)} MiB, on disk ${(t.storedBytes / MIB).toFixed(2)} MiB`,
  ];
  if (status.sweep) lines.push(...formatSweep(status.sweep));
  if (status.catchUp) lines.push(formatCatchUp(status.catchUp));
  if (status.lastError) {
    lines.push(
      `  last error ${status.lastError.at}: ${status.lastError.outcome} ${status.lastError.status ?? ""} ${status.lastError.error}`.trimEnd(),
    );
  }
  if (status.openGap)
    lines.push(`  open gap since ${status.openGap.from} (${status.openGap.seconds} s)`);
  for (const gap of status.gaps) lines.push(`  gap ${gap.from} to ${gap.to} (${gap.seconds} s)`);
  return lines;
}

export function formatStatus(status: RecorderStatus): string {
  const header = [
    `recorder status at ${status.at}`,
    status.heartbeat
      ? `heartbeat ${status.heartbeat.at} (${status.heartbeat.ageSeconds} s ago, host ${status.heartbeat.host})`
      : "no recorder lock: the recorder is not running",
    status.lastDiskEvent
      ? `last disk event: ${JSON.stringify(status.lastDiskEvent)}`
      : "disk: no pause recorded",
    `mode: ${status.mode.mode}${status.mode.at ? ` since ${status.mode.at}` : ""}${status.mode.reason ? ` (${status.mode.reason})` : ""}`,
    ...(status.sourcesOff.known.length > 0
      ? [`switched off (RECORDER_SOURCES_OFF): ${status.sourcesOff.known.join(", ")}`]
      : []),
    ...unknownSourcesOffLine(status.sourcesOff),
    ...(status.settings.malformed.length > 0
      ? [formatMalformedSettings(status.settings.malformed)]
      : []),
  ];
  return [...header, ...status.sources.flatMap(formatSource)].join("\n");
}

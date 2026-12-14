import type { DB } from "@gerlines/db";
import { addDays } from "@gerlines/schema/service-day";
import { type Kysely, sql } from "kysely";
import { parseIrisTimetable } from "../db-apis/iris.ts";
import { IRIS_LONG_DISTANCE_COVER, type IrisStation } from "../db-apis/stations.ts";
import { RecorderIndex } from "../index-db.ts";
import { registerFoldSources } from "../realtime/fold-sources.ts";
import { IRIS_EVA_ALIASES, IRIS_SOURCE, irisRecording } from "../realtime/iris.ts";
import { compareRecords, payloadsInOrder, recordsInWindow } from "../realtime/payload-stream.ts";
import { ensureIndexed } from "../realtime/raw-index.ts";
import { dbApiSources } from "../sources.ts";
import { listDirIfExists } from "../storage/files.ts";
import type { FetchRecord } from "../storage/sidecar.ts";
import { type CauseMapRow, causeMapRows } from "./causes.ts";
import { FACILITY_PRODUCER, FacilityBook, parseFacilityList } from "./facility-states.ts";
import {
  keyFingerprint,
  NEUTRAL_KEY_MIN_LENGTH,
  NOTICE_PRODUCER,
  NoticeBook,
  type RawCounts,
} from "./iris-notices.ts";
import { applyLinks, lockNoticeDays, refreshReach } from "./link-store.ts";
import {
  claimKeyFingerprint,
  closeNotices,
  currentNotices,
  dropNeutralVersions,
  equipmentBefore,
  type GuardRefusals,
  type PayloadRow,
  recordPayloads,
  rewriteNeutralized,
  storedCauseMap,
  storedKeyFingerprint,
  upsertEquipment,
  upsertFacilityStates,
  upsertNotices,
} from "./store.ts";

export const FASTA_SOURCE = "db-fasta-facilities";

const DAY_MS = 86_400_000;
/** How far back a run looks for stored current notices it may have to close. */
const SEED_HOURS = 3;
const PAYLOAD_BATCH = 2_000;

export interface ParseOptions {
  readonly root: string;
  /** First and last UTC day (`YYYY-MM-DD`, both included), as the recorder names its day folders. */
  readonly from: string;
  readonly to: string;
  /** Limits IRIS to these station EVAs; all recorded ones when absent. */
  readonly stations?: readonly number[];
  readonly iris: boolean;
  readonly fasta: boolean;
  /**
   * Called inside the write transaction after the notice and lift rows and before the payloads are marked read;
   * a test throws here to show that a run killed between the two marks nothing read.
   */
  readonly afterRows?: () => Promise<void>;
  /** Called after every payload is read and before the write transaction starts; a test changes the map here. */
  readonly beforeWrite?: () => Promise<void>;
  /** Key of the keyed hash for neutral notices (`SIGNALS_NOTICE_KEY`); without it they are not written. */
  readonly neutralKey: Buffer | null;
}

export interface ParseReport {
  readonly payloads: Readonly<Record<string, number>>;
  readonly failedPayloads: number;
  readonly skippedRecords: number;
  readonly notices: number;
  readonly facilityRows: number;
  readonly equipment: number;
  readonly unmapped: Readonly<Record<string, number>>;
  readonly raw: RawCounts;
  /** Distinct messages of the neutral class not written because no key was given. */
  readonly neutralNotWritten: number;
  /** Stored notices of an earlier run that this run withdrew or superseded. */
  readonly closedFromEarlierRuns: number;
  /**
   * Notices the database's persons guard refused as this run wrote them: stored in the neutral class instead, or
   * left out without a keyed hash. Not zero means the parser and the cause map of the database disagree.
   */
  readonly refusedByGuard: GuardRefusals;
}

const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`);

/** The IRIS start dates the notices of UTC days may carry: a trip can start the day before or run into the next. */
function noticeDays(from: string, to: string): string[] {
  const list: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) list.push(day);
  return [addDays(from, -1), ...list, addDays(to, 1)];
}

/**
 * Why IRIS answers are not parsed without the key: their neutral notices could not be written, yet the
 * payloads would be marked read, and that mark is what later allows raw recordings to be deleted.
 */
/** Why a run with another key is refused, and what to do. */
export const otherKey = (stored: string): string =>
  `The neutral notices of this database were written with another SIGNALS_NOTICE_KEY (fingerprint ${stored.slice(0, 12)}): a run with this key would store the same notices a second time under other keys. Set the key this database was first parsed with. If that key is lost, the neutral rows can no longer be matched across runs: empty train_notice, signal_payload and signal_notice_key and parse again from the recordings that still exist.`;

export const MISSING_KEY = `SIGNALS_NOTICE_KEY is not set or shorter than ${NEUTRAL_KEY_MIN_LENGTH} characters, so IRIS answers are not parsed: their notices whose cause involves persons are stored under a keyed hash, and parsing without it would mark answers read whose notices were left out. Set the key this database was first parsed with (keep it with the database's backups), or parse lift states alone with --only fasta.`;

/** The recorded IRIS and FaSta source ids under `root`, limited to the given station EVAs. */
export async function recordedSignalSources(
  root: string,
  stations?: readonly number[],
): Promise<{ fchg: string[]; plan: string[]; fasta: string[] }> {
  const names = await listDirIfExists(root);
  const wanted = stations ? new Set(stations) : null;
  const iris = (endpoint: "fchg" | "plan") =>
    names
      .filter((name) => {
        const recording = irisRecording(name);
        return recording?.endpoint === endpoint && (!wanted || wanted.has(recording.eva));
      })
      .sort();
  return {
    fchg: iris("fchg"),
    plan: iris("plan"),
    fasta: names.includes(FASTA_SOURCE) ? [FASTA_SOURCE] : [],
  };
}

/** Source rows for the recorded ids, from the recorder's own definitions; an EVA outside the cover gets one. */
async function registerSources(db: Kysely<DB>, ids: readonly string[]): Promise<void> {
  const cover = new Map<number, IrisStation>(IRIS_LONG_DISTANCE_COVER.map((s) => [s.eva, s]));
  const stations = [...new Set(ids.flatMap((id) => irisRecording(id)?.eva ?? []))].map(
    (eva) => cover.get(eva) ?? { eva, label: `EVA ${eva}`, role: "cover" as const },
  );
  const wanted = new Set(ids);
  const definitions = dbApiSources({ dbCredentials: null }, stations).filter((d) =>
    wanted.has(d.id),
  );
  await new RecorderIndex(db).upsertSources(definitions);
  await registerFoldSources(db, ids);
}

function mergeWindows(
  ...windows: { wanted: FetchRecord[]; bySegment: Map<string, FetchRecord[]> }[]
): { wanted: FetchRecord[]; bySegment: Map<string, FetchRecord[]> } {
  const bySegment = new Map<string, FetchRecord[]>();
  for (const window of windows)
    for (const [file, list] of window.bySegment) bySegment.set(file, list);
  return { wanted: windows.flatMap((w) => w.wanted).sort(compareRecords), bySegment };
}

/**
 * Parses the IRIS and FaSta payloads recorded on the given days into `train_notice`, `facility_state` and
 * `signal_payload`. IRIS plans of the day before are read too, so the first trains of the first day carry
 * their label and planned time. Every payload is read in observation order, from the recording files only
 * (never written); the index rows of the payloads are added where missing. The notice and lift rows and then
 * the `signal_payload` rows are written in one transaction, so a payload is never marked read without its rows.
 * A second run over the same days leaves every row as it was.
 */
export async function parseRecordedDays(
  db: Kysely<DB>,
  options: ParseOptions,
  log: (line: string) => void = () => {},
): Promise<ParseReport> {
  const fingerprint = await checkKey(db, options);
  const from = dayStart(options.from);
  const to = dayStart(options.to) + DAY_MS;
  const sources = await recordedSignalSources(options.root, options.stations);
  const fchg = options.iris ? sources.fchg : [];
  const plan = options.iris ? sources.plan : [];
  const fasta = options.fasta ? sources.fasta : [];
  const all = mergeWindows(
    await recordsInWindow(options.root, [...fchg, ...fasta], from, to),
    await recordsInWindow(options.root, plan, from - DAY_MS, to),
  );
  const records = all.wanted.filter((record) => record.status === 200 && record.object);
  const skippedRecords = all.wanted.length - records.length;
  await registerSources(db, [...new Set(records.map((record) => record.source))]);
  const { indexed } = await ensureIndexed(db, records);
  log(`records ${records.length} (skipped ${skippedRecords}), indexed ${indexed.length}`);

  const books: Books = {
    notices: new NoticeBook({ neutralKey: options.neutralKey }),
    facilities: new FacilityBook(),
  };
  const stations = [
    ...new Set(
      fchg.flatMap((id) => {
        const eva = irisRecording(id)?.eva;
        return eva === undefined ? [] : [IRIS_EVA_ALIASES.get(eva) ?? eva];
      }),
    ),
  ];
  books.notices.seed(await currentNotices(db, IRIS_SOURCE, stations, from, SEED_HOURS));
  if (fasta.length > 0) books.facilities.seed(await equipmentBefore(db, from));
  const payloads: Record<string, number> = {};
  let failedPayloads = 0;
  const read: PayloadRow[] = [];
  for await (const { record, payload } of payloadsInOrder(options.root, records, all.bySegment)) {
    const row = readPayload(books, record, payload);
    if (row.error === null) payloads[row.kind] = (payloads[row.kind] ?? 0) + 1;
    else failedPayloads += 1;
    read.push(row.payload);
    if (read.length % PAYLOAD_BATCH === 0) {
      log(`payloads ${read.length}, notices ${books.notices.size}`);
    }
  }
  await options.beforeWrite?.();
  const refusedByGuard: GuardRefusals = { storedNeutral: 0, leftOut: 0, droppedOnMove: 0 };
  const written = await db.transaction().execute(async (trx) => {
    if (options.iris) {
      await lockNoticeDays(trx, noticeDays(options.from, options.to));
      await sql`LOCK TABLE cause_map IN SHARE MODE`.execute(trx);
      await checkCauseMap(trx);
    }
    if (fingerprint) await claimKey(trx, fingerprint);
    await rewriteNeutralized(trx, IRIS_SOURCE, books.notices.rewrites(), refusedByGuard);
    await dropNeutralVersions(trx, IRIS_SOURCE, books.notices.neutralKeys());
    const notices = await upsertNotices(trx, IRIS_SOURCE, books.notices.rows(), refusedByGuard);
    await closeNotices(trx, IRIS_SOURCE, books.notices.closures());
    if (options.iris) {
      const serviceDays = noticeDays(options.from, options.to);
      await applyLinks(trx, IRIS_SOURCE, serviceDays);
      await refreshReach(trx, IRIS_SOURCE, serviceDays);
    }
    const facilityRows = await upsertFacilityStates(trx, FASTA_SOURCE, books.facilities.rows());
    await upsertEquipment(trx, FASTA_SOURCE, books.facilities.seenInRun());
    await options.afterRows?.();
    await recordPayloads(trx, read);
    return { notices, facilityRows };
  });
  if (refusedByGuard.storedNeutral + refusedByGuard.leftOut + refusedByGuard.droppedOnMove > 0) {
    log(
      `the persons guard of the database refused notices as written: ${refusedByGuard.storedNeutral} stored in the neutral class, ${refusedByGuard.leftOut} left out, ${refusedByGuard.droppedOnMove} stored versions dropped instead of moved`,
    );
  }
  return {
    payloads,
    failedPayloads,
    skippedRecords,
    ...written,
    refusedByGuard,
    equipment: books.facilities.equipment,
    unmapped: books.notices.unmapped(),
    raw: books.notices.rawCounts(),
    neutralNotWritten: books.notices.neutralSkipped,
    closedFromEarlierRuns: books.notices.closures().length,
  };
}

/**
 * The fingerprint of the run's notice key, after refusing a run that would parse IRIS without a key or
 * with another key than the one this database's neutral notices were written with; null without IRIS.
 */
async function checkKey(db: Kysely<DB>, options: ParseOptions): Promise<string | null> {
  if (!options.iris) return null;
  await checkCauseMap(db);
  if (options.neutralKey === null) throw new Error(MISSING_KEY);
  const fingerprint = keyFingerprint(options.neutralKey);
  const stored = await storedKeyFingerprint(db);
  if (stored !== null && stored !== fingerprint) throw new Error(otherKey(stored));
  return fingerprint;
}

/**
 * Refuses to parse IRIS answers when the database's `cause_map` is not exactly this parser's map (every version):
 * a parser of an older or newer release would store causes by another map than the views and the API judge them by.
 * It runs before any answer is read, for a clear error, and again inside the write transaction under a share lock on
 * `cause_map`, so the map cannot change between the check and the rows written.
 */
async function checkCauseMap(db: Kysely<DB>): Promise<void> {
  const key = (row: CauseMapRow) =>
    `${row.scheme}|${row.sourceValue}|${row.mapVersion}|${row.causeCode ?? ""}`;
  const stored = (await storedCauseMap(db)).map(key).sort();
  const own = causeMapRows().map(key).sort();
  const missing = own.filter((row) => !stored.includes(row));
  const extra = stored.filter((row) => !own.includes(row));
  if (missing.length === 0 && extra.length === 0) return;
  throw new Error(
    `the cause map of this database differs from this parser's (${missing.length} rows missing, ${extra.length} rows more, for example ${[...missing, ...extra][0]}), so IRIS answers are not parsed: migrate the database to this release, or parse it with the release its migrations belong to; --only fasta parses lift states alone.`,
  );
}

/** Records the key of a first run inside the write transaction; another run that got there first wins. */
async function claimKey(db: Kysely<DB>, fingerprint: string): Promise<void> {
  const held = await claimKeyFingerprint(db, fingerprint);
  if (held !== fingerprint) throw new Error(otherKey(held ?? ""));
}

interface Books {
  readonly notices: NoticeBook;
  readonly facilities: FacilityBook;
}

/** Folds one payload into its book; a payload that does not parse is recorded with its error. */
function readPayload(
  books: Books,
  record: FetchRecord,
  payload: Buffer,
): { kind: string; error: string | null; payload: PayloadRow } {
  const observedAt = Date.parse(record.observedAt);
  const rawObjectId = record.object?.id ?? "";
  const iris = irisRecording(record.source);
  const kind = iris?.endpoint ?? "fasta";
  let counts: Record<string, number> = {};
  let error: string | null = null;
  try {
    if (iris) {
      const timetable = parseIrisTimetable(payload, iris.eva, observedAt);
      counts = {
        ...books.notices.add(iris.endpoint, timetable.stops, iris.eva, observedAt, rawObjectId),
      };
    } else {
      const { facilities, rejected } = parseFacilityList(payload);
      books.facilities.add(facilities, observedAt, rawObjectId);
      counts = { facilities: facilities.length, rejected };
    }
  } catch (failure) {
    error = (failure instanceof Error ? failure.message : String(failure)).slice(0, 200);
  }
  const producer = iris ? NOTICE_PRODUCER : FACILITY_PRODUCER;
  return {
    kind,
    error,
    payload: { rawObjectId, sourceId: record.source, observedAt, producer, counts, error },
  };
}

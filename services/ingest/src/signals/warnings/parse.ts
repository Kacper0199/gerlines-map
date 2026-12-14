import type { DB } from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import { hazardSources } from "../../hazards/sources.ts";
import { RecorderIndex } from "../../index-db.ts";
import { payloadsInOrder } from "../../realtime/payload-stream.ts";
import { ensureIndexed } from "../../realtime/raw-index.ts";
import { listDirIfExists } from "../../storage/files.ts";
import type { FetchRecord } from "../../storage/sidecar.ts";
import { type PayloadRow, recordPayloads } from "../store.ts";
import { type Confirmation, type Implausible, ImplausibleSnapshot, WarningBook } from "./book.ts";
import { parseWarningPayload } from "./feeds.ts";
import { DWD_FOLD_SOURCE, RECORDED_FEEDS, WARNING_PRODUCER } from "./model.ts";
import { type RunRecords, runRecords } from "./records.ts";
import {
  applyClosures,
  applyTextClosures,
  clearDerived,
  closeReferenced,
  expirePoliceTexts,
  insertAreas,
  insertGaps,
  markSuperseded,
  reopenReturned,
  rewriteConfirmed,
  upsertTexts,
  upsertVersions,
} from "./store.ts";

export interface WarningParseOptions {
  readonly root: string;
  /** The window of observed times, epoch ms, `from` included and `to` excluded. */
  readonly from: number;
  readonly to: number;
  /** Recorded sources to read; every warning source under `root` when absent. */
  readonly sources?: readonly string[];
  /** The instant police texts are expired against; the wall clock when absent. */
  readonly now?: number;
  /**
   * Parse a window although the payload log already holds payloads of these sources observed after its end. Closings
   * and gaps are derived in order: a window parsed after a later one does not see what the later one closed, and the
   * later window's closings are not derived again, so a warning can stay open or closed wrongly until every later
   * window is parsed again in order.
   */
  readonly allowEarlierWindow?: boolean;
  /** Called in the write transaction after the rows and before the payloads are marked read (a test throws here). */
  readonly afterRows?: () => Promise<void>;
}

export interface WarningParseReport {
  readonly payloads: Readonly<Record<string, number>>;
  readonly failedPayloads: number;
  readonly failures: readonly string[];
  readonly seedPayloads: number;
  readonly skippedRecords: number;
  readonly unregisteredRecords: number;
  readonly versions: number;
  readonly texts: number;
  readonly areas: number;
  readonly closures: Readonly<Record<string, number>>;
  readonly textClosures: number;
  /** Items read without any text (an LHP feature without a headline), summed over the window's payloads. */
  readonly itemsWithoutText: number;
  /** Items of the English DWD feed whose fields differed from the German version of the same message. */
  readonly languageMismatches: number;
  readonly policeTextsDeleted: number;
  /** Snapshots refused as implausible (payload errors), and refusals the next fetch confirmed or superseded. */
  readonly implausible: Implausible;
  /** Versions carried again after they had left: gaps within the run, and closings of earlier runs reopened. */
  readonly gaps: number;
  readonly reopened: number;
}

/** The recorded warning sources under `root` (all of them, or those asked for). */
export async function recordedWarningSources(
  root: string,
  only?: readonly string[],
): Promise<string[]> {
  const names = new Set(await listDirIfExists(root));
  return Object.keys(RECORDED_FEEDS)
    .filter((id) => names.has(id) && (!only || only.includes(id)))
    .sort();
}

/** Source rows from the recorder's own definitions, plus the fold source the two DWD languages are written under. */
async function registerSources(db: Kysely<DB>, ids: readonly string[]): Promise<void> {
  const wanted = new Set(ids);
  const definitions = hazardSources().filter((source) => wanted.has(source.id));
  const index = new RecorderIndex(db);
  await index.upsertSources(definitions);
  const dwd = hazardSources().find((source) => source.id === "dwd-cap-warnings-de");
  if (dwd && ids.some((id) => RECORDED_FEEDS[id]?.feed === "dwd_cap")) {
    await index.upsertSources([
      {
        ...dwd,
        id: DWD_FOLD_SOURCE,
        metadata: {
          ...dwd.metadata,
          name: "DWD CAP warnings for Gemeinde cells, German and English messages as one version",
        },
      },
    ]);
  }
}

/** Takes a payload read before the run as what its source carried; one that does not read leaves the one before. */
function seedFrom(
  book: WarningBook,
  record: FetchRecord,
  payload: Buffer,
  confirmAt: ReadonlyMap<string, number>,
  log: (line: string) => void,
): boolean {
  try {
    const at = Date.parse(record.observedAt);
    const id = record.object?.id ?? "";
    const items = parseWarningPayload(record.source, payload);
    book.add(record.source, items, at, id, { confirmAt: confirmAt.get(id) ?? null });
    return true;
  } catch (failure) {
    const refused = failure instanceof ImplausibleSnapshot;
    log(
      `seed payload ${record.object?.key} ${refused ? "was refused" : "does not read"}; the one before it stands`,
    );
    return false;
  }
}

/** Folds one payload of the window into the book; one that does not read is kept with its error. */
function readPayload(
  book: WarningBook,
  record: FetchRecord,
  payload: Buffer,
  confirmAt: ReadonlyMap<string, number>,
): PayloadRow {
  const at = Date.parse(record.observedAt);
  const rawObjectId = record.object?.id ?? "";
  let counts: Record<string, number> = {};
  let error: string | null = null;
  try {
    const items = parseWarningPayload(record.source, payload);
    const options = { confirmAt: confirmAt.get(rawObjectId) ?? null };
    counts = { ...book.add(record.source, items, at, rawObjectId, options) };
  } catch (failure) {
    error = (failure instanceof Error ? failure.message : String(failure)).slice(0, 300);
  }
  return {
    rawObjectId,
    sourceId: record.source,
    observedAt: at,
    producer: WARNING_PRODUCER,
    counts,
    error,
  };
}

/**
 * Parses the warning payloads observed in [from, to) into `warning_version`, `warning_text` and `warning_area`, and
 * marks them read in `signal_payload`, all in one transaction. The last snapshots each source stored before
 * `from`, however old, are read first without writing, so a message that left a slow feed between two runs is
 * closed by the second run at the payload that no longer carries it. A payload that does not read, or that the book
 * refuses as implausible, is marked with its error and changes no state (it is not taken as an empty snapshot). A
 * second run over the same window leaves every row as it was; windows parsed in order end with the rows of one run.
 */
interface Folded {
  readonly payloads: Record<string, number>;
  /** The window's payloads that did not read or were refused: raw object id, then the line the report gives. */
  readonly failures: Map<string, string>;
  readonly read: PayloadRow[];
  readonly seedPayloads: number;
  readonly itemsWithoutText: number;
}

/**
 * The payload log after the fold: refusals the book saw confirmed are read, with the instant they were confirmed;
 * refusals it saw superseded stay errors and name the fetch that superseded them.
 */
interface Settled {
  readonly payloads: Record<string, number>;
  readonly failures: string[];
  readonly read: PayloadRow[];
  /** Rows earlier runs wrote for refused payloads this run saw confirmed. */
  readonly earlier: { readonly rawObjectId: string; readonly counts: Record<string, number> }[];
  /** Rows earlier runs wrote for refused payloads this run saw superseded, with the words to add to their error. */
  readonly earlierSuperseded: { readonly rawObjectId: string; readonly suffix: string }[];
}

const confirmedCounts = (confirmation: Confirmation): Record<string, number> => ({
  ...confirmation.counts,
  confirmedAt: confirmation.at,
});

/** What a superseded refusal's error gains: the fetch after it, which did not carry the same messages. */
export const supersededSuffix = (at: number): string =>
  `; superseded by the fetch of ${new Date(at).toISOString()}`;

/**
 * Rewrites the window's refused payloads that the next fetch confirmed as read (the payload was believed from the
 * instant in `confirmedAt`), adds to the error of those the next fetch superseded, and names the payloads of either
 * kind an earlier run read, so a mass ending the next fetch confirms is no failure of the run and a refusal the next
 * fetch contradicts stays one.
 */
function settle(book: WarningBook, folded: Folded): Settled {
  const confirmations = book.confirmations();
  const supersessions = book.supersessions();
  const payloads = { ...folded.payloads };
  const inWindow = new Set<string>();
  const read = folded.read.map((row) => {
    const confirmation = confirmations.get(row.rawObjectId);
    const superseded = supersessions.get(row.rawObjectId);
    if (confirmation) {
      inWindow.add(row.rawObjectId);
      if (row.error !== null) payloads[row.sourceId] = (payloads[row.sourceId] ?? 0) + 1;
      return { ...row, counts: confirmedCounts(confirmation), error: null };
    }
    if (superseded !== undefined && row.error !== null) {
      inWindow.add(row.rawObjectId);
      return { ...row, error: `${row.error}${supersededSuffix(superseded)}` };
    }
    return row;
  });
  const earlier = [...confirmations]
    .filter(([rawObjectId]) => !inWindow.has(rawObjectId))
    .map(([rawObjectId, confirmation]) => ({ rawObjectId, counts: confirmedCounts(confirmation) }));
  const earlierSuperseded = [...supersessions]
    .filter(([rawObjectId]) => !inWindow.has(rawObjectId))
    .map(([rawObjectId, at]) => ({ rawObjectId, suffix: supersededSuffix(at) }));
  const failures = [...folded.failures]
    .filter(([rawObjectId]) => !confirmations.has(rawObjectId))
    .map(([rawObjectId, line]) => {
      const superseded = supersessions.get(rawObjectId);
      return superseded === undefined ? line : `${line}${supersededSuffix(superseded)}`;
    });
  return { payloads, failures, read, earlier, earlierSuperseded };
}

/** Replays the payloads before the window into the book's state, then folds the window's payloads in order. */
async function fold(
  book: WarningBook,
  options: WarningParseOptions,
  run: RunRecords,
  readable: ReadonlySet<string | undefined>,
  indexed: readonly FetchRecord[],
  log: (line: string) => void,
): Promise<Folded> {
  const folded: Folded = {
    payloads: {},
    failures: new Map(),
    read: [],
    seedPayloads: 0,
    itemsWithoutText: 0,
  };
  let seedPayloads = 0;
  let itemsWithoutText = 0;
  const ordered = payloadsInOrder(options.root, [...run.seed, ...indexed], run.bySegment);
  for await (const { record, payload } of ordered) {
    if (Date.parse(record.observedAt) < options.from) {
      if (seedFrom(book, record, payload, run.confirmAt, log)) seedPayloads += 1;
      continue;
    }
    if (!readable.has(record.object?.id)) continue;
    const row = readPayload(book, record, payload, run.confirmAt);
    if (row.error === null) {
      folded.payloads[record.source] = (folded.payloads[record.source] ?? 0) + 1;
    } else folded.failures.set(row.rawObjectId, `${record.object?.key}: ${row.error}`);
    itemsWithoutText += row.counts.withoutText ?? 0;
    folded.read.push(row);
  }
  book.confirmDue(options.to - 1);
  return { ...folded, seedPayloads, itemsWithoutText };
}

/** Refuses a window when the payload log already holds payloads of these sources observed at or after its end. */
export async function refuseEarlierWindow(
  db: Kysely<DB>,
  sources: readonly string[],
  to: number,
): Promise<void> {
  const later = await sql<{ source_id: string; latest: Date }>`
    SELECT source_id, max(observed_at) AS latest FROM signal_payload
     WHERE producer = ${WARNING_PRODUCER} AND source_id = ANY(${sources}::text[]) AND observed_at >= ${new Date(to)}
     GROUP BY 1 ORDER BY 1`.execute(db);
  if (later.rows.length === 0) return;
  const list = later.rows
    .map((row) => `${row.source_id} up to ${row.latest.toISOString()}`)
    .join(", ");
  throw new Error(
    `the payload log already holds payloads observed after this window (${list}): windows are parsed in order, so this run would not see what those payloads closed and they would not be derived again; parse the later windows again after this one, or pass --allow-earlier-window`,
  );
}

/** Writes the run's rows, then the payload log, in one transaction; returns the police texts deleted and reopenings. */
async function write(
  db: Kysely<DB>,
  book: WarningBook,
  options: WarningParseOptions,
  settled: Settled,
): Promise<{ policeTextsDeleted: number; reopened: number }> {
  return db.transaction().execute(async (trx) => {
    const versions = book.versionRows();
    await upsertVersions(trx, versions);
    await insertAreas(trx, book.areaRows());
    await upsertTexts(trx, book.textRows());
    await clearDerived(trx, book.derivedVersions(), options.from);
    const reopened = await reopenReturned(trx, versions, options.from);
    await insertGaps(trx, book.gaps());
    await applyClosures(trx, book.closures());
    await closeReferenced(trx, book.touchedMessages());
    await applyTextClosures(trx, book.textClosures());
    const policeTextsDeleted = await expirePoliceTexts(trx, options.now ?? Date.now());
    await options.afterRows?.();
    await recordPayloads(trx, settled.read);
    await rewriteConfirmed(trx, settled.earlier);
    await markSuperseded(trx, settled.earlierSuperseded);
    return { policeTextsDeleted, reopened };
  });
}

/**
 * Parses the warning payloads observed in [from, to) into `warning_version`, `warning_text`, `warning_area` and
 * `warning_gap`, and marks them read in `signal_payload`, all in one transaction. The last snapshots each source
 * stored before `from`, however old, are replayed first without writing, so a message that left a slow feed between
 * two runs is closed by the second run at the payload that no longer carries it. A payload that does not read, or
 * that the book refuses as implausible, is marked with its error and changes no state (it is not taken as an empty
 * snapshot). A second run over the same window leaves every row as it was; windows parsed in order end with the
 * rows of one run over all of them.
 */
export async function parseRecordedWarnings(
  db: Kysely<DB>,
  options: WarningParseOptions,
  log: (line: string) => void = () => {},
): Promise<WarningParseReport> {
  const sources = await recordedWarningSources(options.root, options.sources);
  if (!options.allowEarlierWindow) await refuseEarlierWindow(db, sources, options.to);
  const run = await runRecords(options.root, sources, options.from, options.to);
  await registerSources(db, sources);
  const { indexed, unregistered } = await ensureIndexed(db, run.window);
  const readable = new Set(indexed.map((record) => record.object?.id));
  log(
    `seed ${run.seed.length}, window ${run.window.length} (skipped ${run.skipped}), indexed ${indexed.length}`,
  );
  const book = new WarningBook(options.from);
  const folded = await fold(book, options, run, readable, indexed, log);
  const settled = settle(book, folded);
  const written = await write(db, book, options, settled);
  const byReason: Record<string, number> = {};
  for (const closure of book.closures())
    byReason[closure.reason] = (byReason[closure.reason] ?? 0) + 1;
  return {
    payloads: settled.payloads,
    failedPayloads: settled.failures.length,
    failures: settled.failures,
    seedPayloads: folded.seedPayloads,
    skippedRecords: run.skipped,
    unregisteredRecords: unregistered.length,
    versions: book.versionRows().length,
    texts: book.textRows().length,
    areas: book.areaRows().length,
    closures: byReason,
    textClosures: book.textClosures().length,
    itemsWithoutText: folded.itemsWithoutText,
    languageMismatches: book.languageMismatches,
    policeTextsDeleted: written.policeTextsDeleted,
    implausible: book.implausible,
    gaps: book.gaps().length,
    reopened: written.reopened,
  };
}

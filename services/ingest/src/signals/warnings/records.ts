import { compareRecords } from "../../realtime/payload-stream.ts";
import { PATCH_ENCODING } from "../../storage/frame.ts";
import { listSidecars, readFetchRecords, type SidecarFile } from "../../storage/reader.ts";
import type { FetchRecord } from "../../storage/sidecar.ts";

/** How many stored payloads before a run each source replays, however old they are. */
export const SEED_PAYLOADS = 3;

const DAY_MS = 86_400_000;

export interface RunRecords {
  /** Stored payloads before the window: the last `SEED_PAYLOADS` of each source, in observation order. */
  readonly seed: FetchRecord[];
  /** Stored payloads observed in the window, in observation order. */
  readonly window: FetchRecord[];
  /** Fetches observed in the window that stored nothing (not modified, unchanged, errors). */
  readonly skipped: number;
  /** Every record of each segment file read, so a payload decodes against the frames before it. */
  readonly bySegment: Map<string, FetchRecord[]>;
  /**
   * For a stored payload whose source's next successful fetch stored nothing (not modified, unchanged), the
   * instant of that fetch: it saw the same content again.
   */
  readonly confirmAt: Map<string, number>;
}

const SAME_CONTENT = new Set(["unchanged", "not-modified"]);
const SUCCESS = new Set(["stored", ...SAME_CONTENT]);

/** Each stored payload's next successful fetch of the same source, when that fetch saw the same content. */
function sameContentAfter(records: readonly FetchRecord[], into: Map<string, number>): void {
  const ordered = records
    .filter((record) => SUCCESS.has(record.outcome))
    .sort((a, b) => observed(a) - observed(b));
  ordered.forEach((record, index) => {
    const next = ordered[index + 1];
    const id = record.object?.id;
    if (id && isStored(record) && next && SAME_CONTENT.has(next.outcome))
      into.set(id, observed(next));
  });
}

const observed = (record: FetchRecord): number => Date.parse(record.observedAt);

const isStored = (record: FetchRecord): boolean =>
  record.status === 200 &&
  record.object !== undefined &&
  record.object.encoding === PATCH_ENCODING &&
  Boolean(record.object.file);

/**
 * The recorded payloads a run over [from, to) reads. The window's days are read whole; before them the day files of
 * each source are read backwards until it has `SEED_PAYLOADS` stored payloads before `from`, however long ago, so
 * a run knows what a slow feed carried when it starts.
 */
export async function runRecords(
  root: string,
  sources: readonly string[],
  from: number,
  to: number,
): Promise<RunRecords> {
  const firstDay = new Date(from - DAY_MS).toISOString().slice(0, 10);
  const lastDay = new Date(to + DAY_MS).toISOString().slice(0, 10);
  const seed: FetchRecord[] = [];
  const window: FetchRecord[] = [];
  const bySegment = new Map<string, FetchRecord[]>();
  const confirmAt = new Map<string, number>();
  let skipped = 0;
  let seen: FetchRecord[] = [];
  const keep = (records: readonly FetchRecord[]): void => {
    seen.push(...records);
    for (const record of records) {
      const file = record.object?.file;
      if (!file || record.object?.encoding !== PATCH_ENCODING) continue;
      const list = bySegment.get(file) ?? [];
      list.push(record);
      bySegment.set(file, list);
    }
  };
  for (const source of sources) {
    seen = [];
    const sidecars = await listSidecars(root, source);
    const recent = sidecars.filter((s) => s.date >= firstDay && s.date <= lastDay);
    const records = await readFetchRecords(root, recent);
    keep(records);
    for (const record of records) {
      const at = observed(record);
      if (at < from || at >= to) continue;
      if (isStored(record)) window.push(record);
      else skipped += 1;
    }
    seed.push(...(await lastBefore(root, sidecars, records, from, keep)));
    sameContentAfter(seen, confirmAt);
  }
  return {
    seed: seed.sort(compareRecords),
    window: window.sort(compareRecords),
    skipped,
    bySegment,
    confirmAt,
  };
}

/** The last stored payloads before `from`, reading older day files of the source until there are enough. */
async function lastBefore(
  root: string,
  sidecars: readonly SidecarFile[],
  recent: readonly FetchRecord[],
  from: number,
  keep: (records: readonly FetchRecord[]) => void,
): Promise<FetchRecord[]> {
  const firstDay = new Date(from - DAY_MS).toISOString().slice(0, 10);
  let found = recent.filter((record) => isStored(record) && observed(record) < from);
  const older = sidecars.filter((s) => s.date < firstDay).reverse();
  for (const sidecar of older) {
    if (found.length >= SEED_PAYLOADS) break;
    const records = await readFetchRecords(root, [sidecar]);
    keep(records);
    found = [...records.filter(isStored), ...found];
  }
  return found.sort(compareRecords).slice(-SEED_PAYLOADS);
}

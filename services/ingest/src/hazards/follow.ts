import { utcDate } from "../clock.ts";
import { errorMessage } from "../log.ts";
import { PATCH_ENCODING } from "../storage/frame.ts";
import { listSidecars, readFetchRecords, readSegmentPayloads } from "../storage/reader.ts";
import type { FetchRecord } from "../storage/sidecar.ts";

export interface ParentPayload {
  readonly record: FetchRecord;
  readonly payload: Buffer;
}

export interface ParentRead {
  readonly payloads: readonly ParentPayload[];
  readonly problems: readonly string[];
}

async function liveRecords(root: string, parent: string, sinceMs: number): Promise<FetchRecord[]> {
  const sidecars = (await listSidecars(root, parent, utcDate(sinceMs))).filter(
    (file) => !file.path.includes(".backfill.") && !file.path.includes(".archive."),
  );
  return (await readFetchRecords(root, sidecars)).filter((record) => record.writer === "live");
}

/**
 * The payloads a parent source stored as valid (`stored`, so its own body check passed) at or after
 * `sinceMs`, decoded from its segments in order; `newestOnly` keeps the latest one. Invalid payloads are
 * decoded only as the bases of later frames and never returned. A segment that cannot be read is named
 * in `problems` and skipped, so one damaged file does not hide the others.
 */
export async function readParentPayloads(
  root: string,
  parent: string,
  sinceMs: number,
  newestOnly = false,
): Promise<ParentRead> {
  const records = await liveRecords(root, parent, sinceMs);
  const valid = records
    .filter(
      (record) =>
        record.outcome === "stored" &&
        record.object?.encoding === PATCH_ENCODING &&
        Date.parse(record.observedAt) >= sinceMs,
    )
    .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const wanted = new Set(
    (newestOnly ? valid.slice(-1) : valid).map((record) => record.object?.key),
  );
  const segments = [
    ...new Set(
      valid.flatMap((record) =>
        wanted.has(record.object?.key) ? [record.object?.file ?? ""] : [],
      ),
    ),
  ];
  const payloads: ParentPayload[] = [];
  const problems: string[] = [];
  for (const segment of segments) {
    try {
      for await (const item of readSegmentPayloads(root, segment, records)) {
        if (wanted.has(item.record.object?.key)) payloads.push(item);
        if (newestOnly && payloads.length === wanted.size) break;
      }
    } catch (error) {
      problems.push(`${segment}: ${errorMessage(error)}`);
    }
  }
  payloads.sort((a, b) => Date.parse(a.record.observedAt) - Date.parse(b.record.observedAt));
  return { payloads, problems };
}

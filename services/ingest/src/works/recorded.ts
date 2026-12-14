import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { listSidecars, readFetchRecords, readSegmentPayloads } from "../storage/reader.ts";
import { WORKS_SOURCE_IDS, type WorksSourceId } from "./sources.ts";
import type { WorksReading } from "./store.ts";

const DAY_MS = 86_400_000;

/** Every answer of a source the recorder stored or saw again unchanged in [from, to), in the order it was observed. */
export async function* recordedReadings(
  root: string,
  source: WorksSourceId,
  from: number,
  to: number,
): AsyncGenerator<WorksReading> {
  const since = new Date(from - 2 * DAY_MS).toISOString().slice(0, 10);
  const records = await readFetchRecords(root, await listSidecars(root, source, since));
  const held = new Map<string, Buffer>();
  const segments = new Set(records.flatMap((record) => record.object?.file ?? []));
  for (const segment of segments) {
    for await (const { record, payload } of readSegmentPayloads(root, segment, records)) {
      if (record.object) held.set(record.object.key, payload);
    }
  }
  const answers = records
    .filter(({ outcome }) => outcome === "stored" || outcome === "unchanged")
    .filter(({ observedAt }) => Date.parse(observedAt) >= from && Date.parse(observedAt) < to)
    .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  for (const record of answers) {
    const payload = held.get(record.object?.key ?? record.sameAs ?? "");
    if (payload) yield { source, observedAt: record.observedAt, payload };
  }
}

const SAMPLE_NAME = /^([a-z-]+)\.(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2}\.\d{3}Z)\.json$/;

/** The answers `sample.ts` saved, each observed at the time its name holds. */
export async function* sampledReadings(directory: string): AsyncGenerator<WorksReading> {
  for (const name of (await readdir(directory)).sort()) {
    const match = SAMPLE_NAME.exec(name);
    const source = WORKS_SOURCE_IDS.find((id) => id === match?.[1]);
    if (!match || !source) continue;
    const observedAt = `${match[2]}:${match[3]}:${match[4]}`;
    yield { source, observedAt, payload: await readFile(join(directory, name)) };
  }
}

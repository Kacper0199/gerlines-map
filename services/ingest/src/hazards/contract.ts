import { isRecord } from "../guards.ts";
import { errorMessage } from "../log.ts";

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_RECORD = 0x06054b50;
const END_RECORD_BYTES = 22;
const CENTRAL_HEADER_BYTES = 46;
const MAX_COMMENT_BYTES = 0xffff;
const ZIP64_COUNT = 0xffff;
const ZIP64_OFFSET = 0xffffffff;

function findEndRecord(body: Buffer): number {
  const last = body.length - END_RECORD_BYTES;
  const first = Math.max(0, last - MAX_COMMENT_BYTES);
  for (let at = last; at >= first; at -= 1) {
    if (
      body.readUInt32LE(at) === END_RECORD &&
      at + END_RECORD_BYTES + body.readUInt16LE(at + 20) === body.length
    ) {
      return at;
    }
  }
  return -1;
}

type Walk = { names: string[] | null } | { problem: string };

/** The member names of a whole zip archive (null for zip64, accepted unread), or why it is not one. */
function walkZip(body: Buffer): Walk {
  if (body.length < END_RECORD_BYTES) return { problem: "payload is not a zip archive: too short" };
  const signature = body.readUInt32LE(0);
  if (signature !== LOCAL_HEADER && signature !== END_RECORD) {
    return { problem: "payload is not a zip archive: no zip signature at its start" };
  }
  const end = findEndRecord(body);
  if (end < 0) {
    return { problem: "zip archive has no end of central directory record (cut or damaged)" };
  }
  const entries = body.readUInt16LE(end + 10);
  const size = body.readUInt32LE(end + 12);
  const offset = body.readUInt32LE(end + 16);
  if (entries === ZIP64_COUNT || offset === ZIP64_OFFSET) return { names: null };
  if (offset + size > end) return { problem: "zip central directory reaches past its end record" };
  const names: string[] = [];
  let at = offset;
  for (let index = 0; index < entries; index += 1) {
    if (at + CENTRAL_HEADER_BYTES > end || body.readUInt32LE(at) !== CENTRAL_HEADER) {
      return { problem: `zip central directory entry ${index} of ${entries} is missing` };
    }
    const nameBytes = body.readUInt16LE(at + 28);
    const next =
      at +
      CENTRAL_HEADER_BYTES +
      nameBytes +
      body.readUInt16LE(at + 30) +
      body.readUInt16LE(at + 32);
    if (next > end) {
      return { problem: `zip central directory entry ${index} reaches past its end record` };
    }
    names.push(
      body.toString("utf8", at + CENTRAL_HEADER_BYTES, at + CENTRAL_HEADER_BYTES + nameBytes),
    );
    at = next;
  }
  return { names };
}

/**
 * Why `body` is not a whole zip archive whose members all end with `memberSuffix`, or null when it is. Reads the
 * end record and walks the central directory without inflating anything, so a cut download or an HTML error page
 * served with status 200 is caught. A zip64 archive is accepted on its first signature alone.
 */
export function zipProblem(body: Buffer, memberSuffix: string): string | null {
  const walk = walkZip(body);
  if ("problem" in walk) return walk.problem;
  const foreign = walk.names?.find((name) => !name.endsWith(memberSuffix));
  return foreign === undefined ? null : `zip member ${foreign} does not end with ${memberSuffix}`;
}

/** The member names of a zip archive `zipProblem` accepted; empty for a zip64 archive. */
export function zipMemberNames(body: Buffer): string[] {
  const walk = walkZip(body);
  return "names" in walk ? (walk.names ?? []) : [];
}

type Parsed = { ok: true; value: unknown } | { ok: false; problem: string };

function parse(body: Buffer): Parsed {
  try {
    return { ok: true, value: JSON.parse(body.toString("utf8")) };
  } catch (error) {
    return { ok: false, problem: `payload is not JSON: ${errorMessage(error)}` };
  }
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function arrayOf(
  body: Buffer,
  item: (value: Record<string, unknown>) => string | null,
): { items: unknown[] } | { problem: string } {
  const parsed = parse(body);
  if (!parsed.ok) return { problem: parsed.problem };
  if (!Array.isArray(parsed.value)) return { problem: "payload is not a JSON array" };
  for (const [index, value] of parsed.value.entries()) {
    const problem = isRecord(value) ? item(value) : "is not an object";
    if (problem) return { problem: `item ${index} ${problem}` };
  }
  return { items: parsed.value };
}

/** NINA `mapData.json`: a list of warnings, each with its id and version (the list may be empty). */
export function ninaMapDataProblem(body: Buffer): string | null {
  const result = arrayOf(body, (warning) => {
    if (!isText(warning.id)) return "has no id";
    return Number.isFinite(warning.version) ? null : "has no numeric version";
  });
  return "problem" in result ? result.problem : null;
}

/** LHP PublicAPI GeoJSON: a successful FeatureCollection with the `updated` time its attribution must show. */
export function lhpCollectionProblem(body: Buffer): string | null {
  const parsed = parse(body);
  if (!parsed.ok) return parsed.problem;
  const collection = parsed.value;
  if (!isRecord(collection) || collection.type !== "FeatureCollection") {
    return "payload is not a GeoJSON FeatureCollection";
  }
  if (collection.status !== "success")
    return `LHP answered with status ${String(collection.status)}`;
  if (!Array.isArray(collection.features)) return "LHP collection has no features list";
  return isText(collection.updated) ? null : "LHP collection has no updated time";
}

const hasCurrentMeasurement = (station: Record<string, unknown>): boolean =>
  Array.isArray(station.timeseries) &&
  station.timeseries.some((series) => isRecord(series) && isRecord(series.currentMeasurement));

/** PEGELONLINE `stations.json` with time series: gauges by uuid, at least one with its current measurement. */
export function pegelonlineProblem(body: Buffer): string | null {
  const result = arrayOf(body, (station) => (isText(station.uuid) ? null : "has no uuid"));
  if ("problem" in result) return result.problem;
  if (result.items.length === 0) return "PEGELONLINE returned no stations";
  return result.items.some((station) => isRecord(station) && hasCurrentMeasurement(station))
    ? null
    : "no station carries a current measurement (is includeTimeseries=true missing?)";
}

/** DWD thermal hazard index `gt.json`: the update time and the list of cities. */
export function heatIndexProblem(body: Buffer): string | null {
  const parsed = parse(body);
  if (!parsed.ok) return parsed.problem;
  if (!isRecord(parsed.value)) return "payload is not a JSON object";
  if (!isText(parsed.value.last_update)) return "thermal hazard index has no last_update";
  return Array.isArray(parsed.value.content) ? null : "thermal hazard index has no content list";
}

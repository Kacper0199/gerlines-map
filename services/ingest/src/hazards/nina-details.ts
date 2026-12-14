import { isRecord } from "../guards.ts";
import { readParentPayloads } from "./follow.ts";
import type { SweepItem, SweepPlan, SweepPlanInput } from "./sweep.ts";

export const NINA_HOST = "warnung.bund.de";
const NINA_ORIGIN = `https://${NINA_HOST}`;
const DETAIL_PATH = "/api31/warnings/";

/**
 * A NINA warning id as the map data carries it (`mow.DE-BW-HN-W282-20261112-001`): a lowercase feed prefix,
 * a dot, then letters, digits, dots, underscores and hyphens, at most 160 characters, never two dots in a
 * row. Nothing else becomes part of a request path.
 */
const WARNING_ID = /^[a-z]{2,10}\.[A-Za-z0-9][A-Za-z0-9._-]{0,148}$/;
const MAX_VERSION = 1_000_000;

const ARCHIVE_PATH = "/api31/archive/alerts/";

export const DETAIL_KINDS = [".json", ".geojson"] as const;
export type DetailKind = (typeof DETAIL_KINDS)[number];

export function isWarningId(id: unknown): id is string {
  return typeof id === "string" && WARNING_ID.test(id) && !id.includes("..");
}

function isVersion(version: unknown): version is number {
  return (
    Number.isInteger(version) && (version as number) >= 0 && (version as number) <= MAX_VERSION
  );
}

/**
 * The detail URL of a validated id: the host and path prefix are fixed, the id is the only variable part,
 * and the URL is refused unless it parses back to exactly that path on that host.
 */
export function detailUrl(id: string, kind: DetailKind): string {
  if (!isWarningId(id)) throw new Error("not a NINA warning id");
  const url = new URL(`${DETAIL_PATH}${id}${kind}`, NINA_ORIGIN);
  if (
    url.origin !== NINA_ORIGIN ||
    url.pathname !== `${DETAIL_PATH}${id}${kind}` ||
    url.search !== ""
  ) {
    throw new Error("NINA detail URL left its path");
  }
  return url.toString();
}

/**
 * Where NINA serves the detail of a warning that left the live set (a Cancel did on 2026-11-13): the only
 * target a detail request may be redirected to, derived from the same validated id.
 */
export function archiveUrl(id: string, kind: DetailKind): string {
  if (!isWarningId(id)) throw new Error("not a NINA warning id");
  const url = new URL(`${ARCHIVE_PATH}${id}`, NINA_ORIGIN);
  url.searchParams.set("contentType", kind.slice(1));
  if (url.origin !== NINA_ORIGIN || url.pathname !== `${ARCHIVE_PATH}${id}`) {
    throw new Error("NINA archive URL left its path");
  }
  return url.toString();
}

export interface MapWarning {
  readonly id: string;
  readonly version: number;
  readonly since: number;
}

export interface MapWarnings {
  readonly warnings: readonly MapWarning[];
  readonly refused: number;
}

/** The (id, version) pairs of NINA map data payloads in order of first sighting; malformed items are refused. */
export function mapWarnings(
  payloads: readonly { readonly at: number; readonly body: Buffer }[],
): MapWarnings {
  const seen = new Map<string, MapWarning>();
  let refused = 0;
  for (const { at, body } of payloads) {
    let items: unknown;
    try {
      items = JSON.parse(body.toString("utf8"));
    } catch {
      continue;
    }
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const id = (item as { id?: unknown } | null)?.id;
      const version = (item as { version?: unknown } | null)?.version;
      if (!isWarningId(id) || !isVersion(version)) {
        refused += 1;
        continue;
      }
      const key = `${id} ${version}`;
      if (!seen.has(key)) seen.set(key, { id, version, since: at });
    }
  }
  return { warnings: [...seen.values()], refused };
}

function parseJson(body: Buffer): { value: unknown } | { problem: string } {
  try {
    return { value: JSON.parse(body.toString("utf8")) };
  } catch {
    return { problem: "payload is not JSON" };
  }
}

/** The detail document must be the warning that was asked for. */
export function detailProblem(id: string): (body: Buffer) => string | null {
  return (body) => {
    const parsed = parseJson(body);
    if ("problem" in parsed) return parsed.problem;
    if (!isRecord(parsed.value)) return "NINA detail is not a JSON object";
    if (parsed.value.identifier !== id) return "NINA detail names another identifier";
    return Array.isArray(parsed.value.info) ? null : "NINA detail has no info list";
  };
}

export function geojsonProblem(body: Buffer): string | null {
  const parsed = parseJson(body);
  if ("problem" in parsed) return parsed.problem;
  if (!isRecord(parsed.value) || parsed.value.type !== "FeatureCollection") {
    return "NINA area is not a GeoJSON FeatureCollection";
  }
  return Array.isArray(parsed.value.features) ? null : "NINA area has no features list";
}

/** The provenance of a detail fetch: the map source and the pair it came from. */
export function detailProvenance(
  parent: string,
  warning: Pick<MapWarning, "id" | "version">,
): string {
  return `${parent} ${warning.id} version ${warning.version}`;
}

/**
 * The plan of a NINA detail source: for every (id, version) in the valid map payloads its parent stored
 * within `lookbackMs`, the detail document and its GeoJSON area, oldest sighting first.
 */
export function ninaDetailPlanner(
  parent: string,
  lookbackMs: number,
): (input: SweepPlanInput) => Promise<SweepPlan> {
  return async ({ root, now }) => {
    const read = await readParentPayloads(root, parent, now - lookbackMs);
    const { warnings, refused } = mapWarnings(
      read.payloads.map(({ record, payload }) => ({
        at: Date.parse(record.observedAt),
        body: payload,
      })),
    );
    const items: SweepItem[] = warnings.flatMap((warning) =>
      DETAIL_KINDS.map((kind) => ({
        url: detailUrl(warning.id, kind),
        redirectTo: [archiveUrl(warning.id, kind)],
        provenance: detailProvenance(parent, warning),
        since: warning.since,
        check: kind === ".json" ? detailProblem(warning.id) : geojsonProblem,
      })),
    );
    return { problem: null, items, refused, notes: read.problems };
  };
}

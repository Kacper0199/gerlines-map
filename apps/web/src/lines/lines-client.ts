import type { LineProfile, LineTrips } from "@gerlines/schema/line-runs";
import type { LineDetail, LineSort, LinesAnswer } from "@gerlines/schema/lines";
import type {
  RunningSort,
  RunningTrains,
  StationSort,
  StationsAnswer,
} from "@gerlines/schema/pickers";
import { apiFetch } from "../api-fetch.ts";
import {
  type FetchLike,
  failureOf,
  retryAfterOf,
  type StatsFailure,
} from "../stats/stats-client.ts";

export type LinesFailure = StatsFailure;

export type Fetched<T> =
  | { readonly kind: "ok"; readonly data: T }
  | { readonly kind: LinesFailure; readonly retryAfterS?: number };

export interface FetchOptions {
  readonly fetch?: FetchLike;
  readonly signal?: AbortSignal;
}

const loadLines = () => import("@gerlines/schema/lines");
const loadRuns = () => import("@gerlines/schema/line-runs");
const loadPickers = () => import("@gerlines/schema/pickers");

interface Parser<T> {
  safeParse(body: unknown): { success: true; data: T } | { success: false };
}

type Query = Readonly<Record<string, string | number | boolean | null | undefined>>;

/** A path with its query; empty, null and undefined values are left out. */
export function withQuery(path: string, query: Query): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value === null || value === undefined || value === "") continue;
    params.set(name, String(value));
  }
  const text = params.toString();
  return text === "" ? path : `${path}?${text}`;
}

/** The instant a read asks for: the minute of the map's clock, so one minute of the map shares one answer. */
export function atMinute(atMs: number | null): string | undefined {
  if (atMs === null) return undefined;
  return new Date(Math.floor(atMs / 60_000) * 60_000).toISOString();
}

async function read<T>(
  url: string,
  parser: Promise<Parser<T>>,
  { fetch = apiFetch, signal }: FetchOptions,
): Promise<Fetched<T>> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: "unreachable" };
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  if (!response.ok) {
    const retryAfterS = retryAfterOf(response.headers?.get("retry-after") ?? null);
    const kind = failureOf(response.status, body);
    return retryAfterS === undefined ? { kind } : { kind, retryAfterS };
  }
  let schema: Parser<T>;
  try {
    schema = await parser;
  } catch {
    return { kind: "unreadable" };
  }
  const parsed = schema.safeParse(body);
  return parsed.success ? { kind: "ok", data: parsed.data } : { kind: "unreadable" };
}

export interface LinesQuery {
  readonly at?: string | undefined;
  readonly q?: string;
  readonly category?: string | null;
  readonly land?: string | null;
  readonly operator?: string | null;
  readonly running?: boolean;
  readonly sort?: LineSort;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function fetchLines(
  query: LinesQuery,
  options: FetchOptions = {},
): Promise<Fetched<LinesAnswer>> {
  return read(
    withQuery("/api/v1/lines", { ...query, running: query.running ? true : undefined }),
    loadLines().then((schema) => schema.LinesAnswer),
    options,
  );
}

function linePath(lineId: string, tail = ""): string {
  return `/api/v1/lines/${encodeURIComponent(lineId)}${tail}`;
}

export function fetchLine(
  lineId: string,
  at: string | undefined,
  options: FetchOptions = {},
): Promise<Fetched<LineDetail>> {
  return read(
    withQuery(linePath(lineId), { at }),
    loadLines().then((schema) => schema.LineDetail),
    options,
  );
}

export function fetchLineProfile(
  lineId: string,
  at: string | undefined,
  days: number,
  options: FetchOptions = {},
): Promise<Fetched<LineProfile>> {
  return read(
    withQuery(linePath(lineId, "/profile"), { at, days }),
    loadRuns().then((schema) => schema.LineProfile),
    options,
  );
}

export function fetchLineTrips(
  lineId: string,
  at: string | undefined,
  options: FetchOptions = {},
): Promise<Fetched<LineTrips>> {
  return read(
    withQuery(linePath(lineId, "/trips"), { at }),
    loadRuns().then((schema) => schema.LineTrips),
    options,
  );
}

export interface RunningQuery {
  readonly at?: string | undefined;
  readonly q?: string;
  readonly category?: string | null;
  readonly operator?: string | null;
  readonly sort?: RunningSort;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function fetchRunningTrains(
  query: RunningQuery,
  options: FetchOptions = {},
): Promise<Fetched<RunningTrains>> {
  return read(
    withQuery("/api/v1/trains/running", { ...query }),
    loadPickers().then((schema) => schema.RunningTrains),
    options,
  );
}

export interface StationsQuery {
  readonly at?: string | undefined;
  readonly q?: string;
  readonly land?: string | null;
  readonly sort?: StationSort;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export function fetchStations(
  query: StationsQuery,
  options: FetchOptions = {},
): Promise<Fetched<StationsAnswer>> {
  return read(
    withQuery("/api/v1/stations", { ...query }),
    loadPickers().then((schema) => schema.StationsAnswer),
    options,
  );
}

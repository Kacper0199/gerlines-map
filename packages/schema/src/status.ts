import { z } from "zod";
import { SourceLicence } from "./train-detail.ts";

export const STATUS_PATH = "/api/v1/status";

/** Seconds the API keeps one status answer, in process and in HTTP caches. */
export const STATUS_CACHE_S = 30;

export const DataSourceKind = z.enum(["timetable", "realtime", "iris", "neighbours"]);

/**
 * `ok` fresh; `stale` older than its threshold; `down` nothing new for an hour (or three thresholds)
 * or not fetched at all now; `not_recorded` no reading of it is held.
 */
export const DataSourceState = z.enum(["ok", "stale", "down", "not_recorded"]);

const Instant = z.iso.datetime({ offset: true });

export const DataSourceStatus = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,62}$/),
  name: z.string().trim().min(1),
  kind: DataSourceKind,
  country: z.string().regex(/^[A-Z]{2}$/),
  /** The newest payload the recorder stored for it; an unchanged answer stores none. */
  recordedAt: Instant.nullable(),
  /** The newest payload of it the live engine has folded into what the map shows. */
  dataTime: Instant.nullable(),
  staleAfterSeconds: z.number().int().positive().nullable(),
  state: DataSourceState,
  /**
   * The source's licence and the line that stands beside its data, as the `source` table holds them;
   * null while the table has no row for it, absent in older answers. The times above are the recorder's and the
   * live engine's own readings, not the source's data.
   */
  licence: SourceLicence.nullable().optional(),
  attribution: z.string().trim().min(1).nullable().optional(),
});

export const LiveEngineStatus = z.object({
  /** The live engine's last confirmed tick. */
  confirmedAt: Instant.nullable(),
  frameAgeSeconds: z.number().int().nonnegative().nullable(),
  staleAfterSeconds: z.number().int().positive(),
  state: DataSourceState,
});

/**
 * A signal table of the signal and weather routes: when its newest row became known, and how it is filled (`replay`:
 * a parser run over recorded payloads after the fact, `live`: a processor within minutes of the fetch, `files`: a
 * history loaded from published files). No processor runs live yet, so `live` is false for every table.
 */
export const SignalTableStatus = z.object({
  table: z.enum(["warning_version", "train_notice", "facility_state", "weather_obs_hour"]),
  newestKnownAt: Instant.nullable(),
  filledBy: z.enum(["replay", "live", "files"]),
  live: z.boolean(),
});

export const DataStatus = z.object({
  at: Instant,
  live: LiveEngineStatus,
  sources: z.array(DataSourceStatus),
  /** The signal tables, when the signal reads are configured; `null` while they cannot be read. */
  signals: z.array(SignalTableStatus).nullable().optional(),
});

export type DataSourceKind = z.infer<typeof DataSourceKind>;
export type DataSourceState = z.infer<typeof DataSourceState>;
export type DataSourceStatus = z.infer<typeof DataSourceStatus>;
export type LiveEngineStatus = z.infer<typeof LiveEngineStatus>;
export type SignalTableStatus = z.infer<typeof SignalTableStatus>;
export type DataStatus = z.infer<typeof DataStatus>;

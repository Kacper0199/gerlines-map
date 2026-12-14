import { buildUserAgent, ConfigurationError } from "../config.ts";
import { monotonicNow } from "../monotonic.ts";
import { kmlOfKmz } from "./kmz.ts";
import { type MosmixForecast, parseMosmix } from "./mosmix.ts";

export const MOSMIX_BASE_URL =
  "https://opendata.dwd.de/weather/local_forecasts/mos/MOSMIX_L/single_stations";
/** MOSMIX_L is issued every six hours (03, 09, 15 and 21 UTC); no newer run can exist before the next issue time. */
export const RUN_INTERVAL_MS = 6 * 3_600_000;
/** After the next issue time, or after a failed request, how long before a point is asked again. */
export const RECHECK_MS = 15 * 60_000;
/** After a failed first request for a point with no run held, how long it answers `unavailable` without asking. */
export const FAILURE_BACKOFF_MS = 5 * 60_000;
/** A held run older than this is `stale` even when DWD offers nothing newer: two runs have been missed. */
export const STALE_AFTER_MS = 12 * 3_600_000;
export const TIMEOUT_MS = 10_000;
/** A single-station KMZ is about 18 KB. */
export const KMZ_MAX_BYTES = 1024 * 1024;
/** Points held; a run is about 60 KB parsed, so about 60 MB at the cap. */
export const MAX_ENTRIES = 1_000;
/** Requests to DWD a minute from this process, shared by every visitor. */
export const REQUESTS_PER_MINUTE = 30;

export type MosmixRead =
  | {
      readonly status: "forecast" | "stale";
      readonly forecast: MosmixForecast;
      readonly fetchedAt: number;
    }
  | { readonly status: "unavailable" };

interface Entry {
  readonly forecast: MosmixForecast;
  readonly fetchedAt: number;
  readonly lastModified: string | null;
  checkedAt: number;
  /** Whether the newest request for this point failed or could not be made. */
  failed: boolean;
}

export interface MosmixClientOptions {
  readonly userAgent: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly elapsed?: () => number;
  readonly baseUrl?: string;
  readonly logger?: { error(line: string): void };
  readonly requestsPerMinute?: number;
  readonly maxEntries?: number;
  readonly timeoutMs?: number;
}

const POINT_ID = /^[0-9A-Z]{3,5}$/;
const UNAVAILABLE: MosmixRead = { status: "unavailable" };

class TooLarge extends Error {
  override readonly name = "TooLarge";
  constructor() {
    super("the file is too large");
  }
}

/** The body, read chunk by chunk and cancelled as soon as it passes `cap` bytes. */
async function bodyWithin(response: Response, cap: number): Promise<Buffer> {
  if (Number(response.headers.get("content-length") ?? 0) > cap) {
    await response.body?.cancel();
    throw new TooLarge();
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel();
      throw new TooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Reads MOSMIX_L single-station files on request, one point at a time, and holds each run until a newer one can exist:
 * a point is asked again only after its run's next issue time, then at most every 15 minutes with `If-Modified-Since`.
 * Requests share one budget a minute for the whole process and one request per point is in flight at a time. A failed
 * request is not repeated for 15 minutes (5 for a point with no run held). A held run is `stale` while the newest
 * request for it failed or could not be made (budget used up), or when it is more than 12 hours old; without a run the
 * read is `unavailable`.
 */
export class MosmixClient {
  private readonly entries = new Map<string, Entry>();
  private readonly failures = new Map<string, number>();
  private readonly inFlight = new Map<string, Promise<MosmixRead>>();
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly elapsed: () => number;
  private readonly baseUrl: string;
  private readonly userAgent: string;
  private readonly logger: { error(line: string): void } | undefined;
  private readonly requestsPerMinute: number;
  private readonly maxEntries: number;
  private readonly timeoutMs: number;
  private windowStart = Number.NEGATIVE_INFINITY;
  private windowCount = 0;

  constructor(options: MosmixClientOptions) {
    this.userAgent = options.userAgent;
    this.fetcher = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.elapsed = options.elapsed ?? monotonicNow;
    this.baseUrl = options.baseUrl ?? MOSMIX_BASE_URL;
    this.logger = options.logger;
    this.requestsPerMinute = options.requestsPerMinute ?? REQUESTS_PER_MINUTE;
    this.maxEntries = options.maxEntries ?? MAX_ENTRIES;
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  }

  /** The URL of a point's newest single-station file. */
  urlOf(pointId: string): string {
    return `${this.baseUrl}/${pointId}/kml/MOSMIX_L_LATEST_${pointId}.kmz`;
  }

  async read(pointId: string): Promise<MosmixRead> {
    if (!POINT_ID.test(pointId)) return UNAVAILABLE;
    const entry = this.entries.get(pointId);
    if (entry && !this.due(entry)) return this.held(pointId, entry);
    if (!entry && this.backingOff(pointId)) return UNAVAILABLE;
    const pending = this.inFlight.get(pointId);
    if (pending) return pending;
    const read = this.refresh(pointId, entry).finally(() => this.inFlight.delete(pointId));
    this.inFlight.set(pointId, read);
    return read;
  }

  private due(entry: Entry): boolean {
    const nextRun = Date.parse(entry.forecast.issuedAt) + RUN_INTERVAL_MS;
    return this.now() >= nextRun && this.elapsed() - entry.checkedAt >= RECHECK_MS;
  }

  private backingOff(pointId: string): boolean {
    const failedAt = this.failures.get(pointId);
    if (failedAt === undefined) return false;
    if (this.elapsed() - failedAt < FAILURE_BACKOFF_MS) return true;
    this.failures.delete(pointId);
    return false;
  }

  private held(pointId: string, entry: Entry): MosmixRead {
    this.entries.delete(pointId);
    this.entries.set(pointId, entry);
    const old = this.now() - Date.parse(entry.forecast.issuedAt) > STALE_AFTER_MS;
    return {
      status: entry.failed || old ? "stale" : "forecast",
      forecast: entry.forecast,
      fetchedAt: entry.fetchedAt,
    };
  }

  private take(): boolean {
    const now = this.elapsed();
    if (now - this.windowStart >= 60_000) {
      this.windowStart = now;
      this.windowCount = 0;
    }
    if (this.windowCount >= this.requestsPerMinute) return false;
    this.windowCount += 1;
    return true;
  }

  private failed(pointId: string, entry: Entry | undefined, reason: string): MosmixRead {
    this.logger?.error(`mosmix ${pointId}: ${reason}`);
    if (!entry) {
      if (this.failures.size >= this.maxEntries) this.failures.clear();
      this.failures.set(pointId, this.elapsed());
      return UNAVAILABLE;
    }
    entry.checkedAt = this.elapsed();
    entry.failed = true;
    return this.held(pointId, entry);
  }

  private async refresh(pointId: string, entry: Entry | undefined): Promise<MosmixRead> {
    if (!this.take()) {
      if (!entry) return UNAVAILABLE;
      entry.failed = true;
      return this.held(pointId, entry);
    }
    const headers: Record<string, string> = { "User-Agent": this.userAgent };
    if (entry?.lastModified) headers["If-Modified-Since"] = entry.lastModified;
    try {
      const response = await this.fetcher(this.urlOf(pointId), {
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "error",
      });
      if (response.status === 304 && entry) {
        await response.body?.cancel();
        entry.checkedAt = this.elapsed();
        entry.failed = false;
        return this.held(pointId, entry);
      }
      if (!response.ok) {
        await response.body?.cancel();
        return this.failed(pointId, entry, `HTTP ${response.status}`);
      }
      const forecast = await this.parsed(pointId, entry, response);
      this.keep(pointId, {
        forecast,
        fetchedAt: this.now(),
        checkedAt: this.elapsed(),
        lastModified: response.headers.get("last-modified"),
        failed: false,
      });
      this.failures.delete(pointId);
      return this.held(pointId, this.entries.get(pointId) as Entry);
    } catch (error) {
      const reason = error instanceof Error ? `${error.name}: ${error.message}` : "unreadable";
      return this.failed(pointId, entry, reason);
    }
  }

  private async parsed(
    pointId: string,
    entry: Entry | undefined,
    response: Response,
  ): Promise<MosmixForecast> {
    const body = await bodyWithin(response, KMZ_MAX_BYTES);
    const forecast = parseMosmix(kmlOfKmz(body).toString("latin1"));
    if (forecast.pointId !== pointId) throw new Error(`the file is of point ${forecast.pointId}`);
    if (entry && Date.parse(forecast.issuedAt) < Date.parse(entry.forecast.issuedAt)) {
      throw new Error("the file holds an older run");
    }
    return forecast;
  }

  private keep(pointId: string, entry: Entry): void {
    this.entries.delete(pointId);
    this.entries.set(pointId, entry);
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries) break;
      this.entries.delete(oldest);
    }
  }
}

/**
 * The client of the forecast route: configured when `APP_NAME` and `APP_CONTACT` form the project's User-Agent;
 * without them the route answers `not_configured` and nothing is fetched.
 */
export function mosmixFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  version: string,
  logger: { error(line: string): void },
): MosmixClient | undefined {
  try {
    return new MosmixClient({ userAgent: buildUserAgent(env, version), logger });
  } catch (error) {
    if (error instanceof ConfigurationError) return undefined;
    throw error;
  }
}

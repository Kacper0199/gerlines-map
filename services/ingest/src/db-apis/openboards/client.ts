import type { Clock } from "../../clock.ts";
import { parseRetryAfter } from "../../policy/retry-after.ts";
import { redactText } from "../../redact.ts";
import type { ProviderLimit } from "../../sources.ts";
import { DB_API_BASE_URL, type DbCredentials, dbApiHeaders, dbApiSecrets } from "../client.ts";
import { ApiLimiter } from "../limits.ts";

export const OPENBOARDS_PATH = "/open-boards/v1";
export type OpenBoardsList = "departures" | "arrivals";

/** Half the Free plan's 10 requests a second, for every caller in one process. */
export const OPENBOARDS_LIMIT: ProviderLimit = { capacity: 1, refillEveryMs: 200 };
/** The API takes a window of at most 8 hours and at most 50 entries per transport type. */
export const OPENBOARDS_MAX_WINDOW_MINUTES = 480;
export const OPENBOARDS_MAX_ENTRIES = 50;
export const OPENBOARDS_DEFAULT_VIA_STOPS = 5;

export interface OpenBoardsRequest {
  readonly eva: number;
  /** Window start (epoch ms) and length. */
  readonly from: number;
  readonly minutes: number;
  readonly maxViaStops?: number;
  readonly maxEntriesPerTransportType?: number;
}

const isoSeconds = (at: number): string => new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");

/** The JSON body of a board request: one EVA (the API widens it to the transfer area), a window, German names. */
export function openBoardsBody(request: OpenBoardsRequest): Record<string, unknown> {
  const { eva, from, minutes } = request;
  if (!Number.isInteger(eva) || eva < 1_000_000 || eva > 9_999_999) {
    throw new Error(`invalid EVA ${eva}`);
  }
  if (!Number.isFinite(from)) throw new Error("the window needs a start");
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > OPENBOARDS_MAX_WINDOW_MINUTES) {
    throw new Error(`the window takes 1 to ${OPENBOARDS_MAX_WINDOW_MINUTES} minutes`);
  }
  const entries = request.maxEntriesPerTransportType ?? OPENBOARDS_MAX_ENTRIES;
  if (!Number.isInteger(entries) || entries < 1 || entries > OPENBOARDS_MAX_ENTRIES) {
    throw new Error(`maxEntriesPerTransportType takes 1 to ${OPENBOARDS_MAX_ENTRIES}`);
  }
  return {
    stopPlaceOrStation: { evaNumbers: [String(eva)] },
    timeWindow: { timeStart: isoSeconds(from), timeEnd: isoSeconds(from + minutes * 60_000) },
    maxViaStops: request.maxViaStops ?? OPENBOARDS_DEFAULT_VIA_STOPS,
    maxEntriesPerTransportType: entries,
    languages: ["deu"],
  };
}

export interface OpenBoardsResponse {
  readonly list: OpenBoardsList;
  readonly url: string;
  /** HTTP status of the last attempt; null when no response came. */
  readonly status: number | null;
  /** The body of a 200 answer; null otherwise. */
  readonly body: Buffer | null;
  readonly startedAt: number;
  /** When the 200 answer was read; null without one. */
  readonly fetchedAt: number | null;
  readonly attempts: number;
  /** What went wrong, with both key values redacted; null for a 200 answer. */
  readonly error: string | null;
}

export type FetchFunction = (url: string, init: RequestInit) => Promise<Response>;

export interface OpenBoardsClientOptions {
  readonly credentials: DbCredentials;
  readonly userAgent: string;
  readonly clock: Clock;
  readonly fetch?: FetchFunction;
  readonly baseUrl?: string;
  readonly limiter?: ApiLimiter;
  readonly timeoutMs?: number;
  /** Attempts per board, the first included; a retry follows a 429, a 5xx, a timeout or a network error. */
  readonly maxAttempts?: number;
  /** The longest wait before a retry, whatever `Retry-After` asks. */
  readonly maxRetryPauseMs?: number;
  readonly maxBytes?: number;
  /** HTTP requests this client may send in its life; past it a board call fails without a request. */
  readonly maxCalls?: number;
  /** Counts `maxCalls` anew in every window of this length, for a client that lives as long as a server. */
  readonly callsEveryMs?: number;
}

const RETRY_BASE_MS = 1_000;

/**
 * The body, or null as soon as it is known to exceed `limit`: from `content-length` before reading, else while the
 * stream arrives, so an oversized answer is never held whole.
 */
export async function readCapped(response: Response, limit: number): Promise<Buffer | null> {
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

const retryable = (status: number | null): boolean =>
  status === null || status === 429 || (status >= 500 && status <= 599);

/**
 * Calls DB OpenBoards with the K1 headers, the project user agent, one rate lane shared by every caller of the client,
 * a timeout per attempt and a bounded retry on 429, 5xx and network trouble. Never throws for HTTP or network
 * trouble, and never returns or logs a key: every error text passes through the redaction of both header values.
 */
export class OpenBoardsClient {
  private readonly options: OpenBoardsClientOptions;
  private readonly limiter: ApiLimiter;
  private readonly secrets: readonly string[];
  private sent = 0;
  private window = { start: Number.NEGATIVE_INFINITY, sentBefore: 0 };

  constructor(options: OpenBoardsClientOptions) {
    this.options = options;
    this.limiter = options.limiter ?? new ApiLimiter(OPENBOARDS_LIMIT, options.clock);
    this.secrets = dbApiSecrets(options.credentials);
  }

  /** HTTP requests sent so far or waiting for their turn in the rate lane, retries included. */
  get calls(): number {
    return this.sent;
  }

  async board(
    list: OpenBoardsList,
    request: OpenBoardsRequest,
    signal?: AbortSignal,
  ): Promise<OpenBoardsResponse> {
    const { clock } = this.options;
    const url = `${this.options.baseUrl ?? DB_API_BASE_URL}${OPENBOARDS_PATH}/${list}`;
    const body = JSON.stringify(openBoardsBody(request));
    const maxAttempts = this.options.maxAttempts ?? 3;
    const startedAt = clock.now();
    let status: number | null = null;
    let error: string | null = null;
    let attempts = 0;
    while (attempts < maxAttempts) {
      if (this.budgetSpent()) {
        error = `call budget of ${this.options.maxCalls} requests spent`;
        break;
      }
      attempts += 1;
      this.sent += 1;
      await this.limiter.acquire(signal);
      const outcome = await this.attempt(url, body, signal);
      status = outcome.status;
      if (outcome.body) {
        return {
          list,
          url,
          status,
          body: outcome.body,
          startedAt,
          fetchedAt: clock.now(),
          attempts,
          error: null,
        };
      }
      error = redactText(outcome.error, this.secrets);
      if (!retryable(status) || attempts >= maxAttempts || signal?.aborted) break;
      const asked = parseRetryAfter(outcome.retryAfter, clock.now());
      const pause = Math.min(
        asked ?? RETRY_BASE_MS * 2 ** (attempts - 1),
        this.options.maxRetryPauseMs ?? 30_000,
      );
      if (status === 429) this.limiter.pauseFor(pause);
      await clock.sleep(pause, signal);
    }
    return { list, url, status, body: null, startedAt, fetchedAt: null, attempts, error };
  }

  private budgetSpent(): boolean {
    const { clock, maxCalls = Number.POSITIVE_INFINITY, callsEveryMs } = this.options;
    if (callsEveryMs !== undefined && clock.now() - this.window.start >= callsEveryMs) {
      this.window = { start: clock.now(), sentBefore: this.sent };
    }
    return this.sent - this.window.sentBefore >= maxCalls;
  }

  private async attempt(
    url: string,
    body: string,
    signal?: AbortSignal,
  ): Promise<{
    status: number | null;
    body: Buffer | null;
    error: string;
    retryAfter: string | null;
  }> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 20_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const response = await (this.options.fetch ?? fetch)(url, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          ...dbApiHeaders(this.options.credentials),
          "user-agent": this.options.userAgent,
        },
        body,
        redirect: "manual",
        signal: combined,
      });
      const retryAfter = response.headers.get("retry-after");
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        return {
          status: response.status,
          body: null,
          error: `HTTP ${response.status}`,
          retryAfter,
        };
      }
      const limit = this.options.maxBytes ?? 16 * 1024 * 1024;
      const bytes = await readCapped(response, limit);
      if (bytes === null) {
        return { status: 200, body: null, error: `answer above ${limit} bytes`, retryAfter: null };
      }
      return { status: 200, body: bytes, error: "", retryAfter: null };
    } catch (caught) {
      const reason = timeout.aborted
        ? "timeout"
        : caught instanceof Error
          ? caught.message
          : String(caught);
      return { status: null, body: null, error: `request failed: ${reason}`, retryAfter: null };
    }
  }
}

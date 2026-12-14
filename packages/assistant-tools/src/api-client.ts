import { errorOfStatus, toolError } from "./errors.ts";
import type { ToolError } from "./result.ts";

export type FetchLike = (input: URL, init: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  /** The API's origin, for example `http://api:8787`; routes are joined to it. */
  readonly baseUrl: string;
  /** The fetch to call; tests pass one that replays recorded answers. */
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
  readonly maxBodyBytes?: number;
  /** `<APP_NAME>/<version> (+<APP_CONTACT>)` when the caller sends one. */
  readonly userAgent?: string;
  readonly now?: () => number;
}

export type ApiAnswer =
  | { readonly ok: true; readonly body: unknown; readonly fetchedAt: number }
  | { readonly ok: false; readonly error: ToolError; readonly fetchedAt: number };

export const API_TIMEOUT_MS = 10_000;
export const API_JOURNEYS_TIMEOUT_MS = 25_000;
export const API_MAX_BODY_BYTES = 4 * 1024 * 1024;

const ROUTE = /^\/api\/v1\/[A-Za-z0-9/_.~%-]+$/;

function retryAfterOf(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (header === null || !/^\d{1,6}$/.test(header.trim())) return null;
  return Number(header.trim());
}

function errorCodeOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  const code = record.error ?? record.status;
  return typeof code === "string" ? code : null;
}

const OPTION_NOTE = /^[a-zA-Z_]{1,40}$/;

/** The options a journeys answer refused, as option and reason codes. */
function refusedOptions(options: unknown): { path: string; message: string }[] {
  if (!Array.isArray(options)) return [];
  return options.flatMap((note: unknown) => {
    if (typeof note !== "object" || note === null) return [];
    const { option, reason } = note as Record<string, unknown>;
    return typeof option === "string" &&
      typeof reason === "string" &&
      OPTION_NOTE.test(option) &&
      OPTION_NOTE.test(reason)
      ? [{ path: option, message: reason }]
      : [];
  });
}

function issuesOf(body: unknown): { path: string; message: string }[] {
  if (typeof body !== "object" || body === null) return [];
  if ((body as Record<string, unknown>).error === "option_unavailable") {
    return refusedOptions((body as Record<string, unknown>).options);
  }
  const issues = (body as Record<string, unknown>).issues;
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((issue: unknown) => {
    if (typeof issue !== "object" || issue === null) return [];
    const { path } = issue as Record<string, unknown>;
    return typeof path === "string" ? [{ path, message: API_ISSUE_MESSAGE }] : [];
  });
}

/** Every parameter the API refused gets this fixed text: the API's own wording stays out. */
export const API_ISSUE_MESSAGE = "the API refused this parameter";

class ReadAborted extends Error {
  override readonly name = "ReadAborted";
}

/** The body as text, null past the cap; a signal that fires during the read stops it. */
async function readCapped(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string | null> {
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const stop = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  const decoder = new TextDecoder("utf-8");
  let text = "";
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new ReadAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
  return text + decoder.decode();
}

export interface GetOptions {
  readonly timeoutMs?: number;
  /** The caller's signal: when it fires the request stops and answers `aborted`. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Reads the public API for the tools: GET only, routes under `/api/v1/`, a timeout per request, a
 * cap on the answer's size, and every failure turned into a typed tool error instead of a throw.
 */
export class ApiClient {
  private readonly base: URL;
  private readonly fetcher: FetchLike;
  private readonly timeoutMs: number;
  private readonly maxBodyBytes: number;
  private readonly userAgent: string | undefined;
  readonly now: () => number;

  constructor(options: ApiClientOptions) {
    const base = new URL(options.baseUrl);
    if (base.protocol !== "http:" && base.protocol !== "https:") {
      throw new TypeError("the API base URL must be http or https");
    }
    this.base = base;
    this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? API_TIMEOUT_MS;
    this.maxBodyBytes = options.maxBodyBytes ?? API_MAX_BODY_BYTES;
    this.userAgent = options.userAgent;
    this.now = options.now ?? Date.now;
  }

  url(route: string, query: URLSearchParams = new URLSearchParams()): URL {
    if (!ROUTE.test(route) || /\/\.|%2e/i.test(route)) throw new TypeError("not an API route");
    const url = new URL(route, this.base);
    if (url.origin !== this.base.origin || !url.pathname.startsWith("/api/v1/")) {
      throw new TypeError("not an API route");
    }
    url.search = query.toString();
    return url;
  }

  async get(route: string, query?: URLSearchParams, options: GetOptions = {}): Promise<ApiAnswer> {
    const url = this.url(route, query);
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.userAgent) headers["user-agent"] = this.userAgent;
    const caller = options.signal;
    const timeout = AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs);
    const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
    const failed = () =>
      toolError(caller?.aborted ? "aborted" : timeout.aborted ? "timeout" : "api_unreachable");
    if (caller?.aborted) return { ok: false, error: failed(), fetchedAt: this.now() };
    let response: Response;
    try {
      response = await this.fetcher(url, { method: "GET", headers, redirect: "error", signal });
    } catch {
      return { ok: false, error: failed(), fetchedAt: this.now() };
    }
    const fetchedAt = this.now();
    let text: string | null;
    try {
      text = await readCapped(response, this.maxBodyBytes, signal);
    } catch {
      return { ok: false, error: failed(), fetchedAt };
    }
    if (text === null) return { ok: false, error: toolError("response_too_large"), fetchedAt };
    let body: unknown = null;
    try {
      body = text === "" ? null : JSON.parse(text);
    } catch {
      if (response.status === 200) {
        return { ok: false, error: toolError("contract_mismatch", { httpStatus: 200 }), fetchedAt };
      }
    }
    if (response.status === 200) return { ok: true, body, fetchedAt };
    return {
      ok: false,
      error: errorOfStatus(
        response.status,
        errorCodeOf(body),
        retryAfterOf(response),
        issuesOf(body),
      ),
      fetchedAt,
    };
  }
}

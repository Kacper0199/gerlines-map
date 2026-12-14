import {
  type ApiClient,
  berlinTime,
  type ErrorResult,
  IdLedger,
  type ToolDefinition,
  type ToolError,
  type ToolResult,
  toolError,
} from "@gerlines/assistant-tools";
import { errorSummary, type Logger } from "./log.ts";
import type { RateGate } from "./rate-gate.ts";

/** Seconds a caller is told to wait when the session already runs its most calls at once. */
export const BUSY_RETRY_SECONDS = 1;

export interface SessionOptions {
  readonly id: string;
  readonly api: ApiClient;
  readonly gate: RateGate;
  readonly callTimeoutMs: number;
  readonly maxCallsInFlight: number;
  readonly log: Logger;
  /** The ledger the session starts with; a host that embeds the server may register client context in it. */
  readonly ledger?: IdLedger;
}

export interface CallRequest {
  /** The JSON-RPC id of the `tools/call` request, for the log. */
  readonly id: string | number;
  /** Fires when the client cancels the request. */
  readonly signal: AbortSignal;
}

/**
 * One MCP session: its own id ledger, kept in memory and dropped with the session, never shared
 * with another session. Every call runs the package's executor with a deadline, the client's
 * cancellation and the session's end as one signal; calls beyond the in-flight cap and calls
 * inside a wait the API asked for are refused before any request.
 */
export class Session {
  readonly id: string;
  private ledger: IdLedger;
  private running = 0;
  private readonly ended = new AbortController();
  private readonly options: SessionOptions;

  constructor(options: SessionOptions) {
    this.options = options;
    this.id = options.id;
    this.ledger = options.ledger ?? new IdLedger();
  }

  get closed(): boolean {
    return this.ended.signal.aborted;
  }

  get callsRunning(): number {
    return this.running;
  }

  async call(
    tool: ToolDefinition,
    args: unknown,
    request: CallRequest,
  ): Promise<ToolResult<unknown>> {
    const started = performance.now();
    const result = await this.dispatch(tool, args, request.signal);
    this.options.log({
      event: "tool_call",
      session: this.id,
      request: request.id,
      tool: tool.name,
      ok: result.ok,
      ...(result.ok ? {} : { code: result.error.code }),
      ms: Math.round(performance.now() - started),
    });
    return result;
  }

  /** Ends the session: running calls are aborted, later calls refused, the ledger dropped. */
  close(): void {
    if (this.closed) return;
    this.ended.abort();
    this.ledger = new IdLedger();
    this.options.log({ event: "session_closed", session: this.id });
  }

  private async dispatch(
    tool: ToolDefinition,
    args: unknown,
    signal: AbortSignal,
  ): Promise<ToolResult<unknown>> {
    if (this.closed) return this.refusal(tool, toolError("aborted"));
    if (this.running >= this.options.maxCallsInFlight) {
      return this.refusal(
        tool,
        toolError("busy", { retryAfterSeconds: BUSY_RETRY_SECONDS, retryable: true }),
      );
    }
    const wait = this.options.gate.waitSeconds(tool.name);
    if (wait !== null) {
      return this.refusal(
        tool,
        toolError("rate_limited", { retryAfterSeconds: wait, retryable: true }),
      );
    }
    this.running += 1;
    try {
      return await this.run(tool, args, signal);
    } finally {
      this.running -= 1;
    }
  }

  private async run(
    tool: ToolDefinition,
    args: unknown,
    signal: AbortSignal,
  ): Promise<ToolResult<unknown>> {
    const deadline = AbortSignal.timeout(this.options.callTimeoutMs);
    const ledger = this.ledger;
    const result = await tool.execute(args, {
      api: this.options.api,
      ledger,
      signal: AbortSignal.any([signal, deadline, this.ended.signal]),
      onInternalError: (name, error) =>
        this.options.log({
          event: "tool_internal_error",
          session: this.id,
          tool: name,
          ...errorSummary(error),
        }),
    });
    this.options.gate.observe(tool.name, result);
    if (result.ok) return result;
    if (result.error.code === "ledger_full") this.renew(ledger);
    const timedOut =
      result.error.code === "aborted" &&
      deadline.aborted &&
      !signal.aborted &&
      !this.ended.signal.aborted;
    return timedOut ? { ...result, error: toolError("timeout") } : result;
  }

  /**
   * A full ledger would refuse every later call of a long session (a desktop client keeps one
   * session for all its chats). Once no call runs, the session takes a fresh ledger that goes on
   * from the old counters, so no handle number is ever given twice and old handles answer
   * `unknown_handle`.
   */
  private renew(full: IdLedger): void {
    if (this.ledger !== full || this.closed) return;
    const taken = full.snapshot();
    if (!taken.ok) return;
    const restored = IdLedger.restore({ ...taken.snapshot, entries: [] });
    if (!restored.ok) return;
    this.ledger = restored.ledger;
    this.options.log({ event: "ledger_renewed", session: this.id });
  }

  private refusal(tool: ToolDefinition, error: ToolError): ErrorResult {
    return {
      ok: false,
      tool: tool.name,
      error,
      routes: [],
      fetchedAt: berlinTime(this.options.api.now()),
    };
  }
}

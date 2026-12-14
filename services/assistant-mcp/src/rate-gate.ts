import type { ToolName, ToolResult } from "@gerlines/assistant-tools";

/** Wait assumed when the API answers 429 without a Retry-After header. */
export const DEFAULT_RATE_WAIT_SECONDS = 5;

/**
 * The API's per-client limits as this process meets them: after a tool's call is answered 429
 * (`rate_limited`), further calls of that tool are refused here until the stated wait has passed,
 * instead of being sent. The API counts per client address and per route group, so the gate is
 * shared by every session of the process and kept per tool.
 */
export class RateGate {
  private readonly until = new Map<ToolName, number>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Whole seconds left to wait before `tool` may call the API again, or null. */
  waitSeconds(tool: ToolName): number | null {
    const until = this.until.get(tool);
    if (until === undefined) return null;
    const left = until - this.now();
    if (left <= 0) {
      this.until.delete(tool);
      return null;
    }
    return Math.ceil(left / 1000);
  }

  observe(tool: ToolName, result: ToolResult<unknown>): void {
    if (result.ok || result.error.code !== "rate_limited") return;
    const wait = result.error.retryAfterSeconds ?? DEFAULT_RATE_WAIT_SECONDS;
    const until = this.now() + wait * 1000;
    this.until.set(tool, Math.max(this.until.get(tool) ?? 0, until));
  }
}

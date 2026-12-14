import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { type Price, UNKNOWN_MODEL_PRICE } from "./config.ts";

/** The tokens of one model call, as the provider counted them. */
export interface CallUsage {
  readonly role: "router" | "answerer";
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** The provider reported no usage for this call (it was stopped or failed): the tokens are an estimate. */
  readonly estimated?: true;
}

/** The most tokens the answering model may write in one call. */
export const ANSWER_MAX_OUTPUT_TOKENS = 4_000;

/**
 * What a call is counted at when it ends without a usage report, so a stopped or failed call is
 * never free in the ledger: a whole prompt written to the cache and a full answer for the
 * answering model, a short prompt and verdict for the router. Higher than a usual call on purpose.
 */
export function estimatedCall(role: CallUsage["role"], model: string): CallUsage {
  const tokens =
    role === "router"
      ? { input: 2_000, output: 300 }
      : { input: 16_000, output: ANSWER_MAX_OUTPUT_TOKENS };
  return {
    role,
    model,
    inputTokens: tokens.input,
    outputTokens: tokens.output,
    cacheReadTokens: 0,
    cacheWriteTokens: role === "router" ? 0 : tokens.input,
    estimated: true,
  };
}

const MILLION = 1_000_000;

export function priceOf(model: string, prices: Readonly<Record<string, Price>>): Price {
  return prices[model] ?? UNKNOWN_MODEL_PRICE;
}

/** USD of one call: fresh input, cache reads and writes and output, each at its own price. */
export function costUsd(usage: CallUsage, prices: Readonly<Record<string, Price>>): number {
  const price = priceOf(usage.model, prices);
  const fresh = Math.max(0, usage.inputTokens - usage.cacheReadTokens - usage.cacheWriteTokens);
  return (
    (fresh * price.input +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite +
      usage.outputTokens * price.output) /
    MILLION
  );
}

export type Outcome =
  | "answered"
  | "raw_facts"
  | "out_of_scope"
  | "personal_data"
  | "not_understood"
  | "recorded"
  | "recorded_only"
  | "stopped"
  | "failed";

/**
 * What the service keeps of a turn: counts, times and codes. No question, no answer, no name, no
 * address and no id of a train or a place.
 */
export interface UsageRow {
  readonly at: string;
  readonly turnId: string;
  readonly mode: "live" | "recorded";
  readonly language: string;
  readonly outcome: Outcome;
  readonly calls: readonly CallUsage[];
  readonly costUsd: number;
  readonly steps: number;
  readonly toolCalls: number;
  readonly toolErrors: number;
  readonly references: number;
  readonly refusals: readonly string[];
  readonly shadow: readonly string[];
  readonly withdrawn: number;
  readonly actions: number;
  readonly firstTextMs: number | null;
  readonly totalMs: number;
}

function monthOf(instant: string): string {
  return instant.slice(0, 7);
}

/**
 * The spend of the service, summed from its usage rows. With a file the rows outlive the process,
 * so a budget and a hard cap hold across restarts.
 */
export class SpendLedger {
  private readonly byMonth = new Map<string, number>();
  private readonly liveTurns: number[] = [];
  private total = 0;
  private readonly file: string | null;

  constructor(file: string | null) {
    this.file = file;
    if (file === null || !existsSync(file)) return;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const row = JSON.parse(line) as Partial<UsageRow>;
        if (typeof row.at === "string" && typeof row.costUsd === "number") {
          this.count(row.at, row.costUsd, row.mode);
        }
      } catch {}
    }
  }

  private count(at: string, cost: number, mode: unknown): void {
    if (mode === "live") this.liveTurns.push(Date.parse(at));
    this.total += cost;
    this.byMonth.set(monthOf(at), (this.byMonth.get(monthOf(at)) ?? 0) + cost);
  }

  add(row: UsageRow): void {
    this.count(row.at, row.costUsd, row.mode);
    if (this.file === null) return;
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, `${JSON.stringify(row)}\n`);
  }

  monthUsd(now: Date): number {
    return this.byMonth.get(monthOf(now.toISOString())) ?? 0;
  }

  totalUsd(): number {
    return this.total;
  }

  /** When the live turns since an instant were asked, from the rows, so a day's count outlives a restart. */
  liveTurnsSince(instant: number): number[] {
    return this.liveTurns.filter((time) => time > instant);
  }
}

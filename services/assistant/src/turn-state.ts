import type { AssistantChunk, AssistantDataParts, Locale } from "@gerlines/assistant-contract";
import type { TurnCall } from "@gerlines/assistant-grounding";
import type { ApiClient, IdLedger } from "@gerlines/assistant-tools";
import type { Limits } from "./config.ts";

export type Emit = (chunk: AssistantChunk) => void;

/** Whether the turn's own deadline, not the viewer, ended the signal. */
export function pastDeadline(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason instanceof Error && signal.reason.name === "TimeoutError";
}

/** Whether the viewer stopped the answer or left, so nothing sent now reaches anyone. */
export function stoppedByViewer(signal: AbortSignal): boolean {
  return signal.aborted && !pastDeadline(signal);
}

/** The largest call number of the reference grammar; numbering starts again before it is reached. */
export const CALL_NUMBER_MAX = 99;

/**
 * What one question gathers while it is answered: its numbered tool calls with their results, the
 * id ledger, the screen actions and the counts for the usage row.
 */
export class TurnState {
  readonly calls: TurnCall[] = [];
  readonly actions: AssistantDataParts["action"][] = [];
  readonly ledger: IdLedger;
  readonly api: ApiClient;
  readonly language: Locale;
  readonly emit: Emit;
  readonly signal: AbortSignal;
  readonly limits: Limits;
  /** Whether the question asked to be shown something, so screen actions run at once. */
  readonly apply: boolean;
  /** The instant of the world the map shows, for reads that depend on now. */
  readonly at: string | null;
  /** Told the tool and the error name, never the message, when a tool throws. */
  readonly onInternalError: ((tool: string, name: string) => void) | undefined;
  toolErrors = 0;
  journeyCalls = 0;
  private next: number;

  constructor(options: {
    ledger: IdLedger;
    api: ApiClient;
    language: Locale;
    emit: Emit;
    signal: AbortSignal;
    limits: Limits;
    apply: boolean;
    at: string | null;
    firstCall: number;
    onInternalError?: ((tool: string, name: string) => void) | undefined;
  }) {
    this.ledger = options.ledger;
    this.api = options.api;
    this.language = options.language;
    this.emit = options.emit;
    this.signal = options.signal;
    this.limits = options.limits;
    this.apply = options.apply;
    this.at = options.at;
    this.onInternalError = options.onInternalError;
    this.next =
      options.firstCall + options.limits.toolCalls > CALL_NUMBER_MAX ? 0 : options.firstCall;
  }

  /** The number the next tool result is shown under, or null when the question has used its calls. */
  takeCall(): number | null {
    if (this.calls.length + this.pending >= this.limits.toolCalls) return null;
    this.pending += 1;
    const number = this.next;
    this.next += 1;
    return number;
  }

  private pending = 0;

  record(call: TurnCall): void {
    this.pending -= 1;
    this.calls.push(call);
    this.calls.sort((a, b) => a.number - b.number);
  }

  /** The number the next question's first call gets. */
  get nextCall(): number {
    return this.next;
  }
}

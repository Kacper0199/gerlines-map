import type { AssistantDataParts } from "@gerlines/assistant-contract";
import type { GroundingContext, Refusal } from "@gerlines/assistant-grounding";
import type { IdLedger, ToolDefinition } from "@gerlines/assistant-tools";
import { type ModelMessage, stepCountIs, streamText, type ToolSet } from "ai";
import { AnswerStream } from "./answer.ts";
import type { AssistantConfig } from "./config.ts";
import type { Conversation } from "./history.ts";
import { objectsChunk } from "./objects.ts";
import { Pacer } from "./pace.ts";
import { factsChunk, footerNames, rawFactsChunk, stepChunk } from "./parts.ts";
import {
  type RefusalNote,
  regenerationPrompt,
  stablePrompt,
  type TurnFacts,
  turnPrompt,
} from "./prompt.ts";
import type { Models } from "./providers.ts";
import { usageOf } from "./router.ts";
import { TEXTS } from "./texts.ts";
import { modelTools } from "./tools.ts";
import { type Emit, stoppedByViewer, type TurnState } from "./turn-state.ts";
import { ANSWER_MAX_OUTPUT_TOKENS, type CallUsage, estimatedCall, type Outcome } from "./usage.ts";

/** The counts of a turn that end in its usage row. */
export interface Tally {
  readonly usage: CallUsage[];
  readonly refusals: string[];
  readonly shadow: string[];
  steps: number;
  references: number;
  withdrawn: number;
  firstTextMs: number | null;
}

export function newTally(): Tally {
  return {
    usage: [],
    refusals: [],
    shadow: [],
    steps: 0,
    references: 0,
    withdrawn: 0,
    firstTextMs: null,
  };
}

function noteOf(refusal: Refusal): RefusalNote {
  if (refusal.kind === "reference") {
    return { kind: refusal.kind, rule: refusal.reason, span: refusal.source };
  }
  if (refusal.kind === "limit") return { kind: refusal.kind, rule: refusal.reason, span: "" };
  return { kind: refusal.kind, rule: refusal.rule, span: refusal.text };
}

function codeOf(refusal: Refusal): string {
  const note = noteOf(refusal);
  return `${note.kind}:${note.rule}`;
}

export function ledgerEntries(ledger: IdLedger): { handle: string; label: string }[] {
  const snapshot = ledger.snapshot();
  return snapshot.ok
    ? snapshot.snapshot.entries.map((entry) => ({ handle: entry.handle, label: entry.label }))
    : [];
}

/** Writes the drafts of an answer as text parts, one part per draft. */
class DraftWriter {
  private readonly emit: Emit;
  private readonly onFirstText: () => void;
  private readonly pacer: Pacer;
  private drafts = 0;
  private open = false;
  private shown = false;

  constructor(emit: Emit, onFirstText: () => void, wordDelayMs: number, signal: AbortSignal) {
    this.emit = emit;
    this.onFirstText = onFirstText;
    this.pacer = new Pacer((piece) => this.give(piece), wordDelayMs, signal);
  }

  private get id(): string {
    return `answer-${this.drafts}`;
  }

  /** Queues text; it goes out a few words at a time. */
  write(text: string): void {
    if (text !== "") this.pacer.add(text);
  }

  private give(text: string): void {
    if (!this.open) {
      this.emit({ type: "text-start", id: this.id });
      this.open = true;
    }
    if (!this.shown) this.onFirstText();
    this.shown = true;
    this.emit({ type: "text-delta", id: this.id, delta: text });
  }

  /**
   * Ends the draft once its queued text has gone out, or has been dropped when `keep` is false;
   * true when any of its text was shown.
   */
  async close(keep: boolean): Promise<boolean> {
    if (!keep) this.pacer.cancel();
    await this.pacer.settled();
    const shown = this.open;
    if (this.open) this.emit({ type: "text-end", id: this.id });
    this.open = false;
    this.drafts += 1;
    return shown;
  }

  /** Withdraws everything shown so far. */
  withdraw(reason: AssistantDataParts["withdraw"]["reason"]): void {
    if (!this.shown) return;
    this.emit({ type: "data-withdraw", id: `withdraw-${this.drafts}`, data: { reason } });
    this.shown = false;
  }
}

interface StepEnd {
  readonly answer: AnswerStream | null;
  readonly toolCalls: number;
  readonly finishReason: string;
}

export interface DraftingOptions {
  readonly config: AssistantConfig;
  readonly models: Models;
  readonly state: TurnState;
  readonly conversation: Conversation;
  readonly facts: TurnFacts;
  readonly tally: Tally;
  /** `performance.now()` at the start of the request, for the time to the first text. */
  readonly started: number;
  readonly toolDefinitions?: readonly ToolDefinition[] | undefined;
  /** Told the name of an error of the model call, and nothing of its message or the prompt. */
  readonly onModelError?: ((name: string) => void) | undefined;
  /** Development only: told the text of a refused draft. Never set where real viewers ask. */
  readonly debug?: ((event: Record<string, unknown>) => void) | undefined;
}

/**
 * The tool loop and the drafts of one answer. Each model call is one step: a step with tool calls
 * runs them and goes on; a step with text only is a draft, which the grounding stream renders,
 * refuses or passes. A refused draft is withdrawn and written once more; a second refusal, or a
 * name that overlaps a reference, ends in the raw facts.
 */
export class Drafting {
  private readonly options: DraftingOptions;
  private readonly writer: DraftWriter;
  private readonly tools: ToolSet;
  private readonly messages: ModelMessage[];
  private drafts = 0;
  private writing: "write" | "retry" | null = null;
  private writingSince = 0;

  constructor(options: DraftingOptions) {
    this.options = options;
    const { conversation, tally, started, state } = options;
    this.tools = modelTools(state, options.toolDefinitions);
    this.messages = [
      ...conversation.earlier.map((message) => ({ role: message.role, content: message.text })),
      { role: "user" as const, content: conversation.question },
    ];
    this.writer = new DraftWriter(
      state.emit,
      () => {
        tally.firstTextMs ??= Math.round(performance.now() - started);
      },
      options.config.wordDelayMs,
      state.signal,
    );
  }

  /** The outcome of the answer; when a model call fails, nothing of the draft stays shown. */
  async run(): Promise<Outcome> {
    try {
      return await this.drafted();
    } catch (error) {
      await this.abandon();
      throw error;
    }
  }

  private async abandon(): Promise<void> {
    const shown = await this.writer.close(false);
    if (this.writing !== null) this.writeStep("failed");
    if (!shown || stoppedByViewer(this.options.state.signal)) return;
    this.writer.withdraw("failed");
    this.options.tally.withdrawn += 1;
  }

  private async drafted(): Promise<Outcome> {
    const { tally, config } = this.options;
    while (tally.steps < config.limits.steps) {
      tally.steps += 1;
      const step = await this.step();
      if (step.toolCalls > 0) {
        await this.dropInterimText();
        continue;
      }
      const outcome = await this.settle(step);
      if (outcome !== null) return outcome;
    }
    await this.abandon();
    return "failed";
  }

  private writeStep(stepState: "running" | "done" | "failed"): void {
    const id = this.drafts === 0 ? "write" : "retry";
    if (stepState === "running" && this.writing === id) return;
    this.writing = stepState === "running" ? id : null;
    if (stepState === "running") this.writingSince = performance.now();
    const words = TEXTS[this.options.state.language];
    const ms = stepState === "running" ? null : Math.round(performance.now() - this.writingSince);
    this.options.state.emit(
      stepChunk(id, id, stepState, this.drafts === 0 ? words.write : words.retry, ms),
    );
  }

  private context(): GroundingContext {
    const { state, conversation } = this.options;
    const labels = ledgerEntries(state.ledger).map((entry) => entry.label);
    return {
      language: state.language,
      calls: state.calls,
      earlierCalls: Array.from({ length: conversation.firstCall }, (_, index) => index),
      names: [...labels, ...footerNames(state.calls)],
      question: conversation.question,
    };
  }

  private request() {
    const { models, state, facts } = this.options;
    const last = this.messages.at(-1);
    return streamText({
      model: models.answerer,
      instructions: [
        { role: "system", content: stablePrompt(), providerOptions: models.cacheBreakpoint },
        { role: "system", content: turnPrompt(facts) },
      ],
      messages: last
        ? [...this.messages.slice(0, -1), { ...last, providerOptions: models.cacheBreakpoint }]
        : this.messages,
      tools: this.tools,
      stopWhen: stepCountIs(1),
      maxOutputTokens: ANSWER_MAX_OUTPUT_TOKENS,
      maxRetries: 1,
      abortSignal: state.signal,
      providerOptions: models.answererOptions,
      onError: ({ error }) => {
        this.options.onModelError?.(error instanceof Error ? error.name : "unknown");
      },
    });
  }

  private async step(): Promise<StepEnd> {
    const { config, tally } = this.options;
    const context = this.context();
    const result = this.request();
    let answer: AnswerStream | null = null;
    let toolCalls = 0;
    let finishReason = "stop";
    let counted = false;
    try {
      for await (const part of result.stream) {
        if (part.type === "text-delta" && part.text !== "") {
          answer ??= new AnswerStream(context, config.stream === "held");
          this.show(answer.push(part.text));
        } else if (part.type === "tool-call") {
          toolCalls += 1;
        } else if (part.type === "finish-step") {
          finishReason = part.finishReason;
          tally.usage.push(usageOf("answerer", config.models.answerer, part.usage));
          counted = true;
        } else if (part.type === "error") {
          throw part.error;
        }
      }
    } finally {
      if (!counted) tally.usage.push(estimatedCall("answerer", config.models.answerer));
    }
    this.messages.push(...(await result.response).messages);
    return { answer, toolCalls, finishReason };
  }

  private show(text: string): void {
    if (text === "") return;
    this.writeStep("running");
    this.writer.write(text);
  }

  private async dropInterimText(): Promise<void> {
    if (!(await this.writer.close(false))) return;
    this.writer.withdraw("regenerated");
    this.options.tally.withdrawn += 1;
  }

  private async settle(step: StepEnd): Promise<Outcome | null> {
    if (step.finishReason === "content-filter" || step.answer === null) {
      await this.abandon();
      return "failed";
    }
    this.writeStep("running");
    const ended = step.answer.end();
    this.options.tally.shadow.push(...step.answer.shadow.map((finding) => finding.rule));
    return step.answer.refused
      ? this.refuse(step.answer)
      : this.accept(step.answer, ended.text, ended.followups);
  }

  private async accept(
    answer: AnswerStream,
    lastText: string,
    followups: readonly string[],
  ): Promise<Outcome> {
    const { state, tally } = this.options;
    if (answer.text.trim() === "") {
      await this.abandon();
      return "failed";
    }
    this.writer.write(lastText);
    await this.writer.close(true);
    this.writeStep("done");
    tally.references += answer.references.length;
    state.emit(factsChunk(answer.references));
    const snapshot = state.ledger.snapshot();
    const objects = objectsChunk(
      answer.text,
      snapshot.ok ? snapshot.snapshot.entries : [],
      state.calls,
      state.language,
    );
    if (objects) state.emit(objects);
    if (followups.length > 0) {
      state.emit({
        type: "data-followups",
        id: "followups",
        data: { items: followups.map((text) => ({ text, questionId: null })) },
      });
    }
    return "answered";
  }

  private async refuse(answer: AnswerStream): Promise<Outcome | null> {
    const { state, tally } = this.options;
    tally.refusals.push(...answer.refusals.map(codeOf));
    this.options.debug?.({
      event: "refused_draft",
      draft: answer.draft,
      refusals: answer.refusals,
    });
    if (await this.writer.close(false)) tally.withdrawn += 1;
    this.writeStep("failed");
    const overlap = answer.refusals.some(
      (refusal) => refusal.kind === "reference" && refusal.reason === "name_overlap",
    );
    if (this.drafts >= 1 || overlap) {
      const table = rawFactsChunk(answer.references, state.language);
      if (table === null) {
        this.writer.withdraw("failed");
        return "failed";
      }
      this.writer.withdraw("raw_facts");
      state.emit({
        type: "data-notice",
        id: "notice",
        data: { kind: "raw_facts", text: TEXTS[state.language].notice.raw_facts },
      });
      state.emit(table);
      return "raw_facts";
    }
    this.writer.withdraw("regenerated");
    this.drafts += 1;
    this.messages.push({
      role: "user",
      content: regenerationPrompt(answer.refusals.map(noteOf)),
    });
    return null;
  }
}

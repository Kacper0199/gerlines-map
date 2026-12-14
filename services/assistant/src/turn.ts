import {
  type AssistantDataParts,
  type ChatRequest,
  LOCALES,
  type Locale,
  type MessageMetadata,
} from "@gerlines/assistant-contract";
import { type ApiClient, IdLedger, type ToolDefinition } from "@gerlines/assistant-tools";
import type { AssistantConfig } from "./config.ts";
import { Drafting, ledgerEntries, newTally, type Tally } from "./drafting.ts";
import type { Conversation } from "./history.ts";
import { sourcesChunk, statementChunks, stepChunk } from "./parts.ts";
import type { Models } from "./providers.ts";
import { type RouterVerdict, route } from "./router.ts";
import { TEXTS } from "./texts.ts";
import { type Emit, TurnState } from "./turn-state.ts";
import { costUsd, estimatedCall, type Outcome, type UsageRow } from "./usage.ts";

export interface TurnDeps {
  readonly config: AssistantConfig;
  readonly models: Models;
  readonly api: ApiClient;
  readonly now: () => number;
  readonly newId: () => string;
  /** The data tools, the tool package's own unless a test gives others. */
  readonly toolDefinitions?: readonly ToolDefinition[];
  /** Development only: told the text of a refused draft. */
  readonly debug?: ((event: Record<string, unknown>) => void) | undefined;
  /** The service log: objects of codes and names, never any text of a conversation. */
  readonly log?: ((event: Record<string, unknown>) => void) | undefined;
}

export interface TurnInput {
  readonly request: ChatRequest;
  readonly conversation: Conversation;
  /** Fires when the viewer stops the answer or leaves. */
  readonly signal: AbortSignal;
}

const OPEN_LABELS: Readonly<Record<Locale, { train: string; station: string }>> = {
  en: { train: "the open train", station: "the open station" },
  de: { train: "der geöffnete Zug", station: "der geöffnete Bahnhof" },
  pl: { train: "otwarty pociąg", station: "otwarta stacja" },
};

const KNOWN_HANDLES_MAX = 40;

const SCOPE_OUTCOMES = {
  out_of_scope: "out_of_scope",
  personal_data: "personal_data",
  unclear: "not_understood",
} as const satisfies Record<Exclude<RouterVerdict["scope"], "rail">, Outcome>;

const NOTICE_OUTCOMES = ["failed", "out_of_scope", "personal_data", "not_understood"] as const;
type NoticeOutcome = (typeof NOTICE_OUTCOMES)[number] & AssistantDataParts["notice"]["kind"];

function isNoticeOutcome(outcome: Outcome): outcome is NoticeOutcome {
  return (NOTICE_OUTCOMES as readonly Outcome[]).includes(outcome);
}

interface Run {
  readonly deps: TurnDeps;
  readonly input: TurnInput;
  readonly emit: Emit;
  readonly signal: AbortSignal;
  readonly tally: Tally;
  readonly started: number;
  language: Locale;
  state: TurnState | null;
}

async function routed(run: Run): Promise<RouterVerdict> {
  const { deps, input, emit, tally, started } = run;
  const locale = input.request.locale;
  emit(stepChunk("route", "route", "running", TEXTS[locale].route));
  const result = await route({
    models: deps.models,
    model: deps.config.models.router,
    question: input.conversation.question,
    earlier: input.conversation.earlier,
    signal: run.signal,
  }).catch((error: unknown) => {
    tally.usage.push(estimatedCall("router", deps.config.models.router));
    throw error;
  });
  tally.usage.push(result.usage);
  run.language = LOCALES.find((candidate) => candidate === result.verdict.language) ?? locale;
  if (result.verdict.injection) tally.refusals.push("router:injection");
  const ms = Math.round(performance.now() - started);
  emit(stepChunk("route", "route", "done", TEXTS[run.language].route, ms));
  return result.verdict;
}

function restoredLedger(conversation: Conversation): { ledger: IdLedger; firstCall: number } {
  const restored = conversation.ledger === null ? null : IdLedger.restore(conversation.ledger);
  return restored?.ok
    ? { ledger: restored.ledger, firstCall: conversation.firstCall }
    : { ledger: new IdLedger(), firstCall: 0 };
}

async function answered(run: Run, verdict: RouterVerdict): Promise<Outcome> {
  const { deps, input, emit, tally, started, language } = run;
  const { request, conversation } = input;
  const at = request.context?.at ?? null;
  const { ledger, firstCall } = restoredLedger(conversation);
  const selected = request.context?.selected ?? null;
  const handle =
    selected === null
      ? null
      : ledger.register({
          kind: selected.kind,
          id: selected.id,
          label: OPEN_LABELS[language][selected.kind],
        });
  const state = new TurnState({
    ledger,
    api: deps.api,
    language,
    emit,
    signal: run.signal,
    limits: deps.config.limits,
    apply: verdict.show,
    at,
    firstCall,
    onInternalError: (tool, name) => {
      tally.refusals.push(`tool_error:${tool}`);
      deps.log?.({ event: "tool_internal_error", tool, name });
    },
  });
  run.state = state;
  const outcome = await new Drafting({
    config: deps.config,
    models: deps.models,
    state,
    conversation: { ...conversation, firstCall },
    facts: {
      language,
      at: at ?? new Date(deps.now()).toISOString(),
      nextCall: state.nextCall,
      selected: selected === null || handle === null ? null : { kind: selected.kind, handle },
      knownHandles: ledgerEntries(ledger).slice(-KNOWN_HANDLES_MAX),
    },
    tally,
    started,
    toolDefinitions: deps.toolDefinitions,
    onModelError: (name) => tally.refusals.push(`model_error:${name}`),
    debug: deps.debug,
  }).run();
  for (const chunk of statementChunks(state.calls)) emit(chunk);
  if (state.calls.length > 0) {
    const context = { language, calls: state.calls, question: conversation.question };
    emit(sourcesChunk(state.calls, context, language));
  }
  const snapshot = ledger.snapshot();
  if (snapshot.ok) {
    emit({
      type: "data-ledger",
      id: "ledger",
      data: { snapshot: snapshot.snapshot, calls: state.nextCall },
    });
  }
  return outcome;
}

function rowOf(run: Run, turnId: string, outcome: Outcome): UsageRow {
  const { deps, tally, state } = run;
  return {
    at: new Date(deps.now()).toISOString(),
    turnId,
    mode: "live",
    language: run.language,
    outcome,
    calls: tally.usage,
    costUsd: tally.usage.reduce((sum, usage) => sum + costUsd(usage, deps.config.prices), 0),
    steps: tally.steps,
    toolCalls: state?.calls.length ?? 0,
    toolErrors: state?.toolErrors ?? 0,
    references: tally.references,
    refusals: tally.refusals,
    shadow: tally.shadow,
    withdrawn: tally.withdrawn,
    actions: state?.actions.length ?? 0,
    firstTextMs: tally.firstTextMs,
    totalMs: Math.round(performance.now() - run.started),
  };
}

/**
 * One question from the gate's admission to the last chunk: the router, the tool loop, the
 * grounded answer and the parts code builds beside it. It returns the usage row of the turn, which
 * holds counts and codes and no text.
 */
export async function runTurn(deps: TurnDeps, input: TurnInput, emit: Emit): Promise<UsageRow> {
  const turnId = deps.newId();
  const run: Run = {
    deps,
    input,
    emit,
    signal: AbortSignal.any([input.signal, AbortSignal.timeout(deps.config.limits.turnMs)]),
    tally: newTally(),
    started: performance.now(),
    language: input.request.locale,
    state: null,
  };
  const metadata = (timing: boolean): MessageMetadata => ({
    turnId,
    mode: "live",
    language: run.language,
    questionId: input.request.questionId ?? null,
    at: input.request.context?.at ?? null,
    ...(timing
      ? {
          timing: {
            firstTextMs: run.tally.firstTextMs,
            totalMs: Math.round(performance.now() - run.started),
          },
        }
      : {}),
  });
  const notice = (kind: NoticeOutcome) =>
    emit({
      type: "data-notice",
      id: "notice",
      data: { kind, text: TEXTS[run.language].notice[kind] },
    });
  let outcome: Outcome = "failed";
  emit({ type: "start", messageId: turnId, messageMetadata: metadata(false) });
  try {
    const verdict = await routed(run);
    outcome =
      verdict.scope === "rail" ? await answered(run, verdict) : SCOPE_OUTCOMES[verdict.scope];
    if (isNoticeOutcome(outcome)) notice(outcome);
  } catch (error) {
    outcome = input.signal.aborted ? "stopped" : "failed";
    if (outcome === "failed") {
      run.tally.refusals.push(`error:${error instanceof Error ? error.name : "unknown"}`);
      notice("failed");
    }
  }
  emit({ type: "finish", messageMetadata: metadata(true) });
  return rowOf(run, turnId, outcome);
}

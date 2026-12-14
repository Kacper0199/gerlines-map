import { randomUUID } from "node:crypto";
import {
  ASSISTANT_PATHS,
  type AssistantChunk,
  type Capabilities,
  ChatRequest,
  ERROR_STATUS,
  type ErrorBody,
  type ErrorCode,
  LOCALES,
  type Locale,
  MESSAGES_MAX,
  QUESTION_MAX,
} from "@gerlines/assistant-contract";
import type { ApiClient, ToolDefinition } from "@gerlines/assistant-tools";
import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { fromAnotherSite } from "./client.ts";
import type { AssistantConfig } from "./config.ts";
import type { Gate } from "./gate.ts";
import { conversationOf } from "./history.ts";
import type { Models } from "./providers.ts";
import { type RecordedStore, replay } from "./recorded.ts";
import { TEXTS } from "./texts.ts";
import { runTurn } from "./turn.ts";
import type { SpendLedger, UsageRow } from "./usage.ts";

export interface AppDeps {
  readonly config: AssistantConfig;
  /** Null in recorded mode. */
  readonly models: Models | null;
  readonly api: ApiClient;
  readonly gate: Gate;
  readonly spend: SpendLedger;
  readonly recorded: RecordedStore;
  /** One line per turn and per refusal, as an object without any text of a conversation. */
  readonly log: (event: Record<string, unknown>) => void;
  readonly now?: () => number;
  /** The client's address for the limits; a fixed word when the request has none. */
  readonly clientOf?: (request: Request) => string;
  readonly toolDefinitions?: readonly ToolDefinition[];
  /** Development only (`ASSISTANT_DEBUG=on`): told the text of a refused draft. */
  readonly debug?: ((event: Record<string, unknown>) => void) | undefined;
}

const BODY_MAX_BYTES = 512 * 1024;
const JSON_CONTENT = /^application\/json\s*(?:;|$)/i;

function refusal(code: ErrorCode, retryAfterSeconds: number | null = null): Response {
  const body: ErrorBody = { error: { code, retryAfterSeconds } };
  return new Response(JSON.stringify(body), {
    status: ERROR_STATUS[code],
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...(retryAfterSeconds === null ? {} : { "retry-after": String(retryAfterSeconds) }),
    },
  });
}

function localeOf(raw: string | undefined): Locale {
  return LOCALES.find((candidate) => candidate === raw) ?? "en";
}

export function capabilitiesOf(deps: AppDeps, locale: Locale): Capabilities {
  const { config } = deps;
  const off = deps.gate.off();
  const mode = off !== null ? "off" : config.mode;
  return {
    version: 1,
    mode,
    offReason: off,
    freeText: mode === "live",
    locale,
    languages: [...LOCALES],
    note: mode === "recorded" ? TEXTS[locale].recordedNote : null,
    limits: {
      questionMaxChars: QUESTION_MAX,
      messagesMax: MESSAGES_MAX,
      questionsPerSession: config.limits.perSession,
    },
    suggestions: mode === "off" ? [] : deps.recorded.suggestions(locale, config.mode),
  };
}

function summary(row: UsageRow): Record<string, unknown> {
  return {
    event: "turn",
    turn: row.turnId,
    mode: row.mode,
    language: row.language,
    outcome: row.outcome,
    costUsd: Number(row.costUsd.toFixed(5)),
    steps: row.steps,
    toolCalls: row.toolCalls,
    refusals: row.refusals.length,
    withdrawn: row.withdrawn,
    firstTextMs: row.firstTextMs,
    totalMs: row.totalMs,
  };
}

/** Answers without a model: the recorded stream of a listed question, or the fixed sentence. */
async function recordedTurn(
  deps: AppDeps,
  request: ChatRequest,
  question: string,
  emit: (chunk: AssistantChunk) => void,
  signal: AbortSignal,
): Promise<void> {
  const started = performance.now();
  const turnId = randomUUID();
  const found = deps.recorded.find(request.questionId, question, request.locale);
  if (found) {
    await replay(found, emit, { delayMs: deps.config.replayDelayMs, signal, turnId });
  } else {
    const metadata = {
      turnId,
      mode: "recorded" as const,
      language: request.locale,
      questionId: null,
      at: request.context?.at ?? null,
    };
    emit({ type: "start", messageId: turnId, messageMetadata: metadata });
    emit({
      type: "data-notice",
      id: "notice",
      data: { kind: "recorded_only", text: TEXTS[request.locale].notice.recorded_only },
    });
    emit({
      type: "finish",
      messageMetadata: { ...metadata, timing: { firstTextMs: null, totalMs: 0 } },
    });
  }
  deps.log({
    event: "turn",
    turn: turnId,
    mode: "recorded",
    outcome: found ? "recorded" : "recorded_only",
    totalMs: Math.round(performance.now() - started),
  });
}

/** The routes of the assistant service; `docs/assistant.md` section 15 is their contract. */
export function createApp(deps: AppDeps): Hono {
  const { config, gate, spend } = deps;
  const now = deps.now ?? Date.now;
  const clientOf = deps.clientOf ?? (() => "local");
  const app = new Hono();

  app.get(ASSISTANT_PATHS.health, (context) => context.json({ ok: true, mode: config.mode }));

  app.get(ASSISTANT_PATHS.capabilities, (context) => {
    context.header("cache-control", "no-store");
    return context.json(capabilitiesOf(deps, localeOf(context.req.query("locale"))));
  });

  const limited = bodyLimit({
    maxSize: BODY_MAX_BYTES,
    onError: () => refusal("invalid_request"),
  });

  app.post(ASSISTANT_PATHS.chat, limited, async (context) => {
    if (fromAnotherSite(context.req.raw.headers, config.allowedOrigins)) {
      deps.log({ event: "refused", code: "cross_site" });
      return refusal("invalid_request");
    }
    if (!JSON_CONTENT.test(context.req.header("content-type") ?? "")) {
      return refusal("invalid_request");
    }
    let body: unknown;
    try {
      body = JSON.parse(await context.req.text());
    } catch {
      return refusal("invalid_request");
    }
    const parsed = ChatRequest.safeParse(body);
    if (!parsed.success) return refusal("invalid_request");
    const request = parsed.data;
    const conversation = conversationOf(request.messages);
    if (conversation === null) return refusal("invalid_request");
    if (conversation.question.length > QUESTION_MAX) return refusal("question_too_long");

    const admission = gate.admit({ client: clientOf(context.req.raw), session: request.session });
    if (!admission.ok) {
      deps.log({ event: "refused", code: admission.code });
      return refusal(admission.code, admission.retryAfterSeconds);
    }
    const signal = context.req.raw.signal;
    const models = deps.models;
    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        const emit = (chunk: AssistantChunk) => {
          if (signal.aborted) return;
          try {
            writer.write(chunk);
          } catch {}
        };
        try {
          if (config.mode !== "live" || models === null) {
            await recordedTurn(deps, request, conversation.question, emit, signal);
            return;
          }
          const row = await runTurn(
            {
              config,
              models,
              api: deps.api,
              now,
              newId: randomUUID,
              ...(deps.toolDefinitions ? { toolDefinitions: deps.toolDefinitions } : {}),
              debug: deps.debug,
              log: deps.log,
            },
            { request, conversation, signal },
            emit,
          );
          spend.add(row);
          deps.log(summary(row));
        } finally {
          admission.release();
        }
      },
      onError: () => "failed",
    });
    return createUIMessageStreamResponse({
      stream,
      headers: { "cache-control": "no-store", "x-accel-buffering": "no" },
    });
  });

  app.notFound(() => new Response("Not found", { status: 404 }));
  app.onError((error) => {
    deps.log({ event: "error", name: error.name });
    return refusal("internal_error");
  });
  return app;
}

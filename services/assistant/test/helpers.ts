import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantChunk, AssistantUIMessage, ChatRequest } from "@gerlines/assistant-contract";
import {
  type Case,
  draftOf,
  frozenAnswer,
  loadGoldenSet,
  type ReferenceRecord,
} from "@gerlines/assistant-evals";
import {
  ApiClient,
  berlinTime,
  TOOLS,
  type ToolDefinition,
  type ToolResult,
  toolError,
} from "@gerlines/assistant-tools";
import { readUIMessageStream, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { type AppDeps, createApp } from "../src/app.ts";
import { type AssistantConfig, configOf, PROVIDER_KEY_ENV } from "../src/config.ts";
import { Gate } from "../src/gate.ts";
import type { Models } from "../src/providers.ts";
import { RecordedStore } from "../src/recorded.ts";
import type { RouterVerdict } from "../src/router.ts";
import { SpendLedger, type UsageRow } from "../src/usage.ts";

const golden = loadGoldenSet();

export function caseOf(id: string): Case {
  const found = golden.cases.find((item) => item.id === id);
  if (!found?.frozen) throw new Error(`no frozen case ${id}`);
  return found;
}

/** The tool package's tools with the frozen results of a case in place of the API. */
export function frozenTools(testCase: Case): ToolDefinition[] {
  return TOOLS.map((definition) => ({
    ...definition,
    execute: async (input: unknown): Promise<ToolResult<unknown>> => {
      const answer = testCase.frozen
        ? frozenAnswer(testCase.frozen, {
            tool: definition.name,
            input: (input ?? {}) as Record<string, unknown>,
          })
        : null;
      if (answer) return answer.result as ToolResult<unknown>;
      return {
        ok: false,
        tool: definition.name,
        error: toolError("not_found"),
        routes: [],
        fetchedAt: berlinTime(0),
      };
    },
  }));
}

export function draft(answer: string, references: readonly ReferenceRecord[]): string {
  return draftOf(answer, references);
}

export interface ScriptedStep {
  readonly text?: string;
  readonly toolCalls?: readonly { readonly tool: string; readonly input: unknown }[];
  readonly usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
}

function usageOf(step: ScriptedStep | undefined) {
  const usage = step?.usage ?? { input: 1000, output: 100 };
  const cacheRead = usage.cacheRead ?? 0;
  const cacheWrite = usage.cacheWrite ?? 0;
  return {
    inputTokens: {
      total: usage.input,
      noCache: usage.input - cacheRead - cacheWrite,
      cacheRead,
      cacheWrite,
    },
    outputTokens: { total: usage.output, text: usage.output, reasoning: undefined },
  };
}

/** A model that plays the given steps in order, one per call, and records what it was sent. */
export function scriptedModel(steps: readonly ScriptedStep[]) {
  const prompts: unknown[] = [];
  let call = 0;
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      prompts.push(options.prompt);
      const step = steps[call];
      call += 1;
      if (step === undefined) throw new Error("the scripted model has no more steps");
      const text = step.text ?? "";
      const pieces = text.match(/[\s\S]{1,11}/g) ?? [];
      return {
        stream: simulateReadableStream({
          chunks: [
            ...(pieces.length > 0 ? [{ type: "text-start" as const, id: "t" }] : []),
            ...pieces.map((delta) => ({ type: "text-delta" as const, id: "t", delta })),
            ...(pieces.length > 0 ? [{ type: "text-end" as const, id: "t" }] : []),
            ...(step.toolCalls ?? []).map((toolCall, index) => ({
              type: "tool-call" as const,
              toolCallId: `tc-${call}-${index}`,
              toolName: toolCall.tool,
              input: JSON.stringify(toolCall.input),
            })),
            {
              type: "finish" as const,
              finishReason: {
                unified:
                  (step.toolCalls?.length ?? 0) > 0 ? ("tool-calls" as const) : ("stop" as const),
                raw: undefined,
              },
              logprobs: undefined,
              usage: usageOf(step),
            },
          ],
        }),
      };
    },
  });
  return { model, prompts, calls: () => call };
}

export function routerModel(verdict: Partial<RouterVerdict> = {}) {
  let calls = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      calls += 1;
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({
              scope: "rail",
              injection: false,
              language: "en",
              show: false,
              ...verdict,
            }),
          },
        ],
        finishReason: { unified: "stop" as const, raw: undefined },
        usage: usageOf({ usage: { input: 400, output: 40 } }),
        warnings: [],
      };
    },
  });
  return { model, calls: () => calls };
}

export function testConfig(env: Record<string, string> = {}): AssistantConfig {
  return configOf(
    {
      [PROVIDER_KEY_ENV]: "test-key",
      ASSISTANT_WORD_DELAY_MS: "0",
      ASSISTANT_USAGE_FILE: join(mkdtempSync(join(tmpdir(), "assistant-usage-")), "usage.jsonl"),
      ...env,
    },
    env.ASSISTANT_RECORDED_DIR ?? mkdtempSync(join(tmpdir(), "assistant-recorded-")),
  );
}

export interface Harness {
  readonly app: ReturnType<typeof createApp>;
  readonly rows: UsageRow[];
  readonly logs: Record<string, unknown>[];
  readonly spend: SpendLedger;
  readonly gate: Gate;
}

export function harness(options: {
  config?: AssistantConfig;
  models?: Models | null;
  tools?: readonly ToolDefinition[];
  now?: () => number;
  spend?: SpendLedger;
  api?: ApiClient;
}): Harness {
  const config = options.config ?? testConfig();
  const spend = options.spend ?? new SpendLedger(null);
  const rows: UsageRow[] = [];
  const add = spend.add.bind(spend);
  spend.add = (row: UsageRow) => {
    rows.push(row);
    add(row);
  };
  const logs: Record<string, unknown>[] = [];
  const now = options.now ?? (() => Date.parse("2026-10-25T16:00:30Z"));
  const gate = new Gate(config, spend, now);
  const deps: AppDeps = {
    config,
    models: options.models === undefined ? null : options.models,
    api:
      options.api ??
      new ApiClient({
        baseUrl: "http://api.invalid",
        fetch: async () => new Response("{}", { status: 503 }),
        now,
      }),
    gate,
    spend,
    recorded: new RecordedStore(config.recordedDir),
    log: (event) => logs.push(event),
    now,
    ...(options.tools ? { toolDefinitions: options.tools } : {}),
  };
  return { app: createApp(deps), rows, logs, spend, gate };
}

export function models(
  answerer: ReturnType<typeof scriptedModel>["model"],
  router: ReturnType<typeof routerModel>["model"],
): Models {
  return {
    router,
    answerer,
    routerOptions: {},
    answererOptions: {},
    cacheBreakpoint: {},
  };
}

export function chatRequest(
  question: string,
  more: Partial<ChatRequest> = {},
): Record<string, unknown> {
  return {
    id: "chat-1",
    trigger: "submit-message",
    messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: question }] }],
    locale: "en",
    session: "test-session-1",
    ...more,
  };
}

export interface Answer {
  readonly status: number;
  readonly chunks: AssistantChunk[];
  readonly message: AssistantUIMessage | null;
  readonly body: unknown;
}

/** Posts a chat request and reads the answer as the chunks sent and the message a chat hook builds. */
export async function ask(
  app: Harness["app"],
  body: unknown,
  init: RequestInit = {},
): Promise<Answer> {
  const response = await app.request("/assistant/v1/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...init,
  });
  const raw = await response.text();
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    return { status: response.status, chunks: [], message: null, body: JSON.parse(raw) };
  }
  const chunks = raw
    .split("\n\n")
    .filter((event) => event.startsWith("data: ") && event !== "data: [DONE]")
    .map((event) => JSON.parse(event.slice(6)) as AssistantChunk);
  const stream = new ReadableStream<AssistantChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(structuredClone(chunk));
      controller.close();
    },
  });
  let message: AssistantUIMessage | null = null;
  for await (const next of readUIMessageStream<AssistantUIMessage>({ stream })) message = next;
  return { status: response.status, chunks, message, body: null };
}

export function partsOf<T extends AssistantChunk["type"]>(
  answer: Answer,
  type: T,
): Extract<AssistantChunk, { type: T }>[] {
  return answer.chunks.filter((chunk) => chunk.type === type) as Extract<
    AssistantChunk,
    { type: T }
  >[];
}

export type Fault =
  | { readonly kind: "refuse"; readonly error: Error }
  | {
      readonly kind: "break";
      readonly text: string;
      readonly error: Error;
      /** How the stream breaks: an error part, or the stream itself erroring as a dropped connection does. */
      readonly via?: "part" | "stream";
    }
  | { readonly kind: "endless"; readonly text: string; readonly hearsAbort: boolean };

/**
 * An answering model that fails the way a provider does: it refuses the call before any token,
 * breaks off after some text with an error part or a stream error, or streams forever, with or without heeding the
 * abort signal it is given. It tells when its stream has started.
 */
export function faultyModel(fault: Fault) {
  let calls = 0;
  let started = () => {};
  const streaming = new Promise<void>((resolve) => {
    started = resolve;
  });
  const pieces = (text: string) => text.match(/[\s\S]{1,11}/g) ?? [];
  const model = new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      calls += 1;
      if (fault.kind === "refuse") throw fault.error;
      if (fault.kind === "break" && fault.via === "stream") {
        started();
        const queued = pieces(fault.text);
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "text-start", id: "t" });
            },
            pull(controller) {
              const delta = queued.shift();
              if (delta === undefined) controller.error(fault.error);
              else controller.enqueue({ type: "text-delta", id: "t", delta });
            },
          }),
        };
      }
      if (fault.kind === "break") {
        started();
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start" as const, id: "t" },
              ...pieces(fault.text).map((delta) => ({
                type: "text-delta" as const,
                id: "t",
                delta,
              })),
              { type: "error" as const, error: fault.error },
            ],
          }),
        };
      }
      const text = pieces(fault.text);
      let timer: ReturnType<typeof setInterval> | undefined;
      return {
        stream: new ReadableStream({
          start(controller) {
            started();
            controller.enqueue({ type: "text-start", id: "t" });
            let index = 0;
            timer = setInterval(() => {
              controller.enqueue({
                type: "text-delta",
                id: "t",
                delta: text[index % text.length] ?? " ",
              });
              index += 1;
            }, 5);
            if (fault.hearsAbort) {
              abortSignal?.addEventListener("abort", () => {
                clearInterval(timer);
                controller.error(new DOMException("stopped", "AbortError"));
              });
            }
          },
          cancel() {
            clearInterval(timer);
          },
        }),
      };
    },
  });
  return { model, calls: () => calls, streaming };
}

/** A model whose first calls fail as the provider refuses them, then plays the given steps. */
export function refusingFirst(failures: readonly Error[], steps: readonly ScriptedStep[]) {
  const scripted = scriptedModel(steps);
  let calls = 0;
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      calls += 1;
      const failure = failures[calls - 1];
      if (failure) throw failure;
      return await scripted.model.doStream(options);
    },
  });
  return { model, calls: () => calls };
}

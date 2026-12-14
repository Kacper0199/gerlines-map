import { readFileSync } from "node:fs";
import type { AssistantUIMessage } from "@gerlines/assistant-contract";
import { assistantCopyFor } from "@gerlines/i18n/assistant";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canRetry, failureOf, failureText } from "./errors.ts";
import {
  anySignal,
  CHAT_CAP_MS,
  CHAT_IDLE_MS,
  createTransport,
  SERVICE_TURN_MAX_MS,
} from "./transport.ts";

const question: AssistantUIMessage = {
  id: "q1",
  role: "user",
  parts: [{ type: "text", text: "Which trains are late in Köln?" }],
};

const STREAM_HEADERS = {
  "content-type": "text/event-stream",
  "x-vercel-ai-ui-message-stream": "v1",
};

function send(
  fetch: typeof globalThis.fetch,
  limits: { idleMs: number; capMs: number },
  abortSignal?: AbortSignal,
) {
  return createTransport({ fetch, ...limits }).sendMessages({
    chatId: "c1",
    messages: [question],
    abortSignal,
    trigger: "submit-message",
    messageId: undefined,
  });
}

const line = (chunk: object) => new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`);

/** A stream that sends a word every `everyMs` until `forMs` have passed, then ends; `forMs` null never ends. */
function talking(everyMs: number, forMs: number | null): ReadableStream<Uint8Array> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new ReadableStream({
    start(controller) {
      let elapsed = 0;
      controller.enqueue(line({ type: "start", messageId: "m1" }));
      controller.enqueue(line({ type: "text-start", id: "t1" }));
      const tick = () => {
        elapsed += everyMs;
        if (forMs !== null && elapsed > forMs) {
          controller.enqueue(line({ type: "text-end", id: "t1" }));
          controller.enqueue(line({ type: "finish" }));
          controller.close();
          return;
        }
        controller.enqueue(line({ type: "text-delta", id: "t1", delta: "word " }));
        timer = setTimeout(tick, everyMs);
      };
      timer = setTimeout(tick, everyMs);
    },
    cancel() {
      clearTimeout(timer);
    },
  });
}

async function drain(stream: ReadableStream<{ type: string }>): Promise<string[]> {
  const reader = stream.getReader();
  const types: string[] = [];
  for (;;) {
    const next = await reader.read();
    if (next.done) return types;
    types.push(next.value.type);
  }
}

async function caught(work: Promise<unknown>): Promise<Error> {
  try {
    await work;
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error("expected the chat to stop waiting");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the chat's limits", () => {
  it("caps one answer above the longest turn the service may run, read from the service's config", () => {
    const config = readFileSync(
      new URL("../../../../../services/assistant/src/config.ts", import.meta.url),
      "utf8",
    );
    const max = /"ASSISTANT_TURN_MS",\s*[\d_]+,\s*\{[^}]*max:\s*([\d_]+)/.exec(config)?.[1];
    expect(max).toBeDefined();
    expect(SERVICE_TURN_MAX_MS).toBe(Number(max?.replaceAll("_", "")));
    expect(CHAT_CAP_MS).toBeGreaterThan(SERVICE_TURN_MAX_MS);
    expect(CHAT_IDLE_MS).toBeLessThan(CHAT_CAP_MS);
  });

  it("stops waiting for an answer that never starts and says the assistant did not answer in time", async () => {
    let seen: AbortSignal | undefined;
    const hanging: typeof globalThis.fetch = (_input, init) => {
      seen = init?.signal ?? undefined;
      return new Promise(() => {});
    };
    const error = await caught(send(hanging, { idleMs: 30, capMs: 5_000 }));
    expect(failureOf(error).code).toBe("timeout");
    expect(failureText(assistantCopyFor("en"), failureOf(error).code)).toBe(
      "The assistant did not answer in time",
    );
    expect(canRetry("timeout")).toBe(true);
    expect(seen?.aborted).toBe(true);
  });

  it("stops waiting for an answer that started and then went silent", async () => {
    let seen: AbortSignal | undefined;
    const silent: typeof globalThis.fetch = async (_input, init) => {
      seen = init?.signal ?? undefined;
      return new Response(new ReadableStream({ start() {} }), { headers: STREAM_HEADERS });
    };
    const stream = await send(silent, { idleMs: 30, capMs: 5_000 });
    const error = await caught(drain(stream));
    expect(failureOf(error).code).toBe("timeout");
    expect(seen?.aborted).toBe(true);
  });

  it("does not cut an answer that is still sending words at 90 s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const slow: typeof globalThis.fetch = async () =>
      new Response(talking(10_000, 95_000), { headers: STREAM_HEADERS });
    const stream = await send(slow, { idleMs: CHAT_IDLE_MS, capMs: CHAT_CAP_MS });
    const types = drain(stream);
    for (let step = 0; step < 24; step += 1) await vi.advanceTimersByTimeAsync(5_000);
    const seen = await types;
    expect(seen.at(-1)).toBe("finish");
    expect(seen.filter((type) => type === "text-delta")).toHaveLength(9);
  });

  it("does not cut a turn that is silent for 45 s while a tool call runs, then answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const toolCall: typeof globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(line({ type: "start", messageId: "m1" }));
            controller.enqueue(
              line({
                type: "data-step",
                id: "call-1",
                data: {
                  kind: "tool",
                  state: "running",
                  label: "Board",
                  tool: "board",
                  call: 1,
                  ms: null,
                },
              }),
            );
            setTimeout(() => {
              controller.enqueue(line({ type: "text-start", id: "t1" }));
              controller.enqueue(line({ type: "text-delta", id: "t1", delta: "Two trains." }));
              controller.enqueue(line({ type: "text-end", id: "t1" }));
              controller.enqueue(line({ type: "finish" }));
              controller.close();
            }, 45_000);
          },
        }),
        { headers: STREAM_HEADERS },
      );
    const stream = await send(toolCall, { idleMs: CHAT_IDLE_MS, capMs: CHAT_CAP_MS });
    const types = drain(stream);
    for (let step = 0; step < 10; step += 1) await vi.advanceTimersByTimeAsync(5_000);
    const seen = await types;
    expect(seen.at(-1)).toBe("finish");
    expect(seen).toContain("text-delta");
  });

  it("cuts an answer at the cap even while it keeps sending", async () => {
    const endless: typeof globalThis.fetch = async () =>
      new Response(talking(5, null), { headers: STREAM_HEADERS });
    const stream = await send(endless, { idleMs: 60, capMs: 150 });
    const error = await caught(drain(stream));
    expect(failureOf(error).code).toBe("timeout");
  });

  it("lets a paced recorded answer through untouched", async () => {
    const recorded: typeof globalThis.fetch = async () =>
      new Response(talking(5, 60), { headers: STREAM_HEADERS });
    const types = await drain(await send(recorded, { idleMs: 40, capMs: 5_000 }));
    expect(types[0]).toBe("start");
    expect(types.at(-1)).toBe("finish");
  });

  it("leaves a stop by the reader a stop, not a failure", async () => {
    const stop = new AbortController();
    let asked: () => void = () => {};
    const sent = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const hanging: typeof globalThis.fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("stopped", "AbortError")),
        );
        asked();
      });
    const pending = caught(send(hanging, { idleMs: 2_000, capMs: 5_000 }, stop.signal));
    await sent;
    stop.abort();
    const error = await pending;
    expect(error.name).toBe("AbortError");
  });
});

describe("joining abort signals without AbortSignal.any", () => {
  it("aborts with the reason of the first signal that aborts", () => {
    const reader = new AbortController();
    const deadline = new AbortController();
    const joined = anySignal([reader.signal, deadline.signal], undefined);
    expect(joined.aborted).toBe(false);
    deadline.abort("late");
    expect(joined.aborted).toBe(true);
    expect(joined.reason).toBe("late");
  });

  it("is aborted at once when a signal already is", () => {
    const done = new AbortController();
    done.abort("stopped");
    const joined = anySignal([done.signal, new AbortController().signal], undefined);
    expect(joined.aborted).toBe(true);
    expect(joined.reason).toBe("stopped");
  });
});

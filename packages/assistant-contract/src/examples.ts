import journeyPl from "../examples/journey-options.pl.json" with { type: "json" };
import networkDe from "../examples/network-today.de.json" with { type: "json" };
import outOfScopeEn from "../examples/out-of-scope.en.json" with { type: "json" };
import recordedOnlyDe from "../examples/recorded-only.de.json" with { type: "json" };
import stationEn from "../examples/station-today.en.json" with { type: "json" };
import trainEn from "../examples/train-delay.en.json" with { type: "json" };
import withdrawnEn from "../examples/withdrawn.en.json" with { type: "json" };
import type { ScreenAction } from "./actions.ts";
import type { AssistantChunk } from "./message.ts";
import type { Locale } from "./parts.ts";

/**
 * A whole answer as the service streams it, for building and testing the panel without a model.
 * `composed`: written by code from recorded tool results and a hand-written draft; its ids are
 * made up. `recorded`: the stream of a real model run against the local world.
 */
export interface ExampleStream {
  readonly id: string;
  readonly origin: "composed" | "recorded";
  readonly locale: Locale;
  readonly question: string;
  readonly questionId: string | null;
  readonly note: string;
  readonly chunks: readonly AssistantChunk[];
}

export const EXAMPLES = Object.fromEntries(
  (
    [
      trainEn,
      stationEn,
      networkDe,
      journeyPl,
      outOfScopeEn,
      recordedOnlyDe,
      withdrawnEn,
    ] as unknown as ExampleStream[]
  ).map((example) => [example.id, example]),
) as Readonly<Record<string, ExampleStream>>;

export const EXAMPLE_HEADERS = {
  "content-type": "text/event-stream",
  "cache-control": "no-cache",
  "x-vercel-ai-ui-message-stream": "v1",
} as const;

/** The server-sent events of a stream, one string per event, the closing `[DONE]` included. */
export function sseEvents(chunks: readonly AssistantChunk[]): string[] {
  return [...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`), "data: [DONE]\n\n"];
}

/** The same stream with every screen action passed through `rewrite`, to put ids of a test world in. */
export function withActions(
  example: ExampleStream,
  rewrite: (action: ScreenAction) => ScreenAction,
): ExampleStream {
  return {
    ...example,
    chunks: example.chunks.map((chunk) =>
      chunk.type === "data-action"
        ? { ...chunk, data: { ...chunk.data, action: rewrite(chunk.data.action) } }
        : chunk,
    ),
  };
}

/**
 * The answer of the chat route for an example, as a fetch would get it: the events one by one,
 * `chunkDelayMs` apart, ending early when `signal` aborts.
 */
export function exampleResponse(
  example: ExampleStream,
  options: { readonly chunkDelayMs?: number; readonly signal?: AbortSignal } = {},
): Response {
  const events = sseEvents(example.chunks);
  const encoder = new TextEncoder();
  const delay = options.chunkDelayMs ?? 0;
  let position = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (options.signal?.aborted || position >= events.length) {
        controller.close();
        return;
      }
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      controller.enqueue(encoder.encode(events[position]));
      position += 1;
    },
  });
  return new Response(body, { status: 200, headers: EXAMPLE_HEADERS });
}

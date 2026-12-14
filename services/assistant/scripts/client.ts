import {
  ASSISTANT_PATHS,
  type AssistantChunk,
  type AssistantUIMessage,
} from "@gerlines/assistant-contract";
import { readUIMessageStream } from "ai";

export interface Reply {
  readonly status: number;
  /** The body of an answer that is no stream. */
  readonly body: string;
  readonly chunks: AssistantChunk[];
  readonly message: AssistantUIMessage | null;
  readonly firstByteMs: number;
  readonly firstTextMs: number | null;
  readonly totalMs: number;
}

function eventsOf(buffer: string): { chunks: AssistantChunk[]; rest: string } {
  const events = buffer.split("\n\n");
  const rest = events.pop() ?? "";
  const chunks = events
    .filter((event) => event.startsWith("data: ") && event !== "data: [DONE]")
    .map((event) => JSON.parse(event.slice(6)) as AssistantChunk);
  return { chunks, rest };
}

async function messageOf(chunks: readonly AssistantChunk[]): Promise<AssistantUIMessage | null> {
  const stream = new ReadableStream<AssistantChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(structuredClone(chunk));
      controller.close();
    },
  });
  let message: AssistantUIMessage | null = null;
  for await (const next of readUIMessageStream<AssistantUIMessage>({ stream })) message = next;
  return message;
}

/** Posts a chat request to a running service over HTTP and reads its stream to the end. */
export async function postChat(base: string, body: unknown): Promise<Reply> {
  const started = performance.now();
  const response = await fetch(`${base}${ASSISTANT_PATHS.chat}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const firstByteMs = Math.round(performance.now() - started);
  const chunks: AssistantChunk[] = [];
  let firstTextMs: number | null = null;
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const bytes of response.body ?? []) {
    buffer += decoder.decode(bytes as Uint8Array, { stream: true });
    const read = eventsOf(buffer);
    buffer = read.rest;
    if (read.chunks.some((chunk) => chunk.type === "text-delta")) {
      firstTextMs ??= Math.round(performance.now() - started);
    }
    chunks.push(...read.chunks);
  }
  return {
    status: response.status,
    body: buffer,
    chunks,
    message: await messageOf(chunks),
    firstByteMs,
    firstTextMs,
    totalMs: Math.round(performance.now() - started),
  };
}

export function chunksOf<T extends AssistantChunk["type"]>(
  reply: Reply,
  type: T,
): Extract<AssistantChunk, { type: T }>[] {
  return reply.chunks.filter((chunk) => chunk.type === type) as Extract<
    AssistantChunk,
    { type: T }
  >[];
}

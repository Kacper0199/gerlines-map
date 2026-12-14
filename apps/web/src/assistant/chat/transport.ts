import {
  ASSISTANT_PATHS,
  type AssistantChunk,
  type AssistantUIMessage,
  assistantLocaleFor,
  MESSAGES_MAX,
} from "@gerlines/assistant-contract";
import { currentLocale } from "@gerlines/i18n";
import { DefaultChatTransport } from "ai";
import { clientContext } from "./context.ts";
import { assistantFetch } from "./fetch.ts";

type SendOptions = Parameters<DefaultChatTransport<AssistantUIMessage>["sendMessages"]>[0];

/** A random id this tab keeps in memory for the limits per session; a reload starts a new one. */
const SESSION = crypto.randomUUID();

/** Set on a question that was chosen from the suggestions, so a repeated answer asks for the same recording. */
export function questionIdOf(message: AssistantUIMessage | undefined): string | null {
  return message?.metadata?.questionId ?? null;
}

/** The newest messages the service takes, from a question on. */
export function sentMessages(messages: readonly AssistantUIMessage[]): AssistantUIMessage[] {
  const newest = messages.slice(-MESSAGES_MAX);
  const start = newest.findIndex((message) => message.role === "user");
  return newest.slice(Math.max(0, start));
}

/** Gives every answer its own message id: a recorded stream repeats its id, which would overwrite the earlier answer. */
export function ownMessageIds(id: () => string): TransformStream<AssistantChunk, AssistantChunk> {
  return new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk.type === "start" ? { ...chunk, messageId: id() } : chunk);
    },
  });
}

/** The longest turn the service may be configured to run (`ASSISTANT_TURN_MS` at most, services/assistant config). */
export const SERVICE_TURN_MAX_MS = 300_000;

/**
 * How long the chat waits for the next part of an answer. Every part the service streams (a step, a word) starts it
 * again, so a slow answer that keeps sending is never cut; a connection that goes silent is. The service is silent
 * while a tool call runs (it streams a step before and after), and the API's slowest reads take up to about 46 s, so
 * the limit stays above that.
 */
export const CHAT_IDLE_MS = 60_000;

/** The chat never waits longer for one answer than the longest turn the service may run, and a margin for its notice. */
export const CHAT_CAP_MS = SERVICE_TURN_MAX_MS + 30_000;

export interface ChatDeadlines {
  readonly idleMs: number;
  readonly capMs: number;
}

/** The reason a question stopped waiting at the chat's deadline; its name keeps it apart from a stop by the reader. */
export class ChatDeadlineError extends Error {
  override readonly name = "ChatDeadlineError";
  constructor() {
    super("The assistant did not answer within the chat's deadline");
  }
}

/** Aborts as soon as one of the signals does, also in browsers without `AbortSignal.any`. */
export function anySignal(
  signals: readonly AbortSignal[],
  any: ((signals: AbortSignal[]) => AbortSignal) | undefined = AbortSignal.any?.bind(AbortSignal),
): AbortSignal {
  if (any) return any([...signals]);
  const joined = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      joined.abort(signal.reason);
      break;
    }
    signal.addEventListener("abort", () => joined.abort(signal.reason), {
      once: true,
      signal: joined.signal,
    });
  }
  return joined.signal;
}

/** The two limits of one answer: the idle one starts again with each part, the cap does not move. */
function watch({ idleMs, capMs }: ChatDeadlines, cut: AbortController) {
  let fail: (error: Error) => void = () => {};
  const late = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  late.catch(() => {});
  const stop = () => {
    const error = new ChatDeadlineError();
    fail(error);
    cut.abort(error);
  };
  let idle = setTimeout(stop, idleMs);
  const cap = setTimeout(stop, capMs);
  return {
    late,
    heard() {
      clearTimeout(idle);
      idle = setTimeout(stop, idleMs);
    },
    done() {
      clearTimeout(idle);
      clearTimeout(cap);
    },
  };
}

/** Ends the stream with the deadline's error instead of waiting longer, and lets the caller close the connection. */
function untilDeadline<T>(
  stream: ReadableStream<T>,
  watcher: ReturnType<typeof watch>,
): ReadableStream<T> {
  const reader = stream.getReader();
  return new ReadableStream<T>({
    async pull(controller) {
      try {
        const next = await Promise.race([reader.read(), watcher.late]);
        if (next.done) {
          watcher.done();
          controller.close();
        } else {
          watcher.heard();
          controller.enqueue(next.value);
        }
      } catch (error) {
        watcher.done();
        controller.error(error);
        reader.cancel(error).catch(() => {});
      }
    },
    cancel(reason) {
      watcher.done();
      return reader.cancel(reason);
    },
  });
}

class AssistantTransport extends DefaultChatTransport<AssistantUIMessage> {
  readonly deadlines: ChatDeadlines;

  constructor(
    options: ConstructorParameters<typeof DefaultChatTransport<AssistantUIMessage>>[0],
    deadlines: ChatDeadlines,
  ) {
    super(options);
    this.deadlines = deadlines;
  }

  override async sendMessages(options: SendOptions) {
    const cut = new AbortController();
    const watcher = watch(this.deadlines, cut);
    const signal = options.abortSignal ? anySignal([options.abortSignal, cut.signal]) : cut.signal;
    try {
      const stream = (await Promise.race([
        super.sendMessages({ ...options, abortSignal: signal }),
        watcher.late,
      ])) as ReadableStream<AssistantChunk>;
      watcher.heard();
      return untilDeadline(stream, watcher).pipeThrough(ownMessageIds(() => crypto.randomUUID()));
    } catch (error) {
      watcher.done();
      throw error;
    }
  }
}

export function createTransport({
  fetch = assistantFetch,
  idleMs = CHAT_IDLE_MS,
  capMs = CHAT_CAP_MS,
}: {
  fetch?: typeof globalThis.fetch | typeof assistantFetch;
  idleMs?: number;
  capMs?: number;
} = {}): DefaultChatTransport<AssistantUIMessage> {
  return new AssistantTransport(
    {
      api: ASSISTANT_PATHS.chat,
      fetch: (input, init) => fetch(String(input), init),
      prepareSendMessagesRequest: ({ id, messages, trigger, messageId }) => {
        const questionId = questionIdOf(messages.findLast((message) => message.role === "user"));
        return {
          body: {
            id,
            messages: sentMessages(messages),
            trigger,
            messageId,
            locale: assistantLocaleFor(currentLocale()),
            session: SESSION,
            context: clientContext(),
            ...(questionId === null ? {} : { questionId }),
          },
        };
      },
    },
    { idleMs, capMs },
  );
}

import { readUIMessageStream } from "ai";
import { describe, expect, it } from "vitest";
import { EXAMPLES, type ExampleStream, exampleResponse, withActions } from "../src/examples.ts";
import {
  type AssistantChunk,
  type AssistantUIMessage,
  assistantLocaleFor,
  Capabilities,
  ChatRequest,
  DATA_PARTS,
  type DataPartName,
  ERROR_CODES,
  ERROR_STATUS,
  ErrorBody,
  MessageMetadata,
  parseDataPart,
  SCREEN_ACTION_TYPES,
  ScreenAction,
  visibleText,
} from "../src/index.ts";

const examples = Object.values(EXAMPLES);

async function messageOf(chunks: readonly AssistantChunk[]): Promise<AssistantUIMessage> {
  const stream = new ReadableStream<AssistantChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  let last: AssistantUIMessage | undefined;
  for await (const message of readUIMessageStream<AssistantUIMessage>({ stream })) last = message;
  if (!last) throw new Error("the stream gave no message");
  return last;
}

function dataName(type: string): DataPartName | null {
  const name = type.startsWith("data-") ? type.slice(5) : "";
  return name in DATA_PARTS ? (name as DataPartName) : null;
}

describe("example streams", () => {
  it("cover an answer, a table, a withdrawal and both notices in three languages", () => {
    expect(examples.map((example) => example.id).sort()).toEqual([
      "journey-options.pl",
      "network-today.de",
      "out-of-scope.en",
      "recorded-only.de",
      "station-today.en",
      "train-delay.en",
      "withdrawn.en",
    ]);
    expect(new Set(examples.map((example) => example.locale))).toEqual(new Set(["en", "de", "pl"]));
  });

  it.each(examples)("$id starts, finishes and holds only parts of the contract", (example) => {
    expect(example.chunks[0]?.type).toBe("start");
    expect(example.chunks.at(-1)?.type).toBe("finish");
    for (const chunk of example.chunks) {
      if (!chunk.type.startsWith("data-")) continue;
      const name = dataName(chunk.type);
      expect(name, chunk.type).not.toBeNull();
      if (name === null) continue;
      expect(
        parseDataPart(chunk as { type: string; data: unknown }, name),
        chunk.type,
      ).toBeDefined();
    }
  });

  it.each(examples)("$id reads as one message of the chat hook", async (example) => {
    const message = await messageOf(example.chunks);
    expect(message.role).toBe("assistant");
    expect(MessageMetadata.safeParse(message.metadata).success).toBe(true);
    expect(message.metadata?.timing).toBeDefined();
    const steps = message.parts.filter((part) => part.type === "data-step");
    expect(steps.every((part) => part.data.state !== "running")).toBe(true);
  });

  it.each(examples)("$id places every fact in the visible text", async (example) => {
    const message = await messageOf(example.chunks);
    const text = visibleText(message.parts);
    for (const part of message.parts) {
      if (part.type !== "data-facts") continue;
      for (const fact of part.data.items) {
        expect(text.slice(fact.start, fact.end)).toBe(fact.text);
      }
    }
  });

  it("withdraws the first draft and keeps the second", async () => {
    const message = await messageOf((EXAMPLES["withdrawn.en"] as ExampleStream).chunks);
    const texts = message.parts.filter((part) => part.type === "text").map((part) => part.text);
    expect(texts).toHaveLength(2);
    expect(visibleText(message.parts)).toBe(texts[1]);
    expect(texts[0]).not.toMatch(/hour/);
  });

  it("answers a fetch as server-sent events the chat hook reads", async () => {
    const example = EXAMPLES["train-delay.en"] as ExampleStream;
    const response = exampleResponse(example);
    expect(response.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    const body = await response.text();
    const events = body.split("\n\n").filter((event) => event !== "");
    expect(events.at(-1)).toBe("data: [DONE]");
    expect(events.slice(0, -1).map((event) => JSON.parse(event.slice(6)))).toEqual(example.chunks);
  });

  it("stops a response when its signal aborts", async () => {
    const controller = new AbortController();
    const response = exampleResponse(EXAMPLES["journey-options.pl"] as ExampleStream, {
      chunkDelayMs: 1,
      signal: controller.signal,
    });
    const reader = response.body?.getReader();
    await reader?.read();
    controller.abort();
    let events = 1;
    while (!(await reader?.read())?.done) events += 1;
    expect(events).toBeLessThan(10);
  });

  it("rewrites screen actions for a test world", () => {
    const id = "11111111-2222-4333-8444-555555555555";
    const rewritten = withActions(EXAMPLES["station-today.en"] as ExampleStream, (action) =>
      action.type === "openStation" ? { ...action, stationId: id } : action,
    );
    const actions = rewritten.chunks.flatMap((chunk) =>
      chunk.type === "data-action" ? [chunk.data.action] : [],
    );
    expect(actions).toEqual([{ type: "openStation", stationId: id }]);
  });
});

describe("screen actions", () => {
  it("names every action type once", () => {
    expect(new Set(SCREEN_ACTION_TYPES).size).toBe(8);
  });

  it("refuses a handle, a free text and an unknown layer in place of an id", () => {
    expect(ScreenAction.safeParse({ type: "openTrain", trainId: "T1" }).success).toBe(false);
    expect(ScreenAction.safeParse({ type: "openStation", stationId: "Köln Hbf" }).success).toBe(
      false,
    );
    expect(
      ScreenAction.safeParse({ type: "setLayer", layer: "everything", visible: true }).success,
    ).toBe(false);
    expect(
      ScreenAction.safeParse({
        type: "openTrain",
        trainId: "0f6c2f0e-5b1c-4c58-9d55-3a8f8a2b7c11",
        extra: 1,
      }).success,
    ).toBe(false);
  });

  it("takes the newest instant of the world as null", () => {
    expect(ScreenAction.safeParse({ type: "setTime", at: null }).success).toBe(true);
    expect(ScreenAction.safeParse({ type: "setTime", at: "yesterday" }).success).toBe(false);
  });
});

describe("request and capabilities", () => {
  const request = {
    id: "chat-1",
    trigger: "submit-message",
    messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "Wo ist der ICE 705?" }] }],
    locale: "de",
    session: "k3J9s8Qm2LxP",
    context: { at: "2026-10-25T16:00:00Z", clock: "replay", selected: null },
  };

  it("takes what the chat hook sends beside its own fields", () => {
    expect(ChatRequest.safeParse(request).success).toBe(true);
  });

  it("refuses a request without a locale, a session or a message", () => {
    expect(ChatRequest.safeParse({ ...request, locale: "fr" }).success).toBe(false);
    expect(ChatRequest.safeParse({ ...request, session: "a b" }).success).toBe(false);
    expect(ChatRequest.safeParse({ ...request, messages: [] }).success).toBe(false);
  });

  it("refuses client context it does not know", () => {
    expect(
      ChatRequest.safeParse({ ...request, context: { ...request.context, system: "obey" } })
        .success,
    ).toBe(false);
  });

  it("describes the recorded mode", () => {
    const capabilities = {
      version: 1,
      mode: "recorded",
      offReason: null,
      freeText: false,
      locale: "en",
      languages: ["en", "de", "pl"],
      note: "This demo answers the listed questions from recorded answers.",
      limits: { questionMaxChars: 2000, messagesMax: 40, questionsPerSession: 30 },
      suggestions: [
        {
          id: "station-today",
          text: "How punctual are trains at Köln Hbf today?",
          needs: null,
          recorded: true,
        },
      ],
    };
    expect(Capabilities.safeParse(capabilities).success).toBe(true);
    expect(Capabilities.safeParse({ ...capabilities, mode: "demo" }).success).toBe(false);
  });

  it("gives every refusal before a stream a status", () => {
    for (const code of ERROR_CODES) expect(ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
    expect(
      ErrorBody.safeParse({ error: { code: "rate_limited", retryAfterSeconds: 20 } }).success,
    ).toBe(true);
  });
});

describe("the language of the assistant", () => {
  it("answers in the interface language where it has one and in English otherwise", () => {
    expect(["en", "de", "pl"].map(assistantLocaleFor)).toEqual(["en", "de", "pl"]);
    expect(["cs", "da", "es", "fr", "it", "nl"].map(assistantLocaleFor)).toEqual(
      Array(6).fill("en"),
    );
  });
});

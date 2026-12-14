import { visibleText } from "@gerlines/assistant-contract";
import { ApiClient, IdLedger, TOOLS, type ToolDefinition } from "@gerlines/assistant-tools";
import { APICallError } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MODELS } from "../src/config.ts";
import { modelTools } from "../src/tools.ts";
import { TurnState } from "../src/turn-state.ts";
import { estimatedCall } from "../src/usage.ts";
import {
  type Answer,
  ask,
  chatRequest,
  faultyModel,
  harness,
  models,
  partsOf,
  refusingFirst,
  routerModel,
  scriptedModel,
  testConfig,
} from "./helpers.ts";

const TRAIN_ID = "0f6c2f0e-5b1c-4c58-9d55-3a8f8a2b7c11";
const ON_TRAIN = {
  context: { at: "2026-10-25T16:00:00Z", selected: { kind: "train" as const, id: TRAIN_ID } },
};
const QUESTION = "How late is this train?";
const PROSE =
  "The open train runs on its line between the stations of its route. The realtime feed of the operator holds its status as the service reads it for the map. It lists the stops the train has passed and the stops that are still ahead of it on this trip. The feed also says whether the train runs as planned today. ";
const MISSING = "The status of the open train could not be read, so its delay is missing.";
const INVENTED = "The open train is 12 minutes late.";
const TURN_MS = 7_777;

async function post(app: ReturnType<typeof harness>["app"], init: RequestInit): Promise<Response> {
  return await app.request("/assistant/v1/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    ...init,
  });
}

async function until(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 300 && !done(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Stands in for the turn's deadline: the turn's own timeout signal fires when the test says so. */
function turnDeadline(): { fire: () => void } {
  const deadline = new AbortController();
  const original = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) =>
    ms === TURN_MS ? deadline.signal : original(ms),
  );
  return {
    fire: () => deadline.abort(new DOMException("The turn took too long", "TimeoutError")),
  };
}

function shownAsAnswer(answer: Answer): string {
  return visibleText(answer.message?.parts ?? []);
}

function afterFinish(answer: Answer): string[] {
  const end = answer.chunks.findIndex((chunk) => chunk.type === "finish");
  return answer.chunks.slice(end + 1).map((chunk) => chunk.type);
}

function openSteps(answer: Answer): string[] {
  const last = new Map<string, string>();
  for (const chunk of partsOf(answer, "data-step")) last.set(chunk.id ?? "", chunk.data.state);
  return [...last].filter(([, state]) => state === "running").map(([id]) => id);
}

function apiAnswering(fetch: (url: URL, init: RequestInit) => Promise<Response>, timeoutMs = 50) {
  return new ApiClient({
    baseUrl: "http://api.invalid",
    fetch: fetch as never,
    timeoutMs,
    now: () => Date.parse("2026-10-25T16:00:30Z"),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a provider that fails before its first token", () => {
  it("ends in the failed notice, no text and a usage row at an estimate", async () => {
    const answerer = faultyModel({ kind: "refuse", error: new Error("connection reset") });
    const { app, rows } = harness({ models: models(answerer.model, routerModel().model) });
    const answer = await ask(app, chatRequest(QUESTION, ON_TRAIN));
    expect(answer.status).toBe(200);
    expect(shownAsAnswer(answer)).toBe("");
    expect(partsOf(answer, "text-delta")).toEqual([]);
    expect(partsOf(answer, "data-notice").map((part) => part.data.kind)).toEqual(["failed"]);
    expect(openSteps(answer)).toEqual([]);
    expect(answer.chunks.at(-1)?.type).toBe("finish");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outcome).toBe("failed");
    expect(rows[0]?.calls.map((call) => call.role)).toEqual(["router", "answerer"]);
    expect(rows[0]?.calls[1]).toEqual(estimatedCall("answerer", DEFAULT_MODELS.answerer));
    expect(rows[0]?.refusals).toContain("model_error:Error");
  });
});

describe("a provider that breaks off mid-stream", () => {
  const broken = (via: "part" | "stream" = "part") =>
    faultyModel({ kind: "break", text: PROSE, error: new Error("overloaded"), via });

  it.each([
    ["live", "0", true, "part"],
    ["live", "20", null, "part"],
    ["held", "0", false, "part"],
    ["live", "0", true, "stream"],
    ["held", "0", false, "stream"],
  ] as const)(
    "shows no partial text as an answer (%s stream, %s ms a word, broken by %s)",
    async (stream, delay, seen, via) => {
      const answerer = broken(via);
      const { app, rows } = harness({
        config: testConfig({ ASSISTANT_STREAM: stream, ASSISTANT_WORD_DELAY_MS: delay }),
        models: models(answerer.model, routerModel().model),
      });
      const answer = await ask(app, chatRequest(QUESTION, ON_TRAIN));
      expect(shownAsAnswer(answer)).toBe("");
      expect(partsOf(answer, "data-notice").map((part) => part.data.kind)).toEqual(["failed"]);
      expect(afterFinish(answer)).toEqual([]);
      expect(openSteps(answer)).toEqual([]);
      const opened = partsOf(answer, "text-start").map((part) => part.id);
      const closed = partsOf(answer, "text-end").map((part) => part.id);
      expect(closed).toEqual(opened);
      const opens = opened.length > 0;
      if (seen !== null) expect(opens).toBe(seen);
      const withdrawn = partsOf(answer, "data-withdraw").map((part) => part.data.reason);
      expect(withdrawn).toEqual(opens ? ["failed"] : []);
      expect(rows[0]?.withdrawn).toBe(opens ? 1 : 0);
      expect(rows[0]?.outcome).toBe("failed");
    },
  );

  it("writes the usage row with counts and codes and no text", async () => {
    const answerer = broken();
    const { app, rows, logs } = harness({ models: models(answerer.model, routerModel().model) });
    await ask(app, chatRequest(QUESTION, ON_TRAIN));
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row?.calls.find((call) => call.role === "answerer")?.estimated).toBe(true);
    expect(row?.costUsd).toBeGreaterThan(0);
    const stored = JSON.stringify([row, logs]);
    expect(stored).not.toContain("realtime feed");
    expect(stored).not.toContain("How late");
    expect(stored).not.toContain("overloaded");
    expect(stored).not.toContain(TRAIN_ID);
  });
});

describe("the turn's deadline", () => {
  it("ends a provider that streams forever with the failed notice and frees the slot", async () => {
    const deadline = turnDeadline();
    const answerer = faultyModel({ kind: "endless", text: PROSE, hearsAbort: true });
    const config = testConfig({
      ASSISTANT_TURN_MS: String(TURN_MS),
      ASSISTANT_CONCURRENT: "1",
    });
    const { app, rows } = harness({ config, models: models(answerer.model, routerModel().model) });
    const answering = ask(app, chatRequest(QUESTION, ON_TRAIN));
    await answerer.streaming;
    await new Promise((resolve) => setTimeout(resolve, 300));
    deadline.fire();
    const answer = await answering;
    expect(shownAsAnswer(answer)).toBe("");
    expect(partsOf(answer, "data-notice").map((part) => part.data.kind)).toEqual(["failed"]);
    expect(afterFinish(answer)).toEqual([]);
    expect(openSteps(answer)).toEqual([]);
    expect(rows[0]?.outcome).toBe("failed");
    expect(partsOf(answer, "data-withdraw").map((part) => part.data.reason)).toEqual(["failed"]);
    expect(rows[0]?.withdrawn).toBe(1);
    expect(rows[0]?.calls.find((call) => call.role === "answerer")?.estimated).toBe(true);
    const next = await post(app, { body: JSON.stringify(chatRequest(QUESTION)) });
    expect(next.status).toBe(200);
    await next.text();
  });

  it("also ends a provider that does not heed the abort signal", async () => {
    const deadline = turnDeadline();
    const answerer = faultyModel({ kind: "endless", text: PROSE, hearsAbort: false });
    const config = testConfig({ ASSISTANT_TURN_MS: String(TURN_MS), ASSISTANT_CONCURRENT: "1" });
    const { app, rows } = harness({ config, models: models(answerer.model, routerModel().model) });
    const answering = ask(app, chatRequest(QUESTION, ON_TRAIN));
    await answerer.streaming;
    deadline.fire();
    const answer = await Promise.race([
      answering,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000)),
    ]);
    expect(answer).not.toBeNull();
    expect(rows[0]?.outcome).toBe("failed");
    const next = await post(app, { body: JSON.stringify(chatRequest(QUESTION)) });
    expect(next.status).toBe(200);
    await next.text();
  });
});

describe("the viewer stopping an answer", () => {
  it("ends the turn as stopped and frees its slot, so the next question is not busy", async () => {
    const answerer = faultyModel({ kind: "endless", text: PROSE, hearsAbort: true });
    const config = testConfig({ ASSISTANT_CONCURRENT: "1" });
    const { app, rows, gate } = harness({
      config,
      models: models(answerer.model, routerModel().model),
    });
    const stop = new AbortController();
    const first = post(app, { body: JSON.stringify(chatRequest(QUESTION)), signal: stop.signal });
    await answerer.streaming;
    const blocked = await post(app, { body: JSON.stringify(chatRequest(QUESTION)) });
    expect(blocked.status).toBe(503);
    await new Promise((resolve) => setTimeout(resolve, 300));
    stop.abort();
    await first.then((response) => response.text()).catch(() => undefined);
    await until(() => rows.length === 1);
    expect(rows[0]?.outcome).toBe("stopped");
    expect(rows[0]?.firstTextMs).not.toBeNull();
    expect(rows[0]?.withdrawn).toBe(0);
    expect(rows[0]?.refusals.some((code) => code.startsWith("error:"))).toBe(false);
    expect(gate.admit({ client: "local", session: "other" }).ok).toBe(true);
  });

  it("lets the next question of the same client through once the slot is free", async () => {
    const answerer = faultyModel({ kind: "endless", text: PROSE, hearsAbort: true });
    const config = testConfig({ ASSISTANT_CONCURRENT: "1" });
    const { app, rows } = harness({ config, models: models(answerer.model, routerModel().model) });
    const stop = new AbortController();
    const first = post(app, { body: JSON.stringify(chatRequest(QUESTION)), signal: stop.signal });
    await answerer.streaming;
    stop.abort();
    await first.then((response) => response.text()).catch(() => undefined);
    await until(() => rows.length === 1);
    const again = new AbortController();
    const next = await post(app, {
      body: JSON.stringify(chatRequest(QUESTION)),
      signal: again.signal,
    });
    expect(next.status).toBe(200);
    await until(() => answerer.calls() === 2);
    expect(answerer.calls()).toBe(2);
    again.abort();
    await next.text().catch(() => undefined);
    await until(() => rows.length === 2);
    expect(rows.map((row) => row.outcome)).toEqual(["stopped", "stopped"]);
  });
});

describe("a tool whose API fails", () => {
  const cases = [
    ["answers 503", async () => new Response('{"error":{"code":"unavailable"}}', { status: 503 })],
    [
      "times out",
      (_url: URL, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("timed out", "TimeoutError")),
          );
        }),
    ],
    [
      "returns malformed JSON",
      async () =>
        new Response('{"train": {"delayMinutes": 12', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ],
  ] as const;

  it.each(cases)(
    "%s: the step fails and an answer that says the data is missing passes",
    async (_name, fetch) => {
      const answerer = scriptedModel([
        { toolCalls: [{ tool: "train_status", input: { train: "T1" } }] },
        { text: MISSING },
      ]);
      const { app, rows } = harness({
        models: models(answerer.model, routerModel().model),
        api: apiAnswering(fetch),
      });
      const answer = await ask(app, chatRequest(QUESTION, ON_TRAIN));
      const step = partsOf(answer, "data-step").filter((part) => part.id === "call-0");
      expect(step.map((part) => part.data.state)).toEqual(["running", "failed"]);
      expect(JSON.stringify(answerer.prompts[1])).toMatch(/\\"ok\\":false/);
      expect(shownAsAnswer(answer)).toBe(MISSING);
      expect(rows[0]?.outcome).toBe("answered");
      expect(rows[0]?.toolErrors).toBe(1);
      expect(JSON.stringify(partsOf(answer, "data-sources"))).not.toMatch(/as of/);
    },
  );

  it.each(cases)("%s: a number the model invents is never shown", async (_name, fetch) => {
    const answerer = scriptedModel([
      { toolCalls: [{ tool: "train_status", input: { train: "T1" } }] },
      { text: INVENTED },
      { text: INVENTED },
    ]);
    const { app, rows } = harness({
      models: models(answerer.model, routerModel().model),
      api: apiAnswering(fetch),
    });
    const answer = await ask(app, chatRequest(QUESTION, ON_TRAIN));
    const written = partsOf(answer, "text-delta").map((part) => part.delta);
    expect(written.join("")).not.toMatch(/\d/);
    expect(shownAsAnswer(answer)).toBe("");
    expect(partsOf(answer, "data-table")).toEqual([]);
    expect(rows[0]?.refusals.filter((code) => code.startsWith("bare_number"))).toHaveLength(2);
    expect(partsOf(answer, "data-notice").map((part) => part.data.kind)).toEqual(["failed"]);
    expect(rows[0]?.outcome).toBe("failed");
  });
});

describe("a tool that throws", () => {
  const throwing = (synchronously: boolean): ToolDefinition[] =>
    TOOLS.map((definition) =>
      definition.name !== "train_status"
        ? definition
        : {
            ...definition,
            execute: synchronously
              ? ((() => {
                  throw new TypeError("tool broke");
                }) as unknown as ToolDefinition["execute"])
              : async () => {
                  throw new TypeError("tool broke");
                },
          },
    );

  it.each([
    ["synchronously", true],
    ["in its promise", false],
  ])(
    "%s: its step ends failed, the model hears of no stack and nothing is invented",
    async (_name, sync) => {
      const answerer = scriptedModel([
        { toolCalls: [{ tool: "train_status", input: { train: "T1" } }] },
        { text: MISSING },
      ]);
      const { app, rows, logs } = harness({
        models: models(answerer.model, routerModel().model),
        tools: throwing(sync),
      });
      const answer = await ask(app, chatRequest(QUESTION, ON_TRAIN));
      expect(logs).toContainEqual({
        event: "tool_internal_error",
        tool: "train_status",
        name: "TypeError",
      });
      expect(JSON.stringify(logs)).not.toContain("tool broke");
      expect(rows[0]?.refusals).toContain("tool_error:train_status");
      expect(openSteps(answer)).toEqual([]);
      const step = partsOf(answer, "data-step").filter((part) => part.id === "call-0");
      expect(step.map((part) => part.data.state)).toEqual(["running", "failed"]);
      expect(JSON.stringify(answerer.prompts[1])).not.toContain("tool broke");
      expect(shownAsAnswer(answer)).toBe(MISSING);
      expect(rows[0]?.toolErrors).toBe(1);
      expect(rows[0]?.toolCalls).toBe(1);
    },
  );

  it.each([
    ["the turn's deadline", new DOMException("late", "TimeoutError"), "timeout", 0],
    ["the viewer", new DOMException("stopped", "AbortError"), "aborted", 0],
    ["nothing", null, "internal_error", 1],
  ] as const)(
    "after %s ended the turn the result names the right error",
    async (_name, reason, code, logged) => {
      const stop = new AbortController();
      if (reason !== null) stop.abort(reason);
      const told: string[] = [];
      const state = new TurnState({
        ledger: new IdLedger(),
        api: apiAnswering(async () => new Response("{}")),
        language: "en",
        emit: () => {},
        signal: stop.signal,
        limits: testConfig().limits,
        apply: false,
        at: null,
        firstCall: 0,
        onInternalError: (tool, name) => told.push(`${tool}:${name}`),
      });
      const tools = modelTools(state, throwing(true));
      const shown = await tools.train_status?.execute?.({ train: "T1" }, {
        toolCallId: "tc",
        messages: [],
      } as never);
      const result = JSON.parse(String(shown).slice(String(shown).indexOf("\n") + 1));
      expect(result.error.code).toBe(code);
      expect(told).toHaveLength(logged);
    },
  );
});

describe("a draft refused twice after some of it was shown", () => {
  it("is withdrawn as failed, not as raw facts, when no fact was rendered", async () => {
    const bad = `${PROSE}It is 12 minutes late.`;
    const answerer = scriptedModel([{ text: bad }, { text: bad }]);
    const { app, rows } = harness({ models: models(answerer.model, routerModel().model) });
    const answer = await ask(app, chatRequest(QUESTION, ON_TRAIN));
    expect(partsOf(answer, "text-start").length).toBeGreaterThan(0);
    expect(partsOf(answer, "data-withdraw").map((part) => part.data.reason)).toEqual([
      "regenerated",
      "failed",
    ]);
    expect(partsOf(answer, "data-notice").map((part) => part.data.kind)).toEqual(["failed"]);
    expect(shownAsAnswer(answer)).toBe("");
    expect(rows[0]?.outcome).toBe("failed");
  });
});

describe("a provider call the SDK retries", () => {
  const overloaded = () =>
    new APICallError({
      message: "overloaded",
      url: "http://provider.invalid",
      requestBodyValues: {},
      statusCode: 529,
      isRetryable: true,
    });

  it("is counted once at the provider's usage when the retry answers", async () => {
    const answerer = refusingFirst([overloaded()], [{ text: MISSING }]);
    const { app, rows } = harness({ models: models(answerer.model, routerModel().model) });
    const answer = await ask(app, chatRequest(QUESTION, ON_TRAIN));
    expect(shownAsAnswer(answer)).toBe(MISSING);
    expect(answerer.calls()).toBe(2);
    const calls = rows[0]?.calls.filter((call) => call.role === "answerer") ?? [];
    expect(calls).toHaveLength(1);
    expect(calls[0]?.estimated).toBeUndefined();
  });

  it("is counted at one estimate when both attempts are refused", async () => {
    const answerer = refusingFirst([overloaded(), overloaded()], []);
    const { app, rows } = harness({ models: models(answerer.model, routerModel().model) });
    const answer = await ask(app, chatRequest(QUESTION, ON_TRAIN));
    expect(partsOf(answer, "data-notice").map((part) => part.data.kind)).toEqual(["failed"]);
    expect(answerer.calls()).toBe(2);
    expect(rows[0]?.calls.filter((call) => call.role === "answerer")).toEqual([
      estimatedCall("answerer", DEFAULT_MODELS.answerer),
    ]);
  });
});

describe("two turns of one client at once", () => {
  it("each get their own answer and their own usage row", async () => {
    const first = "This answer says the status of the open train could not be read.";
    const second = "Another answer says the data holds nothing for that station.";
    const texts = [first, second];
    const answerer = scriptedModel([{ text: first }, { text: second }]);
    const { app, rows } = harness({
      config: testConfig({ ASSISTANT_WORD_DELAY_MS: "10" }),
      models: models(answerer.model, routerModel().model),
    });
    const [a, b] = await Promise.all([
      ask(app, chatRequest(QUESTION, { session: "session-a" })),
      ask(app, chatRequest(QUESTION, { session: "session-b" })),
    ]);
    const shown = [shownAsAnswer(a), shownAsAnswer(b)].sort();
    expect(shown).toEqual([...texts].sort());
    const ids = (answer: Answer) => new Set(partsOf(answer, "text-delta").map((part) => part.id));
    expect(ids(a).size).toBe(1);
    expect(rows.map((row) => row.outcome)).toEqual(["answered", "answered"]);
    expect(new Set(rows.map((row) => row.turnId)).size).toBe(2);
    expect(answerer.calls()).toBe(2);
  });

  it("refuses the second as busy with a retry time when only one may run", async () => {
    const answerer = faultyModel({ kind: "endless", text: PROSE, hearsAbort: true });
    const { app } = harness({
      config: testConfig({ ASSISTANT_CONCURRENT: "1" }),
      models: models(answerer.model, routerModel().model),
    });
    const stop = new AbortController();
    const first = post(app, { body: JSON.stringify(chatRequest(QUESTION)), signal: stop.signal });
    await answerer.streaming;
    const second = await post(app, { body: JSON.stringify(chatRequest(QUESTION)) });
    expect(second.status).toBe(503);
    expect(second.headers.get("retry-after")).toBe("5");
    expect(await second.json()).toMatchObject({ error: { code: "busy" } });
    stop.abort();
    await first.then((response) => response.text()).catch(() => undefined);
  });
});

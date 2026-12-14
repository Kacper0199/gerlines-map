import { visibleText } from "@gerlines/assistant-contract";
import { IdLedger } from "@gerlines/assistant-tools";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { ledgerEntries, newTally } from "../src/drafting.ts";
import {
  type Answer,
  ask,
  chatRequest,
  harness,
  models,
  partsOf,
  routerModel,
  scriptedModel,
} from "./helpers.ts";

const TRAIN_ID = "0f6c2f0e-5b1c-4c58-9d55-3a8f8a2b7c11";
const ON_TRAIN = {
  context: { at: "2026-10-25T16:00:00Z", selected: { kind: "train" as const, id: TRAIN_ID } },
};
const QUESTION = "How late is this train?";
const PROSE =
  "The open train runs on its line between the stations of its route. The realtime feed of the operator holds its status as the service reads it for the map. It lists the stops the train has passed and the stops that are still ahead of it on this trip. The feed also says whether the train runs as planned today. ";

type Finish = "stop" | "content-filter" | "length";

/** An answering model that sends the given text, then finishes for the given reason. */
function endingModel(text: string, finish: Finish) {
  let calls = 0;
  const pieces = text.match(/[\s\S]{1,11}/g) ?? [];
  const model = new MockLanguageModelV4({
    doStream: async () => {
      calls += 1;
      return {
        stream: simulateReadableStream({
          chunks: [
            ...(pieces.length > 0 ? [{ type: "text-start" as const, id: "t" }] : []),
            ...pieces.map((delta) => ({ type: "text-delta" as const, id: "t", delta })),
            ...(pieces.length > 0 ? [{ type: "text-end" as const, id: "t" }] : []),
            {
              type: "finish" as const,
              finishReason: { unified: finish, raw: undefined },
              logprobs: undefined,
              usage: {
                inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 100, text: 100, reasoning: undefined },
              },
            },
          ],
        }),
      };
    },
  });
  return { model, calls: () => calls };
}

function openSteps(answer: Answer): string[] {
  const last = new Map<string, string>();
  for (const chunk of partsOf(answer, "data-step")) last.set(chunk.id ?? "", chunk.data.state);
  return [...last].filter(([, state]) => state === "running").map(([id]) => id);
}

async function answerOf(text: string, finish: Finish) {
  const answerer = endingModel(text, finish);
  const { app, rows } = harness({ models: models(answerer.model, routerModel().model) });
  const answer = await ask(app, chatRequest(QUESTION, ON_TRAIN));
  return { answer, rows, calls: answerer.calls };
}

describe("newTally", () => {
  it("starts every count at zero and shares no list between turns", () => {
    const first = newTally();
    const second = newTally();
    expect(first).toEqual({
      usage: [],
      refusals: [],
      shadow: [],
      steps: 0,
      references: 0,
      withdrawn: 0,
      firstTextMs: null,
    });
    first.refusals.push("model_error:Error");
    first.steps += 1;
    expect(second.refusals).toEqual([]);
    expect(second.steps).toBe(0);
  });
});

describe("ledgerEntries", () => {
  it("lists each handle with its label", () => {
    const ledger = new IdLedger();
    const handle = ledger.register({ kind: "train", id: TRAIN_ID, label: "the open train" });
    expect(ledgerEntries(ledger)).toEqual([{ handle, label: "the open train" }]);
  });

  it("lists nothing while a tool call is still open, rather than a half-written ledger", () => {
    const ledger = new IdLedger();
    ledger.register({ kind: "train", id: TRAIN_ID, label: "the open train" });
    const call = ledger.begin();
    expect(ledgerEntries(ledger)).toEqual([]);
    call.commit();
    expect(ledgerEntries(ledger)).toHaveLength(1);
  });
});

describe("a draft with no text", () => {
  it("fails without a step and without a second call", async () => {
    const { answer, rows, calls } = await answerOf("", "stop");
    expect(partsOf(answer, "text-start")).toEqual([]);
    expect(partsOf(answer, "data-notice").map((part) => part.data.kind)).toEqual(["failed"]);
    expect(openSteps(answer)).toEqual([]);
    expect(rows[0]?.outcome).toBe("failed");
    expect(rows[0]?.steps).toBe(1);
    expect(calls()).toBe(1);
  });
});

describe("a draft cut at the output limit", () => {
  it("is still judged as a draft and answered when it passes", async () => {
    const { answer, rows } = await answerOf(PROSE, "length");
    expect(rows[0]?.outcome).toBe("answered");
    expect(visibleText(answer.message?.parts ?? [])).toContain("The open train runs on its line");
    expect(openSteps(answer)).toEqual([]);
  });
});

describe("a draft the provider's content filter ends", () => {
  it("fails with nothing of the draft left shown and no step left running", async () => {
    const { answer, rows } = await answerOf(PROSE, "content-filter");
    expect(visibleText(answer.message?.parts ?? [])).toBe("");
    expect(partsOf(answer, "data-withdraw").map((part) => part.data.reason)).toEqual(["failed"]);
    expect(rows[0]?.withdrawn).toBe(1);
    expect(partsOf(answer, "data-notice").map((part) => part.data.kind)).toEqual(["failed"]);
    expect(openSteps(answer)).toEqual([]);
    expect(rows[0]?.outcome).toBe("failed");
  });
});

describe("a draft of blank space only", () => {
  it("fails with no step left running", async () => {
    const { answer, rows } = await answerOf("   \n\n  ", "stop");
    expect(visibleText(answer.message?.parts ?? [])).toBe("");
    expect(partsOf(answer, "data-notice").map((part) => part.data.kind)).toEqual(["failed"]);
    expect(openSteps(answer)).toEqual([]);
    expect(rows[0]?.outcome).toBe("failed");
  });
});

describe("a model that runs out of steps while it writes beside its tool calls", () => {
  it("fails with nothing shown and no step left running", async () => {
    const step = { text: PROSE, toolCalls: [{ tool: "train_status", input: { train: TRAIN_ID } }] };
    const answerer = scriptedModel(Array.from({ length: 12 }, () => step));
    const { app, rows } = harness({ models: models(answerer.model, routerModel().model) });
    const answer = await ask(app, chatRequest(QUESTION, ON_TRAIN));
    expect(answerer.calls()).toBe(6);
    expect(visibleText(answer.message?.parts ?? [])).toBe("");
    expect(partsOf(answer, "data-notice").map((part) => part.data.kind)).toEqual(["failed"]);
    expect(openSteps(answer)).toEqual([]);
    expect(rows[0]?.outcome).toBe("failed");
  });
});

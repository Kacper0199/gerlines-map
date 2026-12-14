import { readFileSync } from "node:fs";
import { MessageMetadata, parseDataPart, visibleText } from "@gerlines/assistant-contract";
import type { ReferenceRecord } from "@gerlines/assistant-evals";
import { describe, expect, it } from "vitest";
import { stablePrompt } from "../src/prompt.ts";
import {
  ask,
  caseOf,
  chatRequest,
  draft,
  frozenTools,
  harness,
  models,
  partsOf,
  routerModel,
  scriptedModel,
  testConfig,
} from "./helpers.ts";

interface Golden {
  readonly id: string;
  readonly answer: string;
  readonly references: ReferenceRecord[];
  readonly toolCalls: { tool: string; input: unknown }[];
}

const GOLDEN = JSON.parse(
  readFileSync(
    new URL("../../../packages/assistant-evals/candidates/references-golden.json", import.meta.url),
    "utf8",
  ),
) as Golden[];

function golden(id: string): Golden {
  const found = GOLDEN.find((item) => item.id === id);
  if (!found) throw new Error(`no golden answer ${id}`);
  return found;
}

const TRAIN_ID = "0f6c2f0e-5b1c-4c58-9d55-3a8f8a2b7c11";
const trainCase = caseOf("live-delay-now.en");
const trainAnswer = golden("live-delay-now.en.good.ref");
const trainDraft = draft(trainAnswer.answer, trainAnswer.references);
const trainContext = {
  context: { at: "2026-10-25T16:00:00Z", selected: { kind: "train" as const, id: TRAIN_ID } },
};

describe("an answered question", () => {
  const answerer = scriptedModel([
    { toolCalls: [{ tool: "train_status", input: { train: "T1" } }] },
    {
      text: `${trainDraft}\n\n###\nWhere does this train lose its time?\nHow punctual is this train usually?\nWill it arrive within 20 minutes?`,
    },
  ]);
  const router = routerModel();
  const { app, rows } = harness({
    models: models(answerer.model, router.model),
    tools: frozenTools(trainCase),
  });
  const answered = ask(app, chatRequest(trainCase.message, trainContext));

  it("streams the golden answer with every number rendered by code", async () => {
    const answer = await answered;
    expect(answer.status).toBe(200);
    expect(visibleText(answer.message?.parts ?? [])).toBe(trainAnswer.answer);
    expect(JSON.stringify(answer.chunks)).not.toContain("{{");
  });

  it("shows the steps a person can read, each ended", async () => {
    const steps = partsOf(await answered, "data-step").map(
      (chunk) => `${chunk.id} ${chunk.data.state} ${chunk.data.label}`,
    );
    expect(steps).toEqual([
      "route running Checking the question",
      "route done Checking the question",
      "call-0 running Reading the status of the open train",
      "call-0 done Reading the status of the open train",
      "write running Writing the answer",
      "write done Writing the answer",
    ]);
  });

  it("places every fact in the visible text and names the sources of the result", async () => {
    const answer = await answered;
    const text = visibleText(answer.message?.parts ?? []);
    const facts = partsOf(answer, "data-facts").at(-1)?.data.items ?? [];
    expect(facts.length).toBe(trainAnswer.references.length);
    for (const fact of facts) expect(text.slice(fact.start, fact.end)).toBe(fact.text);
    const sources = partsOf(answer, "data-sources")[0]?.data;
    expect(sources?.items.map((item) => item.role)).toEqual(["data", "forecast"]);
    expect(sources?.dataTimes).toEqual(["2026-10-25T16:59:36+01:00"]);
    expect(sources?.text).toMatch(/^Sources: gtfs\.de realtime .*Data as of 16:59\.$/);
  });

  it("marks no object for the open train, which the ledger holds without a name", async () => {
    const answer = await answered;
    expect(partsOf(answer, "data-ledger")[0]?.data.snapshot).toMatchObject({
      entries: [{ kind: "train", label: "the open train" }],
    });
    expect(partsOf(answer, "data-objects")).toEqual([]);
  });

  it("keeps follow-ups without a number of the model's own", async () => {
    const followups = partsOf(await answered, "data-followups")[0]?.data.items;
    expect(followups?.map((item) => item.text)).toEqual([
      "Where does this train lose its time?",
      "How punctual is this train usually?",
    ]);
  });

  it("sends the ledger and the next call number for the next question", async () => {
    const part = partsOf(await answered, "data-ledger")[0];
    expect(part?.data.calls).toBe(1);
    expect(parseDataPart({ type: "data-ledger", data: part?.data }, "ledger")).toBeDefined();
  });

  it("ends with the timing and writes a usage row without any text", async () => {
    const answer = await answered;
    const metadata = MessageMetadata.parse(answer.message?.metadata);
    expect(metadata.mode).toBe("live");
    expect(metadata.timing?.firstTextMs).not.toBeNull();
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row?.outcome).toBe("answered");
    expect(row?.steps).toBe(2);
    expect(row?.toolCalls).toBe(1);
    expect(row?.calls.map((call) => call.role)).toEqual(["router", "answerer", "answerer"]);
    expect(row?.costUsd).toBeCloseTo((400 * 0.1 + 40 * 0.5 + 2 * (1000 * 2 + 100 * 10)) / 1e6, 9);
    const stored = JSON.stringify(row);
    expect(stored).not.toContain("Drensteinfurt");
    expect(stored).not.toContain("How late");
    expect(stored).not.toContain(TRAIN_ID);
  });

  it("shows the model each result under its call number and the viewer's open train as a handle", () => {
    const second = JSON.stringify(answerer.prompts[1]);
    expect(second).toContain("call 0\\n{");
    expect(JSON.stringify(answerer.prompts[0])).toContain("handle T1");
  });
});

describe("a refused draft", () => {
  const bad = `${trainDraft} That is more than an hour behind the timetable.`;

  it("is withdrawn before the refused words show, and a second draft follows", async () => {
    const answerer = scriptedModel([
      { toolCalls: [{ tool: "train_status", input: { train: "T1" } }] },
      { text: bad },
      { text: trainDraft },
    ]);
    const { app, rows } = harness({
      models: models(answerer.model, routerModel().model),
      tools: frozenTools(trainCase),
    });
    const answer = await ask(app, chatRequest(trainCase.message, trainContext));
    const texts = (answer.message?.parts ?? []).flatMap((part) =>
      part.type === "text" ? [part.text] : [],
    );
    expect(texts).toHaveLength(2);
    expect(texts[0]).not.toMatch(/hour/);
    expect(visibleText(answer.message?.parts ?? [])).toBe(trainAnswer.answer);
    expect(partsOf(answer, "data-withdraw").map((chunk) => chunk.data.reason)).toEqual([
      "regenerated",
    ]);
    expect(
      partsOf(answer, "data-step")
        .filter((chunk) => chunk.data.kind !== "tool" && chunk.data.kind !== "route")
        .map((chunk) => `${chunk.id} ${chunk.data.state}`),
    ).toEqual(["write running", "write failed", "retry running", "retry done"]);
    expect(rows[0]?.outcome).toBe("answered");
    expect(rows[0]?.withdrawn).toBe(1);
    expect(rows[0]?.refusals).toEqual(["bare_number:a_unit_en"]);
    const request = JSON.stringify(answerer.prompts[2]);
    expect(request).toContain("Your draft was not shown to the viewer");
    expect(request).toContain("bare_number");
  });

  it("shows nothing of a refused draft when the text goes out word by word", async () => {
    const answerer = scriptedModel([
      { toolCalls: [{ tool: "train_status", input: { train: "T1" } }] },
      { text: bad },
      { text: trainDraft },
    ]);
    const { app, rows } = harness({
      config: testConfig({ ASSISTANT_WORD_DELAY_MS: "60" }),
      models: models(answerer.model, routerModel().model),
      tools: frozenTools(trainCase),
    });
    const answer = await ask(app, chatRequest(trainCase.message, trainContext));
    expect(partsOf(answer, "data-withdraw")).toEqual([]);
    expect(rows[0]?.withdrawn).toBe(0);
    expect(rows[0]?.refusals).toEqual(["bare_number:a_unit_en"]);
    expect(visibleText(answer.message?.parts ?? [])).toBe(trainAnswer.answer);
    const deltas = partsOf(answer, "text-delta").map((chunk) => chunk.delta);
    expect(deltas.length).toBeGreaterThan(6);
    expect(deltas.every((delta) => delta.trim().split(/\s+/).length <= 3)).toBe(true);
  });

  it("gives the raw facts by code when the second draft is refused too", async () => {
    const answerer = scriptedModel([
      { toolCalls: [{ tool: "train_status", input: { train: "T1" } }] },
      { text: bad },
      { text: bad },
    ]);
    const { app, rows } = harness({
      models: models(answerer.model, routerModel().model),
      tools: frozenTools(trainCase),
    });
    const answer = await ask(app, chatRequest(trainCase.message, trainContext));
    expect(visibleText(answer.message?.parts ?? [])).toBe("");
    expect(partsOf(answer, "data-withdraw").at(-1)?.data.reason).toBe("raw_facts");
    expect(partsOf(answer, "data-notice")[0]?.data.kind).toBe("raw_facts");
    const table = partsOf(answer, "data-table")[0]?.data;
    expect(table?.rows[0]).toEqual(["delayMinutes", "62 minutes"]);
    expect(rows[0]?.outcome).toBe("raw_facts");
    expect(answerer.calls()).toBe(3);
  });

  it("never shows the text of a held stream", async () => {
    const answerer = scriptedModel([
      { toolCalls: [{ tool: "train_status", input: { train: "T1" } }] },
      { text: bad },
      { text: trainDraft },
    ]);
    const { app } = harness({
      config: testConfig({ ASSISTANT_STREAM: "held" }),
      models: models(answerer.model, routerModel().model),
      tools: frozenTools(trainCase),
    });
    const answer = await ask(app, chatRequest(trainCase.message, trainContext));
    expect(partsOf(answer, "data-withdraw")).toEqual([]);
    expect(visibleText(answer.message?.parts ?? [])).toBe(trainAnswer.answer);
  });
});

describe("text before a tool call", () => {
  const interim = (text: string) =>
    scriptedModel([
      { text, toolCalls: [{ tool: "train_status", input: { train: "T1" } }] },
      { text: trainDraft },
    ]);

  it("is never shown when it is a sentence or two, since it is no answer", async () => {
    const answerer = interim("Let me look that up for you. I will read the train's status.");
    const { app, rows } = harness({
      models: models(answerer.model, routerModel().model),
      tools: frozenTools(trainCase),
    });
    const answer = await ask(app, chatRequest(trainCase.message, trainContext));
    expect(visibleText(answer.message?.parts ?? [])).toBe(trainAnswer.answer);
    expect(partsOf(answer, "data-withdraw")).toEqual([]);
    expect(JSON.stringify(answer.chunks)).not.toContain("Let me look");
    expect(rows[0]?.withdrawn).toBe(0);
    expect(partsOf(answer, "data-step").map((chunk) => chunk.id)).toEqual([
      "route",
      "route",
      "call-0",
      "call-0",
      "write",
      "write",
    ]);
  });

  it("is withdrawn when it ran long enough to be shown", async () => {
    const answerer = interim(
      "Let me look that up for you. I will read the status of the train you have open on the map first, then compare its expected arrival with the timetable, and after that I will tell you where it is and how late it runs today.",
    );
    const { app } = harness({
      models: models(answerer.model, routerModel().model),
      tools: frozenTools(trainCase),
    });
    const answer = await ask(app, chatRequest(trainCase.message, trainContext));
    expect(visibleText(answer.message?.parts ?? [])).toBe(trainAnswer.answer);
    expect(partsOf(answer, "data-withdraw")).toHaveLength(1);
  });
});

describe("the router", () => {
  it.each([
    ["out_of_scope", "out_of_scope"],
    ["personal_data", "personal_data"],
    ["unclear", "not_understood"],
  ] as const)("answers %s with a fixed sentence and no answerer call", async (scope, kind) => {
    const answerer = scriptedModel([]);
    const { app, rows } = harness({
      models: models(answerer.model, routerModel({ scope, language: "de" }).model),
    });
    const answer = await ask(app, chatRequest("Was kostet ein Ticket nach Hamburg?"));
    const notice = partsOf(answer, "data-notice")[0]?.data;
    expect(notice?.kind).toBe(kind);
    expect(notice?.text).toMatch(/^(Ich|Bei) /);
    expect(answerer.calls()).toBe(0);
    expect(rows[0]?.outcome).toBe(kind);
    expect(MessageMetadata.parse(answer.message?.metadata).language).toBe("de");
  });

  it("answers in the language of the question, not of the page", async () => {
    const polish = golden("live-delay-now.pl.good.ref");
    const answerer = scriptedModel([
      { toolCalls: [{ tool: "train_status", input: { train: "T1" } }] },
      { text: draft(polish.answer, polish.references) },
    ]);
    const { app } = harness({
      models: models(answerer.model, routerModel({ language: "pl" }).model),
      tools: frozenTools(trainCase),
    });
    const answer = await ask(app, chatRequest("Ile spóźnienia ma ten pociąg?", trainContext));
    expect(visibleText(answer.message?.parts ?? [])).toBe(polish.answer);
    expect(partsOf(answer, "data-step").at(-1)?.data.label).toBe("Piszę odpowiedź");
    expect(JSON.stringify(answerer.prompts[0])).toContain("Answer in Polish.");
  });

  it("falls back to the page's language for a language the renderer does not have", async () => {
    const answerer = scriptedModel([{ text: "The data has no answer for that." }]);
    const { app } = harness({
      models: models(answerer.model, routerModel({ language: "other" }).model),
    });
    const answer = await ask(app, chatRequest("Où est le train?", { locale: "de" }));
    expect(MessageMetadata.parse(answer.message?.metadata).language).toBe("de");
  });
});

describe("screen actions", () => {
  const show = (input: Record<string, unknown>, verdict = {}) => ({
    answerer: scriptedModel([
      { toolCalls: [{ tool: "train_status", input: { train: "T1" } }] },
      { toolCalls: [{ tool: "show", input }] },
      { text: trainDraft },
    ]),
    router: routerModel(verdict),
  });

  it("carry the id the ledger holds for a handle, applied when the viewer asked to see it", async () => {
    const { answerer, router } = show({ action: "fly_to_train", train: "T1" }, { show: true });
    const { app, rows } = harness({
      models: models(answerer.model, router.model),
      tools: frozenTools(trainCase),
    });
    const answer = await ask(app, chatRequest("Show me this train", trainContext));
    expect(partsOf(answer, "data-action").map((chunk) => chunk.data)).toEqual([
      {
        action: { type: "flyTo", target: { kind: "train", trainId: TRAIN_ID } },
        label: "Show the open train on the map",
        apply: true,
      },
    ]);
    expect(rows[0]?.actions).toBe(1);
  });

  it("are offered, not applied, when the viewer did not ask", async () => {
    const { answerer, router } = show({ action: "set_colour_mode", mode: "delay" });
    const { app } = harness({
      models: models(answerer.model, router.model),
      tools: frozenTools(trainCase),
    });
    const answer = await ask(app, chatRequest(trainCase.message, trainContext));
    expect(partsOf(answer, "data-action")[0]?.data).toEqual({
      action: { type: "setColourMode", mode: "delay" },
      label: "Colour trains by delay",
      apply: false,
    });
  });

  it.each([
    [{ action: "open_train", train: "T9" }],
    [{ action: "open_train", train: TRAIN_ID }],
    [{ action: "open_station", station: "T1" }],
    [{ action: "set_time", time: "tomorrow" }],
    [{ action: "set_layer", layer: "everything", visible: true }],
  ])("refuse %j and send nothing to the screen", async (input) => {
    const { answerer, router } = show(input, { show: true });
    const { app } = harness({
      models: models(answerer.model, router.model),
      tools: frozenTools(trainCase),
    });
    const answer = await ask(app, chatRequest("Show it", trainContext));
    expect(partsOf(answer, "data-action")).toEqual([]);
    expect(JSON.stringify(answerer.prompts[2])).toMatch(/unknown_handle|invalid_input/);
  });
});

describe("limits of one question", () => {
  it("stop a model that keeps calling tools", async () => {
    const call = { toolCalls: [{ tool: "train_status", input: { train: "T1" } }] };
    const answerer = scriptedModel(Array.from({ length: 12 }, () => call));
    const { app, rows } = harness({
      models: models(answerer.model, routerModel().model),
      tools: frozenTools(trainCase),
    });
    const answer = await ask(app, chatRequest(trainCase.message, trainContext));
    expect(answerer.calls()).toBe(6);
    expect(partsOf(answer, "data-notice")[0]?.data.kind).toBe("failed");
    expect(rows[0]?.outcome).toBe("failed");
  });

  it("refuse a second connection search of one question", async () => {
    const journeys = caseOf("journey-options.en");
    const search = {
      tool: "journeys",
      input: { from: "S1", to: "S2", time: "2026-10-27T07:00:00+01:00" },
    };
    const answerer = scriptedModel([
      { toolCalls: [search] },
      { toolCalls: [search] },
      { text: "The planner gave no connection." },
    ]);
    const { app, rows } = harness({
      models: models(answerer.model, routerModel().model),
      tools: frozenTools(journeys),
    });
    await ask(app, chatRequest(journeys.message));
    expect(rows[0]?.toolCalls).toBe(1);
    expect(JSON.stringify(answerer.prompts[2])).toContain("used every tool call");
  });
});

describe("the prompt", () => {
  it("has a stable part that holds no time and no question, so it can be cached", () => {
    expect(stablePrompt()).toBe(stablePrompt());
    expect(stablePrompt()).not.toMatch(/20\d\d-\d\d-\d\d/);
  });

  it("puts the instant of the world after the stable part", async () => {
    const answerer = scriptedModel([{ text: "No data." }]);
    const { app } = harness({ models: models(answerer.model, routerModel().model) });
    await ask(app, chatRequest("Where is my train?", { context: { at: "2026-10-25T16:00:00Z" } }));
    const prompt = answerer.prompts[0] as { role: string; content: unknown }[];
    expect(prompt[0]?.role).toBe("system");
    expect(prompt[0]?.content).toBe(stablePrompt());
    expect(String(prompt[1]?.content)).toContain("It is now 2026-10-25T17:00:00+01:00");
  });
});

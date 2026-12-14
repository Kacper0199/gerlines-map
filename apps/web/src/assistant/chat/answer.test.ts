import type { AssistantChunk, AssistantUIMessage } from "@gerlines/assistant-contract";
import { EXAMPLES, type ExampleStream } from "@gerlines/assistant-contract/examples";
import { readUIMessageStream } from "ai";
import { describe, expect, it } from "vitest";
import { answerView, copyText, currentStep } from "./answer.ts";
import { ownMessageIds } from "./transport.ts";

function streamOf(chunks: readonly AssistantChunk[]): ReadableStream<AssistantChunk> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function read(id: string, until = Number.POSITIVE_INFINITY): Promise<AssistantUIMessage> {
  const example = EXAMPLES[id] as ExampleStream;
  const stream = streamOf(example.chunks.slice(0, until));
  let last: AssistantUIMessage | undefined;
  for await (const message of readUIMessageStream<AssistantUIMessage>({ stream })) last = message;
  return last as AssistantUIMessage;
}

describe("answer view", () => {
  it("holds the text, the table, the chart, the action and the sources of an answer", async () => {
    const view = answerView(await read("station-today.en"));
    expect(view.text).toContain("76.2%");
    expect(view.blocks.map((block) => block.kind)).toEqual(["table", "chart"]);
    expect(view.actions[0]).toMatchObject({ label: "Open Köln Hbf", apply: true });
    expect(view.actions[0]?.key).toBe("example-station-today.en:action-0");
    expect(view.sources?.items).toHaveLength(3);
    expect(view.followups[0]?.questionId).toBe("network-today");
    expect(view.complete).toBe(true);
  });

  it("shows only the second draft after a withdrawal, with facts at their places in it", async () => {
    const view = answerView(await read("withdrawn.en"));
    expect(view.text.match(/62 minutes/g)).toHaveLength(1);
    for (const fact of view.facts) expect(view.text.slice(fact.start, fact.end)).toBe(fact.text);
  });

  it("says that a cut-off answer is not complete and names the running step", async () => {
    const view = answerView(await read("station-today.en", 6));
    expect(view.complete).toBe(false);
    expect(currentStep(view.steps)?.label).toBe("Reading the statistics of Köln Hbf");
  });

  it("holds each sentence of the model registry once and copies it", async () => {
    const message = await read("station-today.en");
    const data = { text: "A range, never a promise.", state: "may_be_shown", tool: "outlook" };
    const parts = [
      ...message.parts,
      { type: "data-statement", id: "s1", data: { ...data, call: 1 } },
      { type: "data-statement", id: "s2", data: { ...data, call: 2 } },
    ] as AssistantUIMessage["parts"];
    const view = answerView({ ...message, parts });
    expect(view.statements.map(({ text }) => text)).toEqual([data.text]);
    expect(copyText(view)).toContain(data.text);
  });

  it("leaves out a part the contract refuses", async () => {
    const message = await read("train-delay.en");
    const parts = message.parts.map((part) =>
      part.type === "data-action"
        ? { ...part, data: { ...part.data, action: { type: "openUrl", url: "https://x.test" } } }
        : part,
    ) as AssistantUIMessage["parts"];
    expect(answerView({ ...message, parts }).actions).toEqual([]);
  });

  it("copies the text, the table and the source line", async () => {
    const text = copyText(answerView(await read("station-today.en")));
    expect(text).toContain("Category\tStops");
    expect(text).toContain("DELFI");
  });
});

describe("message ids", () => {
  it("gives a repeated recording its own id", async () => {
    const example = EXAMPLES["out-of-scope.en"] as ExampleStream;
    const reader = streamOf(example.chunks)
      .pipeThrough(ownMessageIds(() => "mine"))
      .getReader();
    expect((await reader.read()).value).toMatchObject({ type: "start", messageId: "mine" });
    await reader.cancel();
  });
});

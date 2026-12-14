import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type AssistantChunk,
  type AssistantUIMessage,
  DATA_PARTS,
  type DataPartName,
  LOCALES,
  MessageMetadata,
  parseDataPart,
  visibleText,
} from "@gerlines/assistant-contract";
import { readUIMessageStream } from "ai";
import { describe, expect, it } from "vitest";
import { RecordedIndex, RecordedStore, RecordedStream } from "../src/recorded.ts";

const dir = fileURLToPath(new URL("../recorded/", import.meta.url));
const index = RecordedIndex.parse(JSON.parse(readFileSync(`${dir}index.json`, "utf8")));
const files = readdirSync(dir).filter((name) => name !== "index.json");
const streams = files.map((name) => ({
  name,
  stream: RecordedStream.parse(JSON.parse(readFileSync(`${dir}${name}`, "utf8"))),
}));

async function messageOf(chunks: readonly AssistantChunk[]): Promise<AssistantUIMessage> {
  const stream = new ReadableStream<AssistantChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(structuredClone(chunk));
      controller.close();
    },
  });
  let last: AssistantUIMessage | undefined;
  for await (const message of readUIMessageStream<AssistantUIMessage>({ stream })) last = message;
  if (!last) throw new Error("the stream gave no message");
  return last;
}

function isRefusal(questionId: string): boolean {
  return index.questions.find((question) => question.id === questionId)?.refusal === true;
}

function noticesOf(chunks: readonly AssistantChunk[]): string[] {
  return chunks.flatMap((chunk) => (chunk.type === "data-notice" ? [chunk.data.kind] : []));
}

function toolsOf(questionId: string): Set<string> {
  const tools = new Set<string>();
  for (const { stream } of streams) {
    if (stream.questionId !== questionId) continue;
    for (const chunk of stream.chunks as unknown as AssistantChunk[]) {
      if (chunk.type === "data-step" && chunk.data.tool) tools.add(chunk.data.tool);
      if (chunk.type === "data-action") tools.add("show");
      if (chunk.type === "data-statement") tools.add("statement");
    }
  }
  return tools;
}

describe("the committed recordings", () => {
  it("answer nine questions in English, German and Polish, and two more in some of them", () => {
    const complete = index.questions.filter((question) =>
      LOCALES.every((locale) => files.includes(`${question.id}.${locale}.json`)),
    );
    expect(complete.map((question) => question.id)).toEqual([
      "board-koeln",
      "delayed-ice",
      "most-delayed",
      "warnings-land",
      "warnings-station",
      "outlook-tomorrow",
      "signal-failure-duration",
      "show-station",
      "ticket-price",
    ]);
    expect(files).toHaveLength(30);
  });

  it("show a board, running trains, a train's status, warnings, an outlook with its statement, durations, two that drive the map and a refusal", () => {
    const used = new Set(index.questions.flatMap((question) => [...toolsOf(question.id)]));
    for (const tool of [
      "station_board",
      "running_trains",
      "train_status",
      "warnings",
      "outlook",
      "statement",
      "disruption_durations",
    ]) {
      expect(used, tool).toContain(tool);
    }
    const driving = index.questions.filter((question) => toolsOf(question.id).has("show"));
    expect(driving.length).toBeGreaterThanOrEqual(2);
    expect(index.questions.filter((question) => question.refusal === true)).toHaveLength(1);
  });

  it("belong to listed questions, and the store finds each", () => {
    const store = new RecordedStore(dir);
    expect(store.size).toBe(files.length);
    for (const { name, stream } of streams) {
      expect(name).toBe(`${stream.questionId}.${stream.locale}.json`);
      const listed = index.questions.find((question) => question.id === stream.questionId);
      expect(listed?.liveOnly ?? false).toBe(false);
      expect(listed?.texts[stream.locale]).toBe(stream.question);
      expect(store.find(stream.questionId, "", stream.locale)?.chunks).toHaveLength(
        stream.chunks.length,
      );
    }
  });

  it("list every question in three languages with an id of its own", () => {
    expect(new Set(index.questions.map((question) => question.id)).size).toBe(
      index.questions.length,
    );
    for (const question of index.questions) {
      for (const locale of LOCALES) expect(question.texts[locale].length).toBeGreaterThan(8);
    }
  });

  it.each(streams)(
    "$name is a whole answer of the contract in its language",
    async ({ stream }) => {
      const chunks = stream.chunks as unknown as AssistantChunk[];
      expect(chunks[0]?.type).toBe("start");
      expect(chunks.at(-1)?.type).toBe("finish");
      for (const chunk of chunks) {
        if (!chunk.type.startsWith("data-")) continue;
        const name = chunk.type.slice(5);
        expect(name in DATA_PARTS, chunk.type).toBe(true);
        expect(
          parseDataPart(chunk as { type: string; data: unknown }, name as DataPartName),
          chunk.type,
        ).toBeDefined();
      }
      const message = await messageOf(chunks);
      const metadata = MessageMetadata.parse(message.metadata);
      expect(metadata.mode).toBe("recorded");
      expect(metadata.language).toBe(stream.locale);
      expect(metadata.questionId).toBe(stream.questionId);
      expect(metadata.at).not.toBeNull();
      const text = visibleText(message.parts);
      if (isRefusal(stream.questionId)) {
        expect(text).toBe("");
        expect(noticesOf(chunks)).toEqual(["out_of_scope"]);
      } else {
        expect(text.length).toBeGreaterThan(40);
        expect(noticesOf(chunks)).toEqual([]);
      }
      expect(text).not.toContain("{{");
      for (const part of message.parts) {
        if (part.type !== "data-facts") continue;
        for (const fact of part.data.items)
          expect(text.slice(fact.start, fact.end)).toBe(fact.text);
      }
    },
  );

  it.each(streams)("$name names no tool in its text", async ({ stream }) => {
    const chunks = stream.chunks as unknown as AssistantChunk[];
    const text = visibleText((await messageOf(chunks)).parts).toLowerCase();
    const tools = new Set<string>();
    for (const { stream: other } of streams) {
      for (const chunk of other.chunks as unknown as AssistantChunk[]) {
        if (chunk.type === "data-step" && chunk.data.tool) tools.add(chunk.data.tool);
      }
    }
    for (const tool of tools) {
      const words = tool.split("_");
      if (words.length < 2) continue;
      expect(text, tool).not.toMatch(new RegExp(words.join("[-_ ]")));
    }
  });

  it.each(streams)(
    "$name holds no withdrawn draft, no failed step and no open step",
    ({ stream }) => {
      const chunks = stream.chunks as unknown as AssistantChunk[];
      expect(chunks.some((chunk) => chunk.type === "data-withdraw")).toBe(false);
      const last = new Map<string, string>();
      for (const chunk of chunks) {
        if (chunk.type === "data-step") last.set(chunk.id ?? "", chunk.data.state);
      }
      expect([...last.values()].every((state) => state === "done")).toBe(true);
      expect(last.has("retry")).toBe(false);
    },
  );

  it.each(streams)(
    "$name offers only listed questions next and carries an empty ledger",
    ({ stream }) => {
      const chunks = stream.chunks as unknown as AssistantChunk[];
      const followups = chunks.flatMap((chunk) =>
        chunk.type === "data-followups" ? chunk.data.items : [],
      );
      expect(followups.length).toBeGreaterThan(0);
      for (const followup of followups) {
        expect(
          streams.some(
            (other) =>
              other.stream.questionId === followup.questionId &&
              other.stream.locale === stream.locale,
          ),
          `${followup.questionId} has no recording in ${stream.locale}`,
        ).toBe(true);
        const listed = index.questions.find((question) => question.id === followup.questionId);
        expect(listed?.texts[stream.locale]).toBe(followup.text);
      }
      const ledger = chunks.find((chunk) => chunk.type === "data-ledger");
      if (!isRefusal(stream.questionId)) {
        expect(JSON.stringify(ledger?.data)).toContain('"entries":[]');
      }
    },
  );
});

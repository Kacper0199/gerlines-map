import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type AssistantChunk,
  LOCALES,
  type Locale,
  parseDataPart,
} from "@gerlines/assistant-contract";
import { RecordedIndex, streamFile } from "../src/recorded.ts";
import { TEXTS } from "../src/texts.ts";
import { chunksOf, postChat, type Reply } from "./client.ts";

const USAGE = `Usage:
  RECORD_AT=<ISO instant of the world> RECORD_WORLD=<name of the database or world> \\
    [RECORD_URL=http://127.0.0.1:8921] [RECORD_ONLY=id.locale,id.locale] [RECORD_LOCALES=en,de,pl] \\
    node services/assistant/scripts/record.ts

Asks a running live service every listed question of recorded/index.json over HTTP and keeps each
answer's stream as recorded/<id>.<locale>.json, for the mode without a model key. An answer is
kept only when it holds text and ended without a failure or the raw facts. Each kept stream is
cleaned by code: a withdrawn first draft is cut out, the follow-ups become other listed questions,
and the id ledger is emptied. Every answer costs real model tokens. RECORD_CLEAN_ONLY=1 asks
nothing and cleans the kept streams again.
`;

const at = process.env.RECORD_AT;
const world = process.env.RECORD_WORLD;
if (!at || !world) {
  process.stderr.write(USAGE);
  process.exit(2);
}
const base = process.env.RECORD_URL ?? "http://127.0.0.1:8921";
const dir = fileURLToPath(new URL("../recorded/", import.meta.url));
const index = RecordedIndex.parse(JSON.parse(readFileSync(`${dir}index.json`, "utf8")));
const only = new Set((process.env.RECORD_ONLY ?? "").split(",").filter(Boolean));
const locales = (process.env.RECORD_LOCALES ?? LOCALES.join(","))
  .split(",")
  .filter((locale): locale is Locale => (LOCALES as readonly string[]).includes(locale));
const listed = index.questions.filter((question) => question.liveOnly !== true);

const EMPTY_LEDGER = {
  version: 2,
  counters: { train: 0, station: 0, line: 0, place: 0, operator: 0, journey: 0 },
  entries: [],
};

function problemOf(reply: Reply, refusal: boolean): string | null {
  if (reply.status !== 200) return `status ${reply.status}`;
  const notices = chunksOf(reply, "data-notice").map((chunk) => chunk.data.kind);
  if (refusal) return notices.join() === "out_of_scope" ? null : `no refusal (${notices.join()})`;
  if (notices.length > 0) return `notice ${notices.join(", ")}`;
  if (!reply.chunks.some((chunk) => chunk.type === "text-delta")) return "no text";
  if (reply.chunks.at(-1)?.type !== "finish") return "no finish";
  return null;
}

/** The stream without its withdrawn drafts: their text, the withdrawal and the failed step. */
function withoutWithdrawn(chunks: readonly AssistantChunk[], locale: Locale): AssistantChunk[] {
  const last = chunks.findLastIndex((chunk) => chunk.type === "data-withdraw");
  const retried = chunks.some((chunk) => chunk.type === "data-step" && chunk.id === "retry");
  if (last < 0 && !retried) return [...chunks];
  const isText = (chunk: AssistantChunk) =>
    chunk.type === "text-start" || chunk.type === "text-delta" || chunk.type === "text-end";
  return chunks.flatMap((chunk, position): AssistantChunk[] => {
    if (chunk.type === "data-withdraw") return [];
    if (position < last && isText(chunk)) return [];
    if (chunk.type !== "data-step") return [chunk];
    if (chunk.id === "write") return [];
    if (chunk.id !== "retry") return [chunk];
    return [
      { ...chunk, id: "write", data: { ...chunk.data, kind: "write", label: TEXTS[locale].write } },
    ];
  });
}

function followups(id: string, locale: Locale): AssistantChunk {
  const kept = listed.filter(
    (question) => question.id === id || existsSync(streamFile(dir, question.id, locale)),
  );
  const position = kept.findIndex((question) => question.id === id);
  const others = [1, 2].map((step) => kept[(position + step) % kept.length]);
  return {
    type: "data-followups",
    id: "followups",
    data: {
      items: others.flatMap((question) =>
        question && question.id !== id
          ? [{ text: question.texts[locale], questionId: question.id }]
          : [],
      ),
    },
  };
}

function cleaned(
  recorded: readonly AssistantChunk[],
  id: string,
  locale: Locale,
): AssistantChunk[] {
  const kept = withoutWithdrawn(recorded, locale).flatMap((chunk): AssistantChunk[] => {
    if (chunk.type === "data-followups") return [];
    if (chunk.type === "data-ledger") {
      return [{ ...chunk, data: { snapshot: EMPTY_LEDGER, calls: 0 } }];
    }
    if (chunk.type === "start" || chunk.type === "finish") {
      return chunk.messageMetadata
        ? [{ ...chunk, messageMetadata: { ...chunk.messageMetadata, mode: "recorded" } }]
        : [chunk];
    }
    return [chunk];
  });
  const finish = kept.findLastIndex((chunk) => chunk.type === "finish");
  kept.splice(finish, 0, followups(id, locale));
  for (const chunk of kept) {
    if (!chunk.type.startsWith("data-")) continue;
    const name = chunk.type.slice(5) as Parameters<typeof parseDataPart>[1];
    if (parseDataPart(chunk as { type: string; data: unknown }, name) === undefined) {
      throw new Error(`${id}.${locale}: a ${chunk.type} part breaks the contract`);
    }
  }
  return kept;
}

function cleanAgain(id: string, locale: Locale): void {
  const file = streamFile(dir, id, locale);
  if (!existsSync(file)) return;
  const stream = JSON.parse(readFileSync(file, "utf8")) as { chunks: AssistantChunk[] };
  const chunks = cleaned(stream.chunks, id, locale);
  writeFileSync(file, `${JSON.stringify({ ...stream, chunks }, null, 2)}\n`);
  process.stdout.write(`${id}.${locale}: cleaned again, ${chunks.length} chunks\n`);
}

const session = `record-${Date.now().toString(36)}`;
for (const question of listed) {
  for (const locale of locales) {
    const name = `${question.id}.${locale}`;
    if (only.size > 0 && !only.has(name)) continue;
    if (process.env.RECORD_CLEAN_ONLY === "1") {
      cleanAgain(question.id, locale);
      continue;
    }
    const reply = await postChat(base, {
      id: "record",
      messages: [
        { id: `u-${name}`, role: "user", parts: [{ type: "text", text: question.texts[locale] }] },
      ],
      locale,
      session,
      questionId: question.id,
      context: { at, clock: "replay" },
    });
    const problem = problemOf(reply, question.refusal === true);
    if (problem !== null) {
      process.stdout.write(`${name}: NOT kept, ${problem}\n`);
      continue;
    }
    const chunks = cleaned(reply.chunks, question.id, locale);
    writeFileSync(
      streamFile(dir, question.id, locale),
      `${JSON.stringify(
        {
          id: name,
          origin: "recorded",
          locale,
          question: question.texts[locale],
          questionId: question.id,
          note: `Recorded from a real model run against ${world} at ${at}; cleaned by scripts/record.ts`,
          chunks,
        },
        null,
        2,
      )}\n`,
    );
    const withdrawn = chunksOf(reply, "data-withdraw").length;
    process.stdout.write(
      `${name}: kept, ${chunks.length} chunks, first text ${reply.firstTextMs} ms, total ${reply.totalMs} ms, withdrawn drafts cut ${withdrawn}\n`,
    );
  }
}

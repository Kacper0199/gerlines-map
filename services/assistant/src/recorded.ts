import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AssistantChunk,
  LOCALES,
  type Locale,
  MessageMetadata,
  SUGGESTION_NEEDS,
  type Suggestion,
} from "@gerlines/assistant-contract";
import { z } from "zod";
import { pause, wordPieces } from "./pace.ts";
import type { Emit } from "./turn-state.ts";

const QuestionId = z.string().regex(/^[a-z0-9][a-z0-9.-]{1,79}$/);

export const RecordedIndex = z.strictObject({
  questions: z
    .array(
      z.strictObject({
        id: QuestionId,
        needs: z.enum(SUGGESTION_NEEDS).nullable(),
        /** Asked only of a model, never answered from a recording. */
        liveOnly: z.boolean().optional(),
        /** The recorded answer is the fixed sentence for a question outside rail data. */
        refusal: z.boolean().optional(),
        texts: z.strictObject({
          en: z.string().min(1).max(200),
          de: z.string().min(1).max(200),
          pl: z.string().min(1).max(200),
        }),
      }),
    )
    .max(24),
});

export type RecordedIndex = z.infer<typeof RecordedIndex>;

export const RecordedStream = z.looseObject({
  id: z.string(),
  origin: z.literal("recorded"),
  locale: z.enum(LOCALES),
  question: z.string(),
  questionId: QuestionId,
  chunks: z.array(z.looseObject({ type: z.string() })).min(2),
});

export interface Recorded {
  readonly questionId: string;
  readonly locale: Locale;
  readonly chunks: readonly AssistantChunk[];
}

function normal(text: string): string {
  return text
    .toLowerCase()
    .replace(/[?!.\s]+/g, " ")
    .trim();
}

export function streamFile(dir: string, id: string, locale: Locale): string {
  return join(dir, `${id}.${locale}.json`);
}

/**
 * The questions the service suggests and the answers recorded for them: streams of real model
 * runs against the local world, kept as files. Without a model key these are all the service
 * answers.
 */
export class RecordedStore {
  private readonly index: RecordedIndex;
  private readonly streams = new Map<string, Recorded>();

  constructor(dir: string) {
    const file = join(dir, "index.json");
    this.index = existsSync(file)
      ? RecordedIndex.parse(JSON.parse(readFileSync(file, "utf8")))
      : { questions: [] };
    for (const question of this.index.questions) {
      for (const locale of LOCALES) {
        const path = streamFile(dir, question.id, locale);
        if (!existsSync(path)) continue;
        const stream = RecordedStream.parse(JSON.parse(readFileSync(path, "utf8")));
        this.streams.set(`${question.id}\u0000${locale}`, {
          questionId: question.id,
          locale,
          chunks: stream.chunks as unknown as AssistantChunk[],
        });
      }
    }
  }

  get size(): number {
    return this.streams.size;
  }

  /** The suggested questions in a locale; in recorded mode only those with a recorded answer. */
  suggestions(locale: Locale, mode: "live" | "recorded"): Suggestion[] {
    return this.index.questions.flatMap((question) => {
      const recorded = this.streams.has(`${question.id}\u0000${locale}`);
      if (mode === "recorded" && !recorded) return [];
      return [{ id: question.id, text: question.texts[locale], needs: question.needs, recorded }];
    });
  }

  /** The recorded answer of a suggested question, by its id or by its exact text in any language. */
  find(questionId: string | undefined, question: string, locale: Locale): Recorded | null {
    const byId = (id: string, preferred: Locale) =>
      this.streams.get(`${id}\u0000${preferred}`) ??
      LOCALES.map((other) => this.streams.get(`${id}\u0000${other}`)).find(Boolean) ??
      null;
    if (questionId !== undefined) {
      const found = byId(questionId, locale);
      if (found) return found;
    }
    const asked = normal(question);
    for (const entry of this.index.questions) {
      const match = LOCALES.find((candidate) => normal(entry.texts[candidate]) === asked);
      if (match) return byId(entry.id, match);
    }
    return null;
  }
}

function weightOf(chunk: AssistantChunk): number {
  if (chunk.type === "text-delta") return 1;
  if (chunk.type === "data-step") return chunk.data.state === "running" ? 2 : 8;
  return 2;
}

/** A piece of recorded text as a few words at a time, the way a model's text arrives. */
function inWords(chunk: AssistantChunk): AssistantChunk[] {
  if (chunk.type !== "text-delta") return [chunk];
  return wordPieces(chunk.delta).map((delta) => ({ ...chunk, delta }));
}

/**
 * Plays a recorded answer as a new message: its chunks in order at a reading pace, with a fresh
 * message id, so the same question can be asked twice in one conversation.
 */
export async function replay(
  recorded: Recorded,
  emit: Emit,
  options: { readonly delayMs: number; readonly signal: AbortSignal; readonly turnId: string },
): Promise<void> {
  for (const chunk of recorded.chunks.flatMap(inWords)) {
    if (options.signal.aborted) return;
    await pause(weightOf(chunk) * options.delayMs, options.signal);
    if (chunk.type === "start" || chunk.type === "finish") {
      const metadata = MessageMetadata.safeParse(chunk.messageMetadata);
      const rewritten = metadata.success
        ? {
            messageMetadata: {
              ...metadata.data,
              turnId: options.turnId,
              mode: "recorded" as const,
            },
          }
        : {};
      emit(
        chunk.type === "start"
          ? { type: "start", messageId: options.turnId, ...rewritten }
          : { type: "finish", ...rewritten },
      );
    } else {
      emit(chunk);
    }
  }
}

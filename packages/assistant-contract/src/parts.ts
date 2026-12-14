import { z } from "zod";
import { ScreenAction } from "./actions.ts";

export const LOCALES = ["en", "de", "pl"] as const;
export type Locale = (typeof LOCALES)[number];

/** The assistant answers in English, German and Polish; every other interface language gets English answers. */
export function assistantLocaleFor(locale: string): Locale {
  return LOCALES.find((candidate) => candidate === locale) ?? "en";
}

export const MODES = ["live", "recorded"] as const;

const text = (max: number) => z.string().min(1).max(max);
const instant = z.iso.datetime({ offset: true, precision: 0 });
const call = z.int().min(0).max(99);

export const STEP_KINDS = ["route", "tool", "write", "check", "retry"] as const;
export const STEP_STATES = ["running", "done", "failed"] as const;

/**
 * One line of the work a person can read, such as Reading the board of Köln Hbf. The service
 * writes the part again under the same id when its state changes. The label is written by code in
 * the answer's language, with names from the id ledger.
 */
export const StepPart = z.strictObject({
  kind: z.enum(STEP_KINDS),
  state: z.enum(STEP_STATES),
  label: text(200),
  tool: z.string().max(40).nullable(),
  call: call.nullable(),
  ms: z.int().min(0).nullable(),
});

/** A screen action. `apply` is true when the question asked to be shown; otherwise the panel offers it. */
export const ActionPart = z.strictObject({
  action: ScreenAction,
  label: text(200),
  apply: z.boolean(),
});

export const FACTS_MAX = 120;

/**
 * The values of the answer that code copied from tool results, each with its place in the visible
 * answer text (the text parts after the last withdrawal, joined), so the panel can show a number
 * as a chip and its source row. `start` and `end` count UTF-16 code units.
 */
export const FactsPart = z.strictObject({
  items: z
    .array(
      z.strictObject({
        start: z.int().min(0),
        end: z.int().min(0),
        text: text(200),
        status: z.enum(["value", "missing"]),
        call,
        tool: text(40),
        field: text(80),
        path: text(200),
      }),
    )
    .max(FACTS_MAX),
});

export const OBJECTS_MAX = 60;
export const OBJECT_KINDS = ["train", "station", "line", "stat"] as const;

/**
 * The things an answer names that the panel can open: trains, stations and lines the id ledger
 * holds, and the statistics a result came from. Code builds it after the answer, never a model.
 * `at` is where the name stands in the visible answer text, like the facts; a statistic has none.
 * A stat id is its area: `network`, `land:DE-BY`, `station:<id>`, `line:<name>`, `train:<number>`.
 */
export const ObjectsPart = z.strictObject({
  items: z
    .array(
      z.strictObject({
        kind: z.enum(OBJECT_KINDS),
        id: text(200),
        label: text(200),
        at: z
          .strictObject({ start: z.int().min(0), end: z.int().min(0), text: text(200) })
          .nullable(),
      }),
    )
    .max(OBJECTS_MAX),
});

export const SOURCES_MAX = 40;

/** The footer of an answer, built by code from the provenance of this question's tool results. */
export const SourcesPart = z.strictObject({
  items: z
    .array(
      z.strictObject({
        role: text(40),
        name: text(200),
        attribution: z.string().max(300).nullable(),
        licence: z.string().max(120).nullable(),
        licenceUrl: z
          .url({ protocol: /^https$/ })
          .max(300)
          .nullable()
          .describe("An https link only: the panel renders it as a link"),
      }),
    )
    .max(SOURCES_MAX),
  /** The data times of the results, oldest first, and the same as one line of text. */
  dataTimes: z.array(instant).max(8),
  text: z.string().max(4000),
});

export const FOLLOWUPS_MAX = 4;

export const FollowupsPart = z.strictObject({
  items: z
    .array(
      z.strictObject({
        text: text(200),
        /** Set when the question is a suggested one with a recorded answer; send it back as `questionId`. */
        questionId: z.string().max(80).nullable(),
      }),
    )
    .max(FOLLOWUPS_MAX),
});

export const NOTICE_KINDS = [
  "out_of_scope",
  "personal_data",
  "not_understood",
  "recorded_only",
  "raw_facts",
  "stopped",
  "failed",
] as const;

/** A fixed sentence of the service in place of, or beside, an answer. No model wrote it. */
export const NoticePart = z.strictObject({
  kind: z.enum(NOTICE_KINDS),
  text: text(600),
});

/**
 * The one sentence the model registry permits about how good a forecast or a statistic of past
 * disruptions is, as the registry words it, in English. Code shows it under an answer that used
 * such a result; no model writes or shortens it.
 */
export const StatementPart = z.strictObject({
  text: text(1500),
  state: z.string().min(1).max(40),
  tool: text(40),
  call,
});

/** Every text part of the message before this part is withdrawn and must not be shown. */
export const WithdrawPart = z.strictObject({
  reason: z.enum(["regenerated", "raw_facts", "failed"]),
});

export const TABLE_ROWS_MAX = 50;
export const TABLE_COLUMNS_MAX = 8;

/** A table of one tool result. Every cell is text that code rendered; the panel adds no number. */
export const TablePart = z.strictObject({
  title: z.string().max(200).nullable(),
  columns: z
    .array(z.strictObject({ label: text(80), align: z.enum(["start", "end"]) }))
    .min(1)
    .max(TABLE_COLUMNS_MAX),
  rows: z.array(z.array(z.string().max(200)).max(TABLE_COLUMNS_MAX)).max(TABLE_ROWS_MAX),
  /** Rows the result holds, when more than are shown. */
  total: z.int().min(0).nullable(),
  call,
  tool: text(40),
});

export const CHART_POINTS_MAX = 60;

/** A small chart of one column of a tool result. `value` draws the mark, `text` is what code rendered. */
export const ChartPart = z.strictObject({
  kind: z.enum(["bar", "line"]),
  title: z.string().max(200).nullable(),
  unit: z.string().max(40).nullable(),
  points: z
    .array(
      z.strictObject({ label: text(80), value: z.number().nullable(), text: z.string().max(80) }),
    )
    .min(1)
    .max(CHART_POINTS_MAX),
  call,
  tool: text(40),
});

/**
 * The id ledger of the conversation after this answer. The panel keeps it with the message and
 * sends the message back unchanged; the service reads the newest one and checks it again.
 * `calls` is the number the next question's first tool result is shown under.
 */
export const LedgerPart = z.strictObject({
  snapshot: z.unknown(),
  calls: z.int().min(0).max(99).optional(),
});

export const DATA_PARTS = {
  step: StepPart,
  action: ActionPart,
  facts: FactsPart,
  objects: ObjectsPart,
  sources: SourcesPart,
  followups: FollowupsPart,
  notice: NoticePart,
  statement: StatementPart,
  withdraw: WithdrawPart,
  table: TablePart,
  chart: ChartPart,
  ledger: LedgerPart,
} as const;

export type AssistantDataParts = {
  [Name in keyof typeof DATA_PARTS]: z.infer<(typeof DATA_PARTS)[Name]>;
};

export type DataPartName = keyof typeof DATA_PARTS;

/** Sent with the start of an answer and completed at its end. */
export const MessageMetadata = z.strictObject({
  turnId: text(80),
  mode: z.enum(MODES),
  language: z.enum(LOCALES),
  questionId: z.string().max(80).nullable(),
  /** The instant of the world the answer was made for, as the request gave it. */
  at: instant.nullable(),
  timing: z
    .strictObject({ firstTextMs: z.int().min(0).nullable(), totalMs: z.int().min(0) })
    .optional(),
});

export type MessageMetadata = z.infer<typeof MessageMetadata>;

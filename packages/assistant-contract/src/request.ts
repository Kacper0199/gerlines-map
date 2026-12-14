import { z } from "zod";
import { COLOUR_MODES, LAYER_IDS } from "./actions.ts";
import { LOCALES, MODES } from "./parts.ts";

export const ASSISTANT_PATHS = {
  chat: "/assistant/v1/chat",
  capabilities: "/assistant/v1/capabilities",
  health: "/assistant/healthz",
} as const;

/** Characters of one question; the grounding reads train numbers of a question up to this length. */
export const QUESTION_MAX = 2000;
/** Messages of a request; the service reads the newest turns only. */
export const MESSAGES_MAX = 40;

const uuid = z.uuid();
const instant = z.iso.datetime({ offset: true, precision: 0 });

/**
 * What the map shows, as typed fields the service checks. `at` is the instant of the world on
 * screen (live, replay or playback); every read that depends on now uses it.
 */
export const ClientContext = z.strictObject({
  at: instant.nullable().optional(),
  clock: z.enum(["live", "replay", "playback"]).optional(),
  selected: z
    .discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("train"), id: uuid }),
      z.strictObject({ kind: z.literal("station"), id: uuid }),
    ])
    .nullable()
    .optional(),
  colourMode: z.enum(COLOUR_MODES).optional(),
  layers: z.array(z.enum(LAYER_IDS)).max(LAYER_IDS.length).optional(),
});

export type ClientContext = z.infer<typeof ClientContext>;

/** A message as the chat hook sends it back; the service reads its text, notice and ledger parts. */
export const RequestMessage = z.looseObject({
  id: z.string().max(100),
  role: z.enum(["user", "assistant"]),
  parts: z.array(z.looseObject({ type: z.string().max(60) })).max(200),
});

export const ChatRequest = z.looseObject({
  messages: z.array(RequestMessage).min(1).max(MESSAGES_MAX),
  /** The locale the web app shows; the fixed sentences and the fallback language of the answer. */
  locale: z.enum(LOCALES),
  /** A random id the tab keeps in memory, for limits per session. No cookie holds it. */
  session: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  /** The id of a suggested question, when the question was chosen from the list. */
  questionId: z.string().max(80).optional(),
  context: ClientContext.optional(),
});

export type ChatRequest = z.infer<typeof ChatRequest>;

export const SUGGESTION_NEEDS = ["train", "station"] as const;
export const SUGGESTIONS_MAX = 24;

export const Suggestion = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,79}$/),
  text: z.string().min(1).max(200),
  /** What must be selected on the map for the question to make sense; null when nothing. */
  needs: z.enum(SUGGESTION_NEEDS).nullable(),
  /** A recorded answer exists, so the question works without a model key. */
  recorded: z.boolean(),
});

export type Suggestion = z.infer<typeof Suggestion>;

export const OFF_REASONS = ["disabled", "budget_spent"] as const;

/**
 * `live`: a model answers any rail question. `recorded`: no model key is set, and only the
 * suggested questions with `recorded: true` are answered, from streams recorded once; free text
 * gets the `recorded_only` notice. `off`: the kill switch or a spent budget.
 */
export const Capabilities = z.strictObject({
  version: z.literal(1),
  mode: z.enum([...MODES, "off"]),
  offReason: z.enum(OFF_REASONS).nullable(),
  freeText: z.boolean(),
  locale: z.enum(LOCALES),
  languages: z.array(z.enum(LOCALES)),
  /** One fixed sentence for under the composer, such as the recorded mode's explanation. */
  note: z.string().max(400).nullable(),
  limits: z.strictObject({
    questionMaxChars: z.int().min(1),
    messagesMax: z.int().min(1),
    questionsPerSession: z.int().min(1),
  }),
  suggestions: z.array(Suggestion).max(SUGGESTIONS_MAX),
});

export type Capabilities = z.infer<typeof Capabilities>;

export const ERROR_CODES = [
  "invalid_request",
  "question_too_long",
  "disabled",
  "budget_spent",
  "rate_limited",
  "session_limit",
  "busy",
  "access_required",
  "internal_error",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** The HTTP status of each refusal that is answered before a stream starts. */
export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  invalid_request: 400,
  question_too_long: 413,
  disabled: 503,
  budget_spent: 503,
  rate_limited: 429,
  session_limit: 429,
  busy: 503,
  access_required: 401,
  internal_error: 500,
};

/** The body of every answer that is not a stream. The panel words it from `code` in its own messages. */
export const ErrorBody = z.strictObject({
  error: z.strictObject({
    code: z.enum(ERROR_CODES),
    retryAfterSeconds: z.int().min(0).nullable(),
  }),
});

export type ErrorBody = z.infer<typeof ErrorBody>;

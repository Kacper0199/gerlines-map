import {
  DRAFT_MAX,
  type Grounded,
  type GroundingContext,
  groundPrepared,
  type Prepared,
  prepare,
  type Refusal,
  type RenderedReference,
} from "./ground.ts";
import type { Wording } from "./guards.ts";
import { openTail } from "./syntax.ts";

/**
 * Grounding a draft while it streams in: text chunks in; rendered text, the held-back tail,
 * references and refusals out, each reported once and only when nothing that may still arrive
 * can change it. Pure functions over a plain state: the same chunks give the same steps, and the
 * text, references and refusals of all steps together are those `ground` gives for the whole
 * draft. A step grounds the draft again only once `BATCH` characters or a reference's close have
 * arrived since the last grounding, so small chunks cost no more than large ones; a draft longer
 * than `DRAFT_MAX` is refused there and the rest is not read.
 */
export interface StreamState {
  readonly prepared: Prepared;
  readonly draft: string;
  /** Characters of the rendered answer already given out. */
  readonly emitted: number;
  /** Draft offset after which the draft is held. */
  readonly heldFrom: number;
  /** Draft length at the last grounding. */
  readonly groundedAt: number;
  readonly references: number;
  /** Keys of the refusals already reported. */
  readonly reported: readonly string[];
  readonly ended: boolean;
}

export interface StreamStep {
  readonly state: StreamState;
  /** Rendered text settled by this step, to append to what was given out before. */
  readonly text: string;
  /** The end of the draft that is not rendered yet: a reference still open, a word still growing. */
  readonly held: string;
  readonly references: readonly RenderedReference[];
  readonly refusals: readonly Refusal[];
  /** Shadow findings settled by this step: reported, never refused, never a reason to hold text. */
  readonly shadow: readonly Wording[];
}

/** Characters gathered before the draft is grounded again, unless a reference closes first. */
export const BATCH = 48;

export function startStream(context: GroundingContext): StreamState {
  return {
    prepared: prepare(context),
    draft: "",
    emitted: 0,
    heldFrom: 0,
    groundedAt: 0,
    references: 0,
    reported: [],
    ended: false,
  };
}

const WORD_CHAR = /[\p{L}\p{M}\p{N}]/u;

/** Where a word or number still growing at the end of the draft starts. */
function wordTail(draft: string): number {
  let at = draft.length;
  while (at > 0 && WORD_CHAR.test(draft[at - 1] as string)) at -= 1;
  return at;
}

/** Where the start of a name of the results may stand at the end of the draft. */
function nameTail(draft: string, names: readonly string[]): number {
  const lower = draft.slice(-320).toLowerCase();
  const offset = draft.length - lower.length;
  let tail = draft.length;
  for (const name of names) {
    const target = name.toLowerCase();
    for (let length = Math.min(target.length - 1, lower.length); length > 0; length -= 1) {
      if (lower.endsWith(target.slice(0, length))) {
        tail = Math.min(tail, offset + lower.length - length);
        break;
      }
    }
  }
  return tail;
}

const LAST_TOKEN = /[\p{L}\p{M}\p{N}]+(?=[^\p{L}\p{M}\p{N}]*$)/u;

/** How much of a rendered prefix is settled: all but its last word, whose next word is still to come. */
function settled(grounded: Grounded, complete: boolean): number {
  if (complete) return grounded.answer.length;
  const last = LAST_TOKEN.exec(grounded.answer);
  if (!last) return grounded.answer.length;
  const at = last.index;
  const reference = grounded.references.find((item) => at >= item.start && at < item.end);
  return reference ? reference.end : at;
}

function keyOf(refusal: Refusal): string {
  return `${refusal.kind}:${refusal.start}:${refusal.end}:${"rule" in refusal ? refusal.rule : refusal.reason}`;
}

/** A refusal that a later part of the draft can still lift: a time whose date may follow. */
function deferred(refusal: Refusal, ended: boolean): boolean {
  return !ended && refusal.kind === "wording" && refusal.rule === "time_without_date";
}

function step(state: StreamState, draft: string, ending: boolean): StreamStep {
  const prepared = state.prepared;
  const ended = ending || draft.length > DRAFT_MAX;
  const readable = ended
    ? draft.length
    : Math.min(openTail(draft), wordTail(draft), nameTail(draft, prepared.names.spans));
  const grounded = groundPrepared(draft.slice(0, readable), prepared);
  const until = Math.max(state.emitted, settled(grounded, ended));
  const references = grounded.references.filter((item) => item.end <= until);
  const reported = new Set(state.reported);
  const refusals = grounded.refusals.filter(
    (item) => item.end <= until && !deferred(item, ended) && !reported.has(keyOf(item)),
  );
  const shadow = grounded.shadow.filter(
    (item) => item.end <= until && !reported.has(`shadow:${item.start}:${item.end}:${item.rule}`),
  );
  const settledReference = references[references.length - 1];
  const heldFrom = ended
    ? draft.length
    : Math.min(readable, settledDraftEnd(until, settledReference));
  return {
    state: {
      prepared,
      draft,
      emitted: until,
      heldFrom,
      groundedAt: draft.length,
      references: references.length,
      reported: [
        ...state.reported,
        ...refusals.map(keyOf),
        ...shadow.map((item) => `shadow:${item.start}:${item.end}:${item.rule}`),
      ],
      ended,
    },
    text: grounded.answer.slice(state.emitted, until),
    held: draft.slice(heldFrom),
    references: references.slice(state.references),
    refusals,
    shadow,
  };
}

/** The draft offset whose rendering ends at `until`: text maps one to one between references. */
function settledDraftEnd(until: number, last: RenderedReference | undefined): number {
  if (!last) return until;
  return last.draftEnd + (until - last.end);
}

/** Feeds the next chunk of the draft. After a draft over `DRAFT_MAX` the stream has ended and further chunks are ignored. */
export function pushChunk(state: StreamState, chunk: string): StreamStep {
  if (state.ended) return { state, text: "", held: "", references: [], refusals: [], shadow: [] };
  const draft = state.draft + chunk;
  if (
    draft.length - state.groundedAt < BATCH &&
    !chunk.includes("}") &&
    draft.length <= DRAFT_MAX
  ) {
    return {
      state: { ...state, draft },
      text: "",
      held: draft.slice(state.heldFrom),
      references: [],
      refusals: [],
      shadow: [],
    };
  }
  return step(state, draft, false);
}

/** Ends the draft: everything held is rendered and checked, and an opening without a close is malformed. */
export function endStream(state: StreamState): StreamStep {
  if (state.ended) return { state, text: "", held: "", references: [], refusals: [], shadow: [] };
  return step(state, state.draft, true);
}

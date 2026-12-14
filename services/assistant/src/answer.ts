import {
  endStream,
  type GroundingContext,
  ground,
  pushChunk,
  type Refusal,
  type RenderedReference,
  type StreamState,
  type StreamStep,
  startStream,
  type Wording,
} from "@gerlines/assistant-grounding";
import { dataText } from "@gerlines/assistant-tools";
import { FOLLOWUP_MARKER } from "./prompt.ts";

const MARKER_LINE = new RegExp(`(^|\\n)[ \\t]*${FOLLOWUP_MARKER}[ \\t]*(\\n|$)`);
const MARKER_START = /^[ \t]*#{1,3}[ \t]*$/;
const FOLLOWUP_MAX_CHARS = 160;
export const FOLLOWUPS_PER_ANSWER = 3;
/**
 * Characters of a draft that are held before any is given out. A model sometimes writes a
 * sentence before a tool call; that is no answer, and held back it never has to be withdrawn.
 */
export const FIRST_TEXT_HOLD = 160;

/** The follow-up questions after the marker line: short, without a number or a reference of the model. */
export function followupsOf(lines: string, context: GroundingContext): string[] {
  const kept: string[] = [];
  for (const raw of lines.split("\n")) {
    const line = dataText(raw.replace(/^[\s\-*•·\d.)]+/, "").trim(), FOLLOWUP_MAX_CHARS);
    if (line.length < 8 || /https?:|www\.|[<>[\]]/.test(line)) continue;
    const grounded = ground(line, context);
    if (!grounded.ok || grounded.references.length > 0) continue;
    if (!kept.includes(grounded.answer)) kept.push(grounded.answer);
    if (kept.length === FOLLOWUPS_PER_ANSWER) break;
  }
  return kept;
}

/**
 * One draft of an answer as it arrives from a model: the text before the follow-up marker goes
 * through the grounding stream, and only what that has settled comes out. At the first refusal
 * nothing more comes out, the text of that step included.
 */
export class AnswerStream {
  readonly references: RenderedReference[] = [];
  readonly shadow: Wording[] = [];
  readonly refusals: Refusal[] = [];
  private readonly context: GroundingContext;
  private readonly held: boolean;
  private state: StreamState;
  private raw = "";
  private fed = 0;
  private given = "";
  private pending = "";

  constructor(context: GroundingContext, held: boolean) {
    this.context = context;
    this.held = held;
    this.state = startStream(context);
  }

  get refused(): boolean {
    return this.refusals.length > 0;
  }

  /** The rendered text given out so far. */
  get text(): string {
    return this.given;
  }

  /** The draft as the model wrote it, without the follow-up lines. */
  get draft(): string {
    return this.raw.slice(0, this.answerEnd(true)).trimEnd();
  }

  /** Takes the next piece of the model's text and returns the rendered text to show now. */
  push(delta: string): string {
    this.raw += delta;
    return this.feed(this.answerEnd(false), false);
  }

  /** Ends the draft: the last rendered text to show, and the follow-up questions. */
  end(): { text: string; followups: string[] } {
    const text = this.feed(this.answerEnd(true), true);
    if (this.refused) return { text: "", followups: [] };
    const marker = MARKER_LINE.exec(this.raw);
    const after = marker ? this.raw.slice(marker.index + marker[0].length) : "";
    return { text, followups: followupsOf(after, this.context) };
  }

  private answerEnd(complete: boolean): number {
    const marker = MARKER_LINE.exec(this.raw);
    const lineStart = this.raw.lastIndexOf("\n");
    const growing = !complete && MARKER_START.test(this.raw.slice(lineStart + 1));
    const end = marker ? marker.index : growing ? Math.max(0, lineStart) : this.raw.length;
    return this.raw.slice(0, end).trimEnd().length;
  }

  private feed(upTo: number, complete: boolean): string {
    if (this.refused) return "";
    if (upTo > this.fed) {
      this.take(pushChunk(this.state, this.raw.slice(this.fed, upTo)));
      this.fed = upTo;
    }
    if (complete && !this.refused) this.take(endStream(this.state));
    if (this.refused) {
      this.pending = "";
      return "";
    }
    if (this.held && !complete) return "";
    if (!complete && this.given === "" && this.pending.length < FIRST_TEXT_HOLD) return "";
    const out = this.pending;
    this.pending = "";
    this.given += out;
    return out;
  }

  private take(step: StreamStep): void {
    this.state = step.state;
    this.shadow.push(...step.shadow);
    if (step.refusals.length > 0) {
      this.refusals.push(...step.refusals);
      return;
    }
    this.references.push(...step.references);
    this.pending += step.text;
  }
}

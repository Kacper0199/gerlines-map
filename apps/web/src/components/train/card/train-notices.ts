import type { SignalNotice, TrainNotices } from "@gerlines/schema/signals";
import { recordedAt } from "../../station/signals-model.ts";

/** A cause class reported for the train, with the times it was known; the neutral class has none. */
export interface TrainCause {
  readonly code: string;
  readonly neutral: boolean;
  readonly knownMs: number | null;
  /** When the last notice of the class ended; null while one stands. */
  readonly endedMs: number | null;
}

interface Span {
  readonly knownMs: number;
  readonly endedMs: number | null;
}

function joined(a: Span | undefined, b: Span): Span {
  if (a === undefined) return b;
  return {
    knownMs: Math.min(a.knownMs, b.knownMs),
    endedMs: a.endedMs === null || b.endedMs === null ? null : Math.max(a.endedMs, b.endedMs),
  };
}

function causeOf(notice: SignalNotice): (Span & { readonly code: string }) | null {
  if (notice.neutral || notice.causeCode === null) return null;
  if (notice.causeCode.startsWith("quality") || notice.linkMethod !== "train_number") return null;
  return {
    code: notice.causeCode,
    knownMs: Date.parse(notice.firstSeenAt),
    endedMs: notice.endedAt === null ? null : Date.parse(notice.endedAt),
  };
}

/**
 * The causes of a train, the first known first. Quality notes are no causes. A link by stops and times is not covered
 * by the acceptance of ADR-0015 and is left out. The neutral class may stand on a card (D-086, D-101, D-103) with its
 * one wording only: it has no time, and it comes last, so its place in the list says nothing about when it was known.
 */
export function trainCauses(notices: readonly SignalNotice[]): TrainCause[] {
  const known = new Map<string, Span>();
  for (const notice of notices) {
    const cause = causeOf(notice);
    if (cause === null) continue;
    const { code, knownMs, endedMs } = cause;
    known.set(code, joined(known.get(code), { knownMs, endedMs }));
  }
  const causes = [...known]
    .sort(([a, from], [b, to]) => from.knownMs - to.knownMs || (a < b ? -1 : 1))
    .map(([code, span]): TrainCause => ({ code, neutral: false, ...span }));
  const held = notices.find((notice) => notice.neutral);
  if (!held?.causeCode) return causes;
  return [...causes, { code: held.causeCode, neutral: true, knownMs: null, endedMs: null }];
}

/** Whether notices are recorded around the shown time and linked to the train's day, so that none means none. */
export function noticesRecorded({ coverage, at, reach }: TrainNotices): boolean {
  return reach !== null && recordedAt(coverage, at);
}

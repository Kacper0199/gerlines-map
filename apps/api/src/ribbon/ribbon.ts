import {
  RIBBON_STEP_SECONDS,
  type RibbonQuarter,
  type RibbonRiseMark,
  type RibbonWarningMark,
} from "@gerlines/schema/day-ribbon";
import { addDays, localDate } from "@gerlines/schema/service-day";

export const STEP_MS = RIBBON_STEP_SECONDS * 1000;
const HOUR_MS = 3_600_000;
/** A rise is the change of the late share over one hour. */
const RISE_STEPS = 4;
const RISE_MIN_SHARE = 0.03;
const RISE_MIN_MEASURED = 500;
const RISES_MAX = 3;
/** Warnings of a kind that follow each other within this time are one stretch: an update replaces the last one. */
const WARNING_JOIN_MS = STEP_MS;

/** The instant in epoch ms of the midnight that starts a Berlin calendar day. */
export function berlinMidnight(date: string): number {
  const utc = Date.parse(`${date}T00:00:00Z`);
  const summer = utc - 2 * HOUR_MS;
  return localDate(summer) === date ? summer : utc - HOUR_MS;
}

/** The quarter hours of a Berlin calendar day in epoch ms: 92, 96 or 100 of them. */
export function quartersOf(date: string): number[] {
  const start = berlinMidnight(date);
  const count = (berlinMidnight(addDays(date, 1)) - start) / STEP_MS;
  return Array.from({ length: count }, (_, index) => start + index * STEP_MS);
}

const shareOf = ({ measured, late }: RibbonQuarter) => late / measured;

/** The hours in which the late share rose most, at most three that do not overlap, in the order of the day. */
export function risesOf(
  quarters: readonly (RibbonQuarter | null)[],
  start: number,
): RibbonRiseMark[] {
  const hours = quarters.flatMap((until, index) => {
    const first = index - RISE_STEPS;
    const hour = first < 0 ? [] : quarters.slice(first, index + 1);
    const from = hour[0];
    if (!(from && until) || hour.some((quarter) => quarter === null)) return [];
    if (Math.min(from.measured, until.measured) < RISE_MIN_MEASURED) return [];
    const rise = shareOf(until) - shareOf(from);
    return rise < RISE_MIN_SHARE ? [] : [{ first, rise, from, until }];
  });
  hours.sort((a, b) => b.rise - a.rise || a.first - b.first);
  const chosen: typeof hours = [];
  for (const hour of hours) {
    if (chosen.length === RISES_MAX) break;
    if (chosen.every(({ first }) => Math.abs(first - hour.first) >= RISE_STEPS)) chosen.push(hour);
  }
  return chosen
    .sort((a, b) => a.first - b.first)
    .map(({ first, from, until }) => ({
      kind: "rise",
      at: new Date(start + first * STEP_MS).toISOString(),
      to: new Date(start + (first + RISE_STEPS) * STEP_MS).toISOString(),
      from,
      until,
    }));
}

/** One version of a DWD warning, times in epoch ms. */
export interface WarningSpan {
  readonly eventCode: string;
  readonly level: RibbonWarningMark["level"];
  readonly knownAt: number;
  readonly from: number;
  readonly expiresAt: number | null;
  readonly closedAt: number | null;
  readonly names: RibbonWarningMark["names"];
}

interface Stretch {
  from: number;
  to: number;
}

function endAsKnown({ expiresAt, closedAt }: WarningSpan, at: number): number {
  const closed = closedAt !== null && closedAt <= at ? closedAt : Number.POSITIVE_INFINITY;
  return Math.min(expiresAt ?? Number.POSITIVE_INFINITY, closed);
}

function stretchesOf(spans: readonly WarningSpan[], at: number): Stretch[] {
  const inForce = spans
    .map((span) => ({ from: span.from, to: endAsKnown(span, at) }))
    .filter(({ from, to }) => to > from)
    .sort((a, b) => a.from - b.from);
  const stretches: Stretch[] = [];
  for (const span of inForce) {
    const last = stretches.at(-1);
    if (last && span.from <= last.to + WARNING_JOIN_MS) last.to = Math.max(last.to, span.to);
    else stretches.push({ ...span });
  }
  return stretches;
}

/**
 * When warnings of each kind and level begin and end anywhere in Germany, as known at `at`, within the day and not
 * after `at`.
 */
export function warningMarks(
  spans: readonly WarningSpan[],
  day: { readonly start: number; readonly end: number },
  at: number,
): RibbonWarningMark[] {
  const kinds = new Map<string, WarningSpan[]>();
  for (const span of spans) {
    if (span.knownAt > at) continue;
    const key = `${span.level} ${span.eventCode}`;
    const held = kinds.get(key);
    if (held) held.push(span);
    else kinds.set(key, [span]);
  }
  const shown = (instant: number) => instant >= day.start && instant < day.end && instant <= at;
  return [...kinds.values()]
    .flatMap((group) => {
      const { eventCode, level } = group[0] as WarningSpan;
      const names = [
        ...new Map(group.flatMap((span) => span.names).map((n) => [n.language, n])).values(),
      ];
      const mark = (edge: RibbonWarningMark["edge"], instant: number): RibbonWarningMark[] =>
        shown(instant)
          ? [
              {
                kind: "warning",
                at: new Date(instant).toISOString(),
                edge,
                level,
                eventCode,
                names,
              },
            ]
          : [];
      return stretchesOf(group, at).flatMap(({ from, to }) => [
        ...mark("begins", from),
        ...mark("ends", to),
      ]);
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || b.level - a.level);
}

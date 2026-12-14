/**
 * The only derivations a number may be: each is written down in docs/assistant.md section 8.4 with
 * its tolerance. The number checker of `@gerlines/assistant-evals` recognises them in prose and the
 * renderer of this package computes them, both from these definitions.
 */
export const DERIVATIONS = {
  difference:
    "the difference or sum of two values of one unit (minutes, seconds, a count, km/h; never percentages) and one call that share a field or a row, one of them bound to the sentence's subjects, in a clause with a word of comparison; exact at the stated decimals",
  relative_time:
    "minutes between an instant bound to the sentence's subjects and the as-of time of its result (data.asOf, provenance.dataTime or fetchedAt), after in, za or vor or before ago or temu; within 1 minute, 2 with a word such as about",
  share_of_counts:
    "a percentage of a count over its own total in the same row (cancelled, no data or platform changes of all stops; carried of all observed; cancelled runs of all runs), the total bound to the sentence's subjects, stated with at least one decimal; exact at the stated decimals",
} as const;

export type DerivationId = keyof typeof DERIVATIONS;

/** The total each count of a row is a part of: cancelled stops of all stops, carried observations of all observed. */
export const TOTAL_OF: Readonly<Record<string, string>> = {
  cancelled: "stops",
  additional: "stops",
  noData: "stops",
  observed: "stops",
  platformChanged: "stops",
  observedCarried: "observed",
  observedPropagated: "observed",
  cancelledRuns: "runs",
};

/** The measures a difference or a sum may be taken of; never percentages. */
export const DIFFERENCE_MEASURES = ["minutes", "seconds", "count", "kmh"] as const;

/** The as-of time of a result a relative time counts from, the first that exists. */
export const AS_OF_PATHS = [
  "data.asOf",
  "data.at",
  "provenance.dataTime",
  "provenance.fetchedAt",
] as const;

/** A relative time is within this many minutes of the exact one, or the wider one after a word such as about. */
export const RELATIVE_TIME_TOLERANCE_MINUTES = 1;
export const RELATIVE_TIME_APPROX_TOLERANCE_MINUTES = 2;

/** A share of counts is stated with at least this many decimals. */
export const SHARE_OF_COUNTS_MIN_DECIMALS = 1;

const ROUNDING_EPSILON = 1e-9;

/** Rounded half away from zero to `decimals`, the rounding of every derived or shortened value. */
export function roundHalfAway(value: number, decimals: number): number {
  const scale = 10 ** decimals;
  return (Math.sign(value) * Math.round(Math.abs(value) * scale + ROUNDING_EPSILON)) / scale;
}

/** Whole minutes of a span of seconds, truncated toward zero (decision D-092: minus 30 s is 0). */
export function wholeMinutesTruncated(seconds: number): number {
  const minutes = Math.trunc(seconds / 60);
  return minutes === 0 ? 0 : minutes;
}

/** A delay counts as late from 360 s and as very late from 960 s (punctual6 and punctual16). */
export const LATE_FROM_SECONDS = 360;
export const VERY_LATE_FROM_SECONDS = 960;

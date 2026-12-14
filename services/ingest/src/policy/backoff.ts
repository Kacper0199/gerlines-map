export interface BackoffPolicy {
  readonly baseMs: number;
  readonly capMs: number;
  readonly jitterRatio: number;
}

export type Random = () => number;

export function backoffDelayMs(failures: number, policy: BackoffPolicy, random: Random): number {
  if (failures <= 0) {
    return 0;
  }
  const exponential = policy.baseMs * 2 ** Math.min(failures - 1, 30);
  const spread = 1 + policy.jitterRatio * (2 * random() - 1);
  return Math.min(policy.capMs, Math.round(Math.min(exponential, policy.capMs) * spread));
}

const BACKOFF_CAP_MS = 15 * 60_000;
const BACKOFF_BASE_CEILING_MS = 30 * 60_000;

/** A source polled this often or more gets the short cap after failures the provider did not ask for. */
export const SHORT_CAP_MAX_PERIOD_MS = 5 * 60_000;

/**
 * The short cap in periods. A time-out holds one of the recorder's three in-flight slots for up to 20 s (the
 * headers deadline); asked once every three minutes, the twelve minute feeds failing together hold about 1.3
 * slots, so the other sources keep more than one. Two periods would hold about 2, a slot short of starving them.
 */
export const SHORT_CAP_PERIODS = 3;

export interface BackoffContext {
  /** The provider answered 429 or sent `Retry-After` since the last success: it keeps the long cap. */
  readonly rateLimited?: boolean;
}

/**
 * The backoff of a source polled every `periodMs`: a daily source retries within the hour, not a day later; a
 * source polled every five minutes or less is asked again after at most three periods, so an outage of a few
 * minutes costs about the outage, unless the provider asked us to slow down.
 */
export function backoffForPeriod(periodMs: number, context: BackoffContext = {}): BackoffPolicy {
  const shortCap = !context.rateLimited && periodMs <= SHORT_CAP_MAX_PERIOD_MS;
  return {
    baseMs: Math.min(periodMs, BACKOFF_BASE_CEILING_MS),
    capMs: shortCap
      ? Math.min(BACKOFF_CAP_MS, SHORT_CAP_PERIODS * periodMs)
      : Math.max(BACKOFF_CAP_MS, periodMs),
    jitterRatio: 0.2,
  };
}

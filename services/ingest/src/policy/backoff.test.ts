import { describe, expect, it } from "vitest";
import { hazardSources } from "../hazards/sources.ts";
import { dbApiSources, recorderSources, type SourceDefinition } from "../sources.ts";
import { type BackoffPolicy, backoffForPeriod, type Random, SHORT_CAP_PERIODS } from "./backoff.ts";
import { nextAttemptAt } from "./schedule.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const at = (iso: string) => Date.parse(iso);

/** The policy before WP-12.1d: base the period (at most 30 minutes), cap 15 minutes or the period. */
const before = (periodMs: number): BackoffPolicy => ({
  baseMs: Math.min(periodMs, 30 * MINUTE),
  capMs: Math.max(15 * MINUTE, periodMs),
  jitterRatio: 0.2,
});
const after = (periodMs: number, rateLimited: boolean) =>
  backoffForPeriod(periodMs, { rateLimited });

const allSources = (): SourceDefinition[] => [
  ...recorderSources({ otdChApiKey: "k", sncbApiKey: "k" }),
  ...dbApiSources({ dbCredentials: { clientId: "id", apiKey: "key" } }),
  ...hazardSources(),
];

describe("backoffForPeriod", () => {
  it("caps a source polled every five minutes or less at three periods", () => {
    expect(backoffForPeriod(MINUTE)).toEqual({
      baseMs: MINUTE,
      capMs: 3 * MINUTE,
      jitterRatio: 0.2,
    });
    expect(backoffForPeriod(3 * MINUTE).capMs).toBe(9 * MINUTE);
    expect(backoffForPeriod(5 * MINUTE).capMs).toBe(15 * MINUTE);
    expect(SHORT_CAP_PERIODS).toBe(3);
  });

  it("keeps the long cap after a 429 or a Retry-After, and for sources polled less often", () => {
    for (const periodMs of [MINUTE, 3 * MINUTE, 5 * MINUTE]) {
      expect(after(periodMs, true)).toEqual(before(periodMs));
    }
    for (const periodMs of [10 * MINUTE, 15 * MINUTE, HOUR, 6 * HOUR, 24 * HOUR]) {
      expect(after(periodMs, false)).toEqual(before(periodMs));
      expect(after(periodMs, true)).toEqual(before(periodMs));
    }
  });

  it("changes nothing for the hourly, daily and hazard sources, only for those polled every 3 minutes or faster", () => {
    const changed = allSources().filter(
      (source) =>
        JSON.stringify(after(source.periodMs, false)) !== JSON.stringify(before(source.periodMs)),
    );
    expect(changed.every((source) => source.periodMs < 5 * MINUTE)).toBe(true);
    expect(
      changed.some((source) => hazardSources().some((hazard) => hazard.id === source.id)),
    ).toBe(false);
    const minuteFeeds = recorderSources({ otdChApiKey: "k", sncbApiKey: "k" }).filter(
      (source) => source.periodMs === MINUTE,
    );
    expect(minuteFeeds).toHaveLength(12);
    expect(minuteFeeds.every((source) => source.headersTimeoutMs === 20 * SECOND)).toBe(true);
  });
});

interface Attempt {
  readonly startedAt: number;
  readonly ok: boolean;
}

interface ReplayInput {
  readonly source: SourceDefinition;
  readonly firstAttemptAt: number;
  readonly until: number;
  readonly answer: (startedAt: number) => {
    readonly ok: boolean;
    readonly ms: number;
    readonly status: number | null;
    readonly retryAfterMs: number | null;
  };
  readonly policy: (periodMs: number, rateLimited: boolean) => BackoffPolicy;
  readonly random: Random;
}

/**
 * `SourceRunner`'s schedule after each attempt: `nextAttemptAt` from the attempt's end, with the failure count,
 * the `Retry-After` of the last answer and the rate-limit flag (a 429 or a `Retry-After` since the last success),
 * the gate admitting at once.
 */
function replay(input: ReplayInput): Attempt[] {
  const attempts: Attempt[] = [];
  let failures = 0;
  let rateLimited = false;
  let startedAt = input.firstAttemptAt;
  while (startedAt < input.until) {
    const answer = input.answer(startedAt);
    attempts.push({ startedAt, ok: answer.ok });
    if (answer.ok) {
      failures = 0;
      rateLimited = false;
    } else {
      failures += 1;
      if (answer.status === 429 || answer.retryAfterMs !== null) rateLimited = true;
    }
    const { periodMs, offsetMs, jitterMs } = input.source;
    startedAt = nextAttemptAt({
      now: startedAt + answer.ms,
      periodMs,
      offsetMs: offsetMs % periodMs,
      jitterMs,
      failures,
      retryAfterMs: answer.ok ? null : answer.retryAfterMs,
      backoff: input.policy(periodMs, rateLimited),
      random: input.random,
    });
  }
  return attempts;
}

/** Draws in the order `nextAttemptAt` takes them: the backoff's spread, then the slot's jitter. */
function draws(values: readonly number[]): Random {
  let index = 0;
  return () => {
    const value = values[index % values.length] ?? 0.5;
    index += 1;
    return value;
  };
}

describe("the Polish feed's outage of 2026-11-13 replayed (pl-pkpic-gtfs-rt, recordings 02.jsonl)", () => {
  const source = recorderSources({ otdChApiKey: null, sncbApiKey: null }).find(
    (candidate) => candidate.id === "pl-pkpic-gtfs-rt",
  );
  if (!source) throw new Error("pl-pkpic-gtfs-rt is not a recorder source");
  const lastSuccess = at("2026-11-13T02:30:42.028Z");
  const hostBack = at("2026-11-13T02:41:02.918Z");
  const answer = (startedAt: number) =>
    startedAt < hostBack
      ? { ok: false, ms: source.headersTimeoutMs, status: null, retryAfterMs: null }
      : { ok: true, ms: 300, status: 200, retryAfterMs: null };
  const recordedJitter = [1_468, 2_306, 2_913, 1_943].map((ms) => (ms + 0.5) / source.jitterMs);
  const recordedDraws = () => draws(recordedJitter.flatMap((jitter) => [0.2, jitter]));
  const run = (policy: ReplayInput["policy"], random: Random) =>
    replay({
      source,
      firstAttemptAt: at("2026-11-13T02:31:41.091Z"),
      until: at("2026-11-13T03:10:00Z"),
      answer,
      policy,
      random,
    });
  const firstSuccess = (attempts: readonly Attempt[]) =>
    attempts.find((attempt) => attempt.ok)?.startedAt ?? Number.POSITIVE_INFINITY;
  const iso = (attempts: readonly Attempt[]) =>
    attempts.map((attempt) => new Date(attempt.startedAt).toISOString().slice(11, 19));

  it("reproduces the recorded attempts with the old policy: four time-outs, the next fetch at 02:48:41, an 18-minute gap", () => {
    const attempts = run((periodMs) => before(periodMs), recordedDraws());
    expect(iso(attempts).slice(0, 5)).toEqual([
      "02:31:41",
      "02:33:41",
      "02:36:42",
      "02:40:42",
      "02:48:41",
    ]);
    expect(firstSuccess(attempts) - lastSuccess).toBeGreaterThan(17 * MINUTE + 59 * SECOND);
  });

  it("closes the gap at 02:44:41 with the new policy and the same draws: 14 minutes, about the outage of 10.3", () => {
    const attempts = run(after, recordedDraws());
    expect(iso(attempts).slice(0, 5)).toEqual([
      "02:31:41",
      "02:33:41",
      "02:36:42",
      "02:40:42",
      "02:44:41",
    ]);
    const gap = firstSuccess(attempts) - lastSuccess;
    expect(gap).toBeLessThan(14 * MINUTE);
    expect(hostBack - lastSuccess).toBeGreaterThan(10 * MINUTE);
  });

  it("asks again within three periods and one slot of the host's return whatever the draws, where the old policy waited 7.6 minutes", () => {
    for (const value of [0, 0.25, 0.5, 0.75, 0.999]) {
      const random = () => value;
      const late = firstSuccess(run(after, random)) - hostBack;
      expect(late, `draw ${value}`).toBeLessThanOrEqual(SHORT_CAP_PERIODS * MINUTE + MINUTE);
    }
    const oldLate = firstSuccess(run((periodMs) => before(periodMs), recordedDraws())) - hostBack;
    expect(oldLate).toBeGreaterThan(7 * MINUTE);
  });
});

describe("a host answering 429 is not asked more often than before", () => {
  const minuteFeed: SourceDefinition = {
    ...(recorderSources({ otdChApiKey: null, sncbApiKey: null })[0] as SourceDefinition),
    periodMs: MINUTE,
    offsetMs: 40 * SECOND,
    jitterMs: 3 * SECOND,
  };
  const start = at("2026-11-13T02:00:41Z");
  const until = start + 6 * HOUR;
  const limited = (retryAfterMs: number | null) => () => ({
    ok: false,
    ms: 80,
    status: 429,
    retryAfterMs,
  });

  it("keeps every attempt time of the old policy, with or without Retry-After", () => {
    for (const retryAfterMs of [null, 30 * SECOND, 20 * MINUTE]) {
      for (const value of [0, 0.5, 0.999]) {
        const common = {
          source: minuteFeed,
          firstAttemptAt: start,
          until,
          answer: limited(retryAfterMs),
          random: () => value,
        };
        const now = replay({ ...common, policy: after });
        const then = replay({ ...common, policy: (periodMs) => before(periodMs) });
        expect(now, `Retry-After ${retryAfterMs}, draw ${value}`).toEqual(then);
      }
    }
  });

  it("goes back to the long cap from the first 429 after a run of time-outs", () => {
    const answer = (startedAt: number) =>
      startedAt < start + 10 * MINUTE
        ? { ok: false, ms: 20 * SECOND, status: null, retryAfterMs: null }
        : { ok: false, ms: 80, status: 429, retryAfterMs: null };
    const attempts = replay({
      source: minuteFeed,
      firstAttemptAt: start,
      until,
      answer,
      policy: after,
      random: () => 0.5,
    });
    const limitedFrom = attempts.findIndex((attempt) => attempt.startedAt >= start + 10 * MINUTE);
    const spacing = attempts
      .slice(limitedFrom + 1)
      .map((attempt, index) => attempt.startedAt - (attempts[limitedFrom + index]?.startedAt ?? 0));
    expect(spacing.length).toBeGreaterThan(10);
    expect(Math.min(...spacing.slice(1))).toBeGreaterThanOrEqual(15 * MINUTE);
  });
});

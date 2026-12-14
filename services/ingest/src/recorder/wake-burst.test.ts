import { describe, expect, it } from "vitest";
import { WALL_CLOCK_STEP_MS } from "../clock.ts";
import { PROVIDER_LIMITS } from "../sources.ts";
import {
  DARK_WAKE_PATTERN,
  darkWakesFrom,
  PATTERN_SLEEP_MS,
  type SimulatedRequest,
  simulateWake,
  type WakeOutcome,
} from "../testing/wake-simulation.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const SLEEP_START = Date.parse("2030-03-04T08:00:00Z");
const SLEEP = { sleepFrom: SLEEP_START, sleepMs: PATTERN_SLEEP_MS, beforeMs: 2 * HOUR };
const DARK_WAKES = darkWakesFrom(SLEEP_START);

function maxInRollingMinute(times: readonly number[]): number {
  const sorted = [...times].sort((a, b) => a - b);
  let best = 0;
  let first = 0;
  for (const [last, time] of sorted.entries()) {
    while (time - (sorted[first] ?? time) >= MINUTE) first += 1;
    best = Math.max(best, last - first + 1);
  }
  return best;
}

/** Per source, its first regular poll that started at or after the wake. */
function firstPollsAfterWake(outcome: WakeOutcome): Map<string, SimulatedRequest> {
  const first = new Map<string, SimulatedRequest>();
  for (const request of outcome.requests) {
    if (request.startedAt < outcome.wake || request.due === null) continue;
    if (!first.has(request.source)) first.set(request.source, request);
  }
  return first;
}

function dueDuringTheSleep(outcome: WakeOutcome): SimulatedRequest[] {
  return [...firstPollsAfterWake(outcome).values()].filter(
    (request) => request.due !== null && request.due < outcome.wake,
  );
}

function worstWait(
  outcome: WakeOutcome,
  pick: (request: SimulatedRequest) => boolean,
  fromMs = 0,
  toMs = Number.POSITIVE_INFINITY,
): number {
  const waits = outcome.requests
    .filter((request) => request.askedAt >= outcome.wake + fromMs && pick(request))
    .filter((request) => request.startedAt < outcome.wake + toMs)
    .map((request) => request.waitedMs);
  return Math.max(0, ...waits);
}

const isFullChanges = (request: SimulatedRequest) => request.sourceClass === "IRIS full changes";
const isTrainFeed = (request: SimulatedRequest) =>
  request.sourceClass === "minute feed" || request.sourceClass === "5-minute feed";

describe("the wake after a measured sleep of 4 h 19 min, moved to an invented day, all 236 sources on the real gate", () => {
  it("serves every source due during the sleep within a step of the wake, with no retry storm and the IRIS lane inside its bucket", async () => {
    const outcome = await simulateWake({ ...SLEEP, afterMs: 150 * MINUTE });
    expect(outcome.sources).toHaveLength(236);
    const due = dueDuringTheSleep(outcome);
    expect(due.length).toBeGreaterThan(100);
    for (const request of due) {
      expect(request.askedAt - outcome.wake, request.source).toBeLessThanOrEqual(
        WALL_CLOCK_STEP_MS,
      );
    }
    const trainFeeds = due.filter(isTrainFeed);
    expect(trainFeeds).toHaveLength(14);
    for (const request of trainFeeds) {
      expect(request.startedAt - outcome.wake, request.source).toBeLessThan(20 * SECOND);
    }
    expect(worstWait(outcome, isTrainFeed, 0, 30 * MINUTE)).toBeLessThan(5 * SECOND);
    const after = outcome.requests.filter((request) => request.startedAt >= outcome.wake);
    const before = outcome.requests.filter(
      (request) => request.startedAt >= SLEEP_START - HOUR && request.startedAt < SLEEP_START,
    );
    const busiestMinute = (requests: readonly SimulatedRequest[], provider: string) =>
      maxInRollingMinute(
        requests
          .filter((request) => request.provider === provider)
          .map(({ startedAt }) => startedAt),
      );
    for (const provider of new Set(outcome.sources.map((source) => source.provider))) {
      const sources = outcome.sources.filter((source) => source.provider === provider).length;
      expect(busiestMinute(after, provider), provider).toBeLessThanOrEqual(
        busiestMinute(before, provider) + Math.min(sources, 5),
      );
    }
    for (const source of outcome.sources.filter((candidate) => !candidate.sweep)) {
      const regular = after.filter(
        (request) =>
          request.source === source.id &&
          request.due !== null &&
          request.startedAt < outcome.wake + source.periodMs,
      );
      expect(regular.length, source.id).toBeLessThanOrEqual(2);
    }
    const iris = after.filter((request) => request.provider === "db-timetables");
    expect(maxInRollingMinute(iris.map((request) => request.startedAt))).toBeLessThanOrEqual(41);
    expect(outcome.maxHazardSlots).toBe(1);
    expect(outcome.planOwedAtWake).toBe(432);
    expect(outcome.planLost).toBe(0);
    expect(worstWait(outcome, isFullChanges)).toBeLessThan(240 * SECOND);
    expect(worstWait(outcome, isFullChanges, 15 * MINUTE)).toBeLessThan(5 * SECOND);
  }, 120_000);

  it("keeps the train feeds' waits at the wake with the hazard lane as without it, one hazard slot at most", async () => {
    const withHazards = await simulateWake({ ...SLEEP, afterMs: 30 * MINUTE });
    const without = await simulateWake({ ...SLEEP, afterMs: 30 * MINUTE, withoutHazards: true });
    expect(withHazards.maxHazardSlots).toBe(1);
    expect(without.maxHazardSlots).toBe(0);
    expect(worstWait(withHazards, isTrainFeed)).toBeLessThan(5 * SECOND);
    expect(worstWait(without, isTrainFeed)).toBeLessThan(5 * SECOND);
    const oneToken = PROVIDER_LIMITS["db-timetables"]?.refillEveryMs ?? 0;
    expect(worstWait(withHazards, isFullChanges)).toBeLessThanOrEqual(
      worstWait(without, isFullChanges) + oneToken,
    );
  }, 120_000);

  it("resumed many minutes late with one timer per wait, the code before", async () => {
    const outcome = await simulateWake({ ...SLEEP, afterMs: 70 * MINUTE, singleTimer: true });
    const late = dueDuringTheSleep(outcome).map((request) => request.askedAt - outcome.wake);
    expect(Math.max(...late)).toBeGreaterThan(20 * MINUTE);
    expect(late.filter((ms) => ms > WALL_CLOCK_STEP_MS).length).toBeGreaterThan(100);
  }, 120_000);

  it("lives through sixteen dark wakes in the shape measured during that sleep: one request a source in each, every slot free within a step of the wake", async () => {
    const outcome = await simulateWake({
      ...SLEEP,
      afterMs: 150 * MINUTE,
      darkWakes: DARK_WAKES,
    });
    expect(DARK_WAKE_PATTERN).toHaveLength(16);
    const regular = outcome.requests.filter((request) => request.due !== null);
    let duringDarkWakes = 0;
    for (const dark of DARK_WAKES) {
      const here = regular.filter(
        (request) => request.startedAt >= dark.at && request.startedAt <= dark.at + dark.ms,
      );
      duringDarkWakes += here.length;
      const perSource = new Map<string, number>();
      for (const request of here)
        perSource.set(request.source, (perSource.get(request.source) ?? 0) + 1);
      expect(
        Math.max(0, ...perSource.values()),
        new Date(dark.at).toISOString(),
      ).toBeLessThanOrEqual(1);
    }
    expect(duringDarkWakes).toBeGreaterThan(0);
    const crossing = outcome.requests.filter(
      (request) =>
        request.startedAt < outcome.wake &&
        (request.endedAt === null || request.endedAt > outcome.wake),
    );
    for (const request of crossing) {
      expect(
        (request.endedAt ?? Number.POSITIVE_INFINITY) - outcome.wake,
        request.source,
      ).toBeLessThanOrEqual(WALL_CLOCK_STEP_MS);
    }
    expect(worstWait(outcome, isFullChanges)).toBeLessThan(240 * SECOND);
    expect(worstWait(outcome, isTrainFeed, 0, 30 * MINUTE)).toBeLessThan(5 * SECOND);
    const iris = outcome.requests.filter(
      (request) => request.provider === "db-timetables" && request.startedAt >= outcome.wake,
    );
    expect(maxInRollingMinute(iris.map((request) => request.startedAt))).toBeLessThanOrEqual(41);
    expect(outcome.maxHazardSlots).toBe(1);
    expect(outcome.planLost).toBe(0);
  }, 120_000);
});

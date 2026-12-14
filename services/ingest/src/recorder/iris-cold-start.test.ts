import { describe, expect, it } from "vitest";
import { WALL_CLOCK_STEP_MS } from "../clock.ts";
import { irisTimeToIso } from "../db-apis/berlin-time.ts";
import {
  type CatchUpAnswer,
  CatchUpPacer,
  type CatchUpPacing,
  type CatchUpRun,
  catchUpAnswer,
  catchUpPlans,
  IRIS_CATCH_UP_PACING,
  IRIS_PLAN_SERVED_HOURS_BACK,
  owedPlanHours,
  PLAN_CATCH_UP_PROVENANCE,
} from "../db-apis/plan-catch-up.ts";
import { backoffForPeriod } from "../policy/backoff.ts";
import { nextAttemptAt, slotAfter } from "../policy/schedule.ts";
import { dbApiSources, PROVIDER_LIMITS, type SourceDefinition } from "../sources.ts";
import type { FetchRecord } from "../storage/sidecar.ts";
import { VirtualClock } from "../testing/virtual-clock.ts";
import { ProviderGate } from "./provider-gate.ts";
import { Semaphore } from "./semaphore.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const IRIS_ANSWER_MS = 53;
const INVENTED_KEY = "0123456789abcdef0123456789abcdef";
const AHEAD = 3 * HOUR;

interface Sent {
  readonly source: string;
  readonly url: string;
  readonly at: number;
  readonly catchUp: boolean;
  /** From asking the gate to the request starting. */
  readonly waitedMs: number;
}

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

/** A seeded generator, so a scenario draws the same jitter on every run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** DB drops a plan hour in the first minutes of the hour that begins 14 hours after it (probed on 2026-11-13). */
const PLAN_SERVED_MS = 14 * HOUR;
const PLAN_PATH = /\/plan\/\d{7}\/(\d{6})\/(\d{2})$/;

function planHourOf(url: string): number | null {
  const match = PLAN_PATH.exec(url);
  const iso = match ? irisTimeToIso(`${match[1]}${match[2]}00`) : null;
  return iso ? Date.parse(iso) : null;
}

/** What a plan source's regular polls stored in the 18 hours before `stoppedAt`. */
function storedBefore(source: SourceDefinition, stoppedAt: number): FetchRecord[] {
  const before: FetchRecord[] = [];
  for (let slot = stoppedAt - 18 * HOUR; slot < stoppedAt; slot += HOUR) {
    const at = Math.floor(slot / HOUR) * HOUR + source.offsetMs;
    if (at < stoppedAt) before.push(answerRecord(source.id, source.urlAt?.(at) ?? "", at));
  }
  return before;
}

function catchUpMode(mode: LaneScenario["catchUp"]) {
  const paced = mode !== "start-only" && mode !== "none";
  return {
    paced,
    leavesLatePollsToTheCatchUp: paced && mode !== "main",
    catchUp:
      mode === "paced"
        ? catchUpPlans
        : mode === "paced-ending-at-young-404"
          ? catchUpPlansEndingAtYoung404
          : catchUpPlansNewestFirst,
  };
}

/**
 * Whether DB serves what `url` asks at `at`: a full change always, a plan hour for `windowMs` after it began (14
 * hours as probed at one station).
 */
function servedAt(source: SourceDefinition, url: string, at: number, windowMs = PLAN_SERVED_MS) {
  const hour = source.urlAt ? planHourOf(url) : null;
  return hour === null || at < hour + windowMs;
}

/**
 * The catch-up turn before a 404 for an hour younger than 12 hours went on to the next hour: any answer but a
 * timetable or a 404 for an hour 12 hours old or more ended the source's turn.
 */
async function catchUpPlansEndingAtYoung404(run: CatchUpRun): Promise<number> {
  let sent = 0;
  for (const item of run.owed) {
    if (run.signal.aborted || run.held()) break;
    const grant = await run.pacer.turn(run.clock, -item.hour, run.until, run.signal);
    if (!grant) break;
    let waitedMs = Number.POSITIVE_INFINITY;
    let answer: CatchUpAnswer["answer"] = "failed";
    try {
      ({ waitedMs, answer } = await run.fetch(item.url));
      sent += 1;
    } finally {
      grant.done(waitedMs);
    }
    if (answer !== "served" && answer !== "not-available") break;
  }
  return sent;
}

function answerRecord(source: string, url: string, at: number, served = true): FetchRecord {
  const iso = new Date(at).toISOString();
  return {
    v: 1,
    type: "fetch",
    source,
    run: "0199f000-0000-7000-8000-000000000000",
    writer: "live",
    url,
    method: "GET",
    startedAt: iso,
    observedAt: iso,
    durationMs: IRIS_ANSWER_MS,
    outcome: served ? "stored" : "http-error",
    status: served ? 200 : 404,
    headers: {},
  };
}

/**
 * The catch-up before it asked the oldest hour first, kept to measure what it lost: the newest hour first, within a source and in
 * the pacer, and any answer but a timetable, a 404 included, ends the source's turn.
 */
async function catchUpPlansNewestFirst(run: CatchUpRun): Promise<number> {
  let sent = 0;
  for (const item of [...run.owed].sort((a, b) => b.hour - a.hour)) {
    if (run.signal.aborted || run.held()) break;
    const grant = await run.pacer.turn(run.clock, item.hour, run.until, run.signal);
    if (!grant) break;
    let waitedMs = Number.POSITIVE_INFINITY;
    let answer: CatchUpAnswer["answer"] = "failed";
    try {
      ({ waitedMs, answer } = await run.fetch(item.url));
      sent += 1;
    } finally {
      grant.done(waitedMs);
    }
    if (answer !== "served") break;
  }
  return sent;
}

interface LaneScenario {
  /** The instant the run starts: a start, or the wake after a sleep. */
  readonly start: number;
  readonly runMs: number;
  /** When the sources last polled before `start` (a sleep or a restart began), or null for a first start. */
  readonly stoppedAt: number | null;
  /**
   * `paced`: the plan sources catch up after each regular poll, the hour that leaves DB's window soonest first,
   * and a plan poll that fell due during a sleep is left to the catch-up;
   * `paced-newest-first`: the same with the newest hour asked first; `main`: the code before both changes, that
   * order and the late plan poll asked at the wake; `start-only`: the code before the paced catch-up, a start
   * without a plan in the last hour asking the current hour and the two after it before its first poll; `none`:
   * that code after a sleep, which asks nothing.
   */
  readonly catchUp:
    | "paced"
    | "paced-newest-first"
    | "paced-ending-at-young-404"
    | "main"
    | "start-only"
    | "none";
  readonly pacing?: CatchUpPacing;
  readonly seed?: number;
  /**
   * One station whose window is shorter than DB's usual 14 hours, new to the cover (no records before the stop),
   * so it owes every hour of the last 13 at the start.
   */
  readonly shortWindow?: { readonly source: string; readonly ms: number };
}

interface LaneRun {
  readonly sent: readonly Sent[];
  /** Per plan source, the hours DB still serves at the end of the run that hold no stored answer. */
  readonly missingAtEnd: number;
  readonly owedAtStart: number;
  /** Of the hours owed at the start, those that left DB's window or the run without a stored answer. */
  readonly lostOfOwedAtStart: number;
  /** Of the hours owed at the start that DB still served then, those never stored. */
  readonly lostServableAtStart: number;
}

/**
 * The IRIS lane of the recorder through the real gate, buckets and catch-up code on a virtual clock, each answer
 * taking IRIS's measured mean of 53 ms, every source with `SourceRunner`'s loop: wait for the due time, the
 * regular poll, the next slot with the source's jitter (2 s) from `nextAttemptAt`, then for a plan source
 * `catchUpPlans` with what `owedPlanHours` reads from the records stored so far, until the next slot. Before
 * `stoppedAt` every plan source stored what its regular polls asked; a source due during the stop fires at
 * `start`, as a wait that follows the wall clock does after a sleep, and the first wait of each source spanned the
 * stop (the real runner sees it as wall time passing beyond monotonic time). DB answers 404 for a plan hour asked 14 hours or more
 * after it began.
 */
async function lane(scenario: LaneScenario): Promise<LaneRun> {
  const clock = new VirtualClock(scenario.start);
  const random = seeded(scenario.seed ?? 7);
  const gate = new ProviderGate({ clock, limits: PROVIDER_LIMITS, inFlight: new Semaphore(3) });
  const pacer = new CatchUpPacer(scenario.pacing ?? IRIS_CATCH_UP_PACING);
  const controller = new AbortController();
  const signal = controller.signal;
  void clock.sleep(scenario.runMs).then(() => controller.abort());
  const iris = dbApiSources({
    dbCredentials: { clientId: INVENTED_KEY, apiKey: INVENTED_KEY },
  }).filter((source) => source.provider === "db-timetables");
  const records = new Map<string, FetchRecord[]>();
  const planUrl = (source: SourceDefinition) => (hour: number) =>
    source.urlAt?.(hour - AHEAD) ?? "";
  const stoppedAt = scenario.stoppedAt;
  const windowOf = (source: SourceDefinition) =>
    scenario.shortWindow?.source === source.id ? scenario.shortWindow.ms : PLAN_SERVED_MS;
  for (const source of iris.filter((candidate) => candidate.urlAt)) {
    if (stoppedAt !== null && scenario.shortWindow?.source !== source.id) {
      records.set(source.id, storedBefore(source, stoppedAt));
    }
  }
  const owedNow = (source: SourceDefinition) =>
    owedPlanHours({
      records: records.get(source.id) ?? [],
      now: clock.now(),
      offsetMs: source.offsetMs,
      planUrl: planUrl(source),
    });
  const owedAtStartItems = iris
    .filter((source) => source.urlAt)
    .flatMap((source) =>
      owedNow(source).map((item) => ({
        ...item,
        key: `${source.id} ${item.url}`,
        windowMs: windowOf(source),
      })),
    );
  const owedAtStartKeys = owedAtStartItems.map((item) => item.key);
  const servableAtStartKeys = owedAtStartItems
    .filter((item) => scenario.start < item.hour + item.windowMs)
    .map((item) => item.key);
  const sent: Sent[] = [];
  const request = async (
    source: SourceDefinition,
    url: string,
    catchUp: boolean,
  ): Promise<CatchUpAnswer> => {
    const asked = clock.now();
    let waitedMs = Number.POSITIVE_INFINITY;
    let answer: CatchUpAnswer["answer"] = "failed";
    await gate.run(source.provider, signal, async () => {
      waitedMs = clock.now() - asked;
      const served = servedAt(source, url, clock.now(), windowOf(source));
      const answered: FetchRecord = {
        ...answerRecord(source.id, url, clock.now(), served),
        ...(catchUp ? { provenance: PLAN_CATCH_UP_PROVENANCE } : {}),
      };
      answer = catchUpAnswer(answered);
      sent.push({ source: source.id, url, at: clock.now(), catchUp, waitedMs });
      await clock.sleep(IRIS_ANSWER_MS, signal);
      if (source.urlAt) {
        records.set(source.id, [...(records.get(source.id) ?? []), answered]);
      }
    });
    return { waitedMs, answer };
  };
  const nextDue = (source: SourceDefinition) =>
    nextAttemptAt({
      now: clock.now(),
      periodMs: source.periodMs,
      offsetMs: source.offsetMs,
      jitterMs: source.jitterMs,
      failures: 0,
      retryAfterMs: null,
      backoff: backoffForPeriod(source.periodMs),
      random,
    });
  const firstDue = (source: SourceDefinition) =>
    stoppedAt === null
      ? scenario.start + Math.floor(random() * Math.min(5_000, source.periodMs))
      : slotAfter(stoppedAt, source.periodMs, source.offsetMs);
  const startOnly = (source: SourceDefinition) =>
    scenario.catchUp === "start-only" && source.urlAt && stoppedAt === null
      ? [0, 1, 2].map((hours) => source.urlAt?.(scenario.start + hours * HOUR - AHEAD) ?? "")
      : [];
  const { paced, leavesLatePollsToTheCatchUp, catchUp } = catchUpMode(scenario.catchUp);
  const catchUpUntil = (source: SourceDefinition, due: number) =>
    paced && source.urlAt
      ? catchUp({
          owed: owedNow(source),
          pacer,
          clock,
          until: due,
          signal,
          held: () => false,
          fetch: (url) => request(source, url, true),
        })
      : Promise.resolve(0);
  const sleptThrough = (source: SourceDefinition, first: boolean) =>
    leavesLatePollsToTheCatchUp &&
    source.urlAt !== undefined &&
    first &&
    stoppedAt !== null &&
    scenario.start - stoppedAt > 2 * WALL_CLOCK_STEP_MS;
  const runners = iris.map(async (source) => {
    let due = firstDue(source);
    let startOwed = startOnly(source);
    let first = true;
    while (!signal.aborted) {
      await clock.sleep(due - clock.now(), signal);
      if (signal.aborted) break;
      const slept = sleptThrough(source, first);
      first = false;
      if (!slept) {
        for (const url of startOwed) await request(source, url, true);
        startOwed = [];
        await request(source, source.urlAt?.(clock.now()) ?? source.url ?? "", false);
      }
      due = nextDue(source);
      await catchUpUntil(source, due);
    }
  });
  await clock.runUntil(scenario.start + scenario.runMs + MINUTE);
  await Promise.all(runners);
  const end = scenario.start + scenario.runMs;
  const missingAtEnd = iris
    .filter((source) => source.urlAt)
    .reduce(
      (sum, source) =>
        sum +
        owedPlanHours({
          records: records.get(source.id) ?? [],
          now: end,
          offsetMs: source.offsetMs,
          planUrl: planUrl(source),
        }).length,
      0,
    );
  return {
    sent,
    missingAtEnd,
    owedAtStart: owedAtStartKeys.length,
    lostOfOwedAtStart: unstored(records, owedAtStartKeys),
    lostServableAtStart: unstored(records, servableAtStartKeys),
  };
}

/** How many of `keys` (`<source> <url>`) hold no stored answer in `records`. */
function unstored(records: ReadonlyMap<string, readonly FetchRecord[]>, keys: readonly string[]) {
  const stored = new Set(
    [...records].flatMap(([id, list]) =>
      list.filter((record) => record.outcome === "stored").map((record) => `${id} ${record.url}`),
    ),
  );
  return keys.filter((key) => !stored.has(key)).length;
}

interface Drain {
  readonly requests: number;
  readonly maxPerMinute: number;
  readonly catchUps: number;
  readonly lastCatchUpMs: number;
  readonly maxGapMs: number;
  /** From the start to the last full change that came more than 3 minutes and 5 s after the one before. */
  readonly onTimeFromMs: number;
  readonly worstChangeWaitMs: number;
  readonly worstChangeWaitAfterMs: (fromMs: number) => number;
  readonly fewestFullChanges: number;
}

function drain(run: LaneRun, start: number): Drain {
  const last = new Map<string, number>();
  const counts = new Map<string, number>();
  let maxGapMs = 0;
  let onTimeFromMs = 0;
  const changes = run.sent.filter((request) => request.source.startsWith("db-iris-fchg-"));
  for (const request of changes) {
    counts.set(request.source, (counts.get(request.source) ?? 0) + 1);
    const before = last.get(request.source);
    if (before !== undefined) {
      maxGapMs = Math.max(maxGapMs, request.at - before);
      if (request.at - before > 3 * MINUTE + 5_000) onTimeFromMs = request.at - start;
    }
    last.set(request.source, request.at);
  }
  const catchUps = run.sent.filter((request) => request.catchUp);
  const worstAfter = (fromMs: number) =>
    Math.max(
      0,
      ...changes.filter(({ at }) => at - start >= fromMs).map(({ waitedMs }) => waitedMs),
    );
  return {
    requests: run.sent.length,
    maxPerMinute: maxInRollingMinute(run.sent.map(({ at }) => at)),
    catchUps: catchUps.length,
    lastCatchUpMs: Math.max(0, ...catchUps.map(({ at }) => at - start)),
    maxGapMs,
    onTimeFromMs,
    worstChangeWaitMs: worstAfter(0),
    worstChangeWaitAfterMs: worstAfter,
    fewestFullChanges: Math.min(...counts.values()),
  };
}

const SLEEP_FROM = Date.parse("2026-11-12T08:05:00Z");
const WAKE = SLEEP_FROM + 7 * HOUR;

const ONE_TOKEN = PROVIDER_LIMITS["db-timetables"]?.refillEveryMs ?? 0;

/** No station's full changes worse off than on main: the worst wait, the widest gap, the fewest polls. */
function expectNoFullChangeWorseOff(now: Drain, main: Drain): void {
  expect(now.worstChangeWaitMs).toBeLessThanOrEqual(main.worstChangeWaitMs);
  expect(now.maxGapMs).toBeLessThanOrEqual(main.maxGapMs);
  expect(now.fewestFullChanges).toBeGreaterThanOrEqual(main.fewestFullChanges);
  const settled = 30 * MINUTE;
  expect(now.worstChangeWaitAfterMs(settled)).toBeLessThanOrEqual(
    main.worstChangeWaitAfterMs(settled) + ONE_TOKEN,
  );
}

describe("the 100-EVA IRIS lane after a sleep of seven hours", () => {
  it("stores every plan hour DB still serves within the bucket, the oldest first, and no full change is worse off than on main", async () => {
    const runMs = 5 * HOUR;
    const sleep = { start: WAKE, runMs, stoppedAt: SLEEP_FROM };
    const withCatchUp = await lane({ ...sleep, catchUp: "paced" });
    const onMain = await lane({ ...sleep, catchUp: "main" });
    const without = await lane({ ...sleep, catchUp: "none" });
    const now = drain(withCatchUp, WAKE);
    const main = drain(onMain, WAKE);
    const before = drain(without, WAKE);
    expect(withCatchUp.owedAtStart).toBe(709);
    expect(now.catchUps).toBe(709);
    expect(main.catchUps).toBe(700);
    expect(withCatchUp.missingAtEnd).toBe(0);
    expect(withCatchUp.lostOfOwedAtStart).toBe(0);
    expect(without.missingAtEnd).toBe(700);
    expect(now.lastCatchUpMs).toBeLessThan(3.5 * HOUR);
    expect(now.maxPerMinute).toBeLessThanOrEqual(41);
    expect(before.worstChangeWaitMs).toBeGreaterThan(3 * MINUTE);
    expect(now.worstChangeWaitMs).toBeLessThan(2.5 * MINUTE);
    expect(now.maxGapMs).toBeLessThan(3 * MINUTE + 5_000);
    expectNoFullChangeWorseOff(now, main);
    expect(now.fewestFullChanges).toBeGreaterThanOrEqual(before.fewestFullChanges);
    const catchUpsOf = (hour: string) =>
      withCatchUp.sent
        .filter((request) => request.catchUp && request.url.endsWith(hour))
        .map((request) => request.at);
    const newest = catchUpsOf("/261112/18");
    const oldest = catchUpsOf("/261112/12");
    expect(newest).toHaveLength(100);
    expect(oldest).toHaveLength(100);
    expect(Math.max(...oldest)).toBeLessThan(Math.min(...newest));
  }, 120_000);
});

describe("the 100-EVA IRIS lane after a long sleep", () => {
  const SLEEP_START = Date.parse("2026-11-06T21:17:40Z");
  const sleepOf = (hours: number) => ({
    start: SLEEP_START + hours * HOUR,
    runMs: 9 * HOUR,
    stoppedAt: SLEEP_START,
  });

  it("stores every hour owed at the wake after ten hours, as the old order also did, and no full change is worse off than on main", async () => {
    const sleep = sleepOf(10);
    const withCatchUp = await lane({ ...sleep, catchUp: "paced" });
    const newestFirst = await lane({ ...sleep, catchUp: "paced-newest-first" });
    const onMain = await lane({ ...sleep, catchUp: "main" });
    expect(withCatchUp.owedAtStart).toBe(1_030);
    expect(withCatchUp.lostOfOwedAtStart).toBe(0);
    expect(newestFirst.lostOfOwedAtStart).toBe(0);
    expect(onMain.lostOfOwedAtStart).toBe(0);
    const now = drain(withCatchUp, sleep.start);
    expect(now.maxPerMinute).toBeLessThanOrEqual(41);
    expectNoFullChangeWorseOff(now, drain(onMain, sleep.start));
  }, 120_000);

  it("loses none of the hours owed at the wake after twelve or thirteen hours, where newest first lost 100 and 200", async () => {
    for (const [hours, lostBefore] of [
      [12, 100],
      [13, 200],
    ] as const) {
      const sleep = sleepOf(hours);
      const withCatchUp = await lane({ ...sleep, catchUp: "paced" });
      const newestFirst = await lane({ ...sleep, catchUp: "paced-newest-first" });
      const onMain = await lane({ ...sleep, catchUp: "main" });
      expect(withCatchUp.owedAtStart, `${hours} h`).toBe(1_030 + (hours - 10) * 100);
      expect(withCatchUp.lostOfOwedAtStart, `${hours} h`).toBe(0);
      expect(newestFirst.lostOfOwedAtStart, `${hours} h`).toBe(lostBefore);
      expect(onMain.lostOfOwedAtStart, `${hours} h`).toBe(lostBefore);
      const now = drain(withCatchUp, sleep.start);
      expect(now.maxPerMinute).toBeLessThanOrEqual(41);
      expectNoFullChangeWorseOff(now, drain(onMain, sleep.start));
    }
  }, 120_000);
});

describe("the 100-EVA IRIS lane at a start", () => {
  it("puts a first start's owed plans behind the full changes: at most 8.5 minutes apart, on time within 25, at least 17 an hour, and sooner than with three plans queued at once", async () => {
    const first = { start: WAKE, runMs: HOUR, stoppedAt: null };
    const paced = await lane({ ...first, catchUp: "paced" });
    const queued = await lane({ ...first, catchUp: "start-only" });
    const now = drain(paced, WAKE);
    const before = drain(queued, WAKE);
    expect(paced.owedAtStart).toBeGreaterThan(100 * (IRIS_PLAN_SERVED_HOURS_BACK + 1 + 2));
    expect(paced.owedAtStart).toBeLessThan(100 * (IRIS_PLAN_SERVED_HOURS_BACK + 1 + 3));
    expect(before.catchUps).toBe(300);
    expect(now.maxPerMinute).toBeLessThanOrEqual(41);
    expect(before.maxPerMinute).toBeLessThanOrEqual(41);
    expect(now.maxGapMs).toBeLessThan(8.5 * MINUTE);
    expect(now.onTimeFromMs).toBeLessThan(25 * MINUTE);
    expect(now.fewestFullChanges).toBeGreaterThanOrEqual(17);
    expect(now.maxGapMs).toBeLessThan(before.maxGapMs);
    expect(now.onTimeFromMs).toBeLessThan(before.onTimeFromMs);
    expect(now.worstChangeWaitMs).toBeLessThanOrEqual(before.worstChangeWaitMs);
    expect(now.fewestFullChanges).toBeGreaterThanOrEqual(before.fewestFullChanges);
  }, 120_000);

  it("owes a restart after five minutes only the plan hours whose poll fell in the gap", async () => {
    const stoppedAt = Date.parse("2026-11-13T06:00:00Z");
    const run = await lane({
      start: stoppedAt + 5 * MINUTE,
      runMs: HOUR,
      stoppedAt,
      catchUp: "paced",
    });
    const result = drain(run, stoppedAt + 5 * MINUTE);
    expect(run.owedAtStart).toBeLessThanOrEqual(10);
    expect(run.missingAtEnd).toBe(0);
    expect(result.maxPerMinute).toBeLessThanOrEqual(41);
  }, 120_000);
});

describe("the 100-EVA IRIS lane with a station whose plan window is ten hours", () => {
  it("stores every hour that station's DB window still holds: its two young 404s are tries, not the end of its turns", async () => {
    const sleep = {
      start: WAKE,
      runMs: 6 * HOUR,
      stoppedAt: SLEEP_FROM,
      shortWindow: { source: "db-iris-plan-8000105", ms: 10 * HOUR },
    };
    const withCatchUp = await lane({ ...sleep, catchUp: "paced" });
    const endingAtYoung404 = await lane({ ...sleep, catchUp: "paced-ending-at-young-404" });
    expect(withCatchUp.owedAtStart).toBe(718);
    expect(withCatchUp.lostServableAtStart).toBe(0);
    expect(endingAtYoung404.lostServableAtStart).toBeGreaterThan(5);
    const asked = (run: LaneRun) =>
      run.sent.filter((request) => request.source === "db-iris-plan-8000105" && request.catchUp);
    expect(asked(withCatchUp).length).toBeLessThan(asked(endingAtYoung404).length + 20);
    const now = drain(withCatchUp, WAKE);
    expect(now.maxPerMinute).toBeLessThanOrEqual(41);
    expectNoFullChangeWorseOff(now, drain(endingAtYoung404, WAKE));
  }, 120_000);
});

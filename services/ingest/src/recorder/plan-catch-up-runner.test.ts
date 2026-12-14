import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Clock, systemClock, wallClock } from "../clock.ts";
import { berlinPlanSlot } from "../db-apis/berlin-time.ts";
import { CatchUpPacer, PLAN_CATCH_UP_PROVENANCE, planCatchUp } from "../db-apis/plan-catch-up.ts";
import { silentLogger } from "../log.ts";
import { backoffForPeriod } from "../policy/backoff.ts";
import { nextAttemptAt } from "../policy/schedule.ts";
import type { SourceDefinition } from "../sources.ts";
import { formatStatus, recorderStatus, sourceStatus } from "../status.ts";
import { TMP_DIR } from "../storage/paths.ts";
import { listSidecars, readFetchRecords } from "../storage/reader.ts";
import { until } from "../testing/until.ts";
import { IndexSink } from "./index-sink.ts";
import { type RunnerContext, SourceRunner } from "./source-runner.ts";

const HOUR = 3_600_000;
const T = Date.parse("2026-11-13T05:10:00Z");
const H0 = Date.parse("2026-11-13T05:00:00Z");
const timetable = "<?xml version='1.0' encoding='UTF-8'?><timetable station='Frankfurt(Main)Hbf'/>";
const SOURCE = "db-iris-plan-8000105";
const slot = (hour: number) => {
  const local = berlinPlanSlot(hour);
  return `${local.date}/${local.hour}`;
};
const NOT_SERVED = new Set([-13].map((hours) => slot(H0 + hours * HOUR)));

let server: Server;
let base: string;
let root: string;
const created: SourceRunner[] = [];
const asked: string[] = [];
const gone = new Set<string>();
const failing = new Set<string>();
let onRequest: ((hour: string) => void) | null = null;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? "";
    const hour = path.replace("/plan/8000105/", "");
    asked.push(hour);
    onRequest?.(hour);
    if (NOT_SERVED.has(hour) || gone.has(hour)) {
      response.writeHead(404).end();
      return;
    }
    if (failing.has(hour)) {
      response.writeHead(500).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/xml" }).end(timetable);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-plan-catch-up-"));
  await mkdir(join(root, TMP_DIR), { recursive: true });
  asked.length = 0;
  gone.clear();
  failing.clear();
  onRequest = null;
});

afterEach(async () => {
  await Promise.all(created.splice(0).map((runner) => runner.close()));
  await rm(root, { recursive: true, force: true });
});

/** Real time, moved to start at `at`, so the hours the runner reasons about do not depend on when the test runs. */
function clockFrom(at: number): Clock {
  const realStart = Date.now();
  return { now: () => at + (Date.now() - realStart), sleep: systemClock.sleep };
}

function planSource(pacer: CatchUpPacer, periodMs: number): SourceDefinition {
  const planUrl = (hour: number) => `${base}/plan/8000105/${slot(hour)}`;
  return {
    id: SOURCE,
    kind: "http-document",
    url: `${base}/plan/8000105`,
    provider: "db-timetables",
    periodMs,
    offsetMs: 0,
    jitterMs: 0,
    segmentPeriod: "day",
    maxBytes: 1024 * 1024,
    headersTimeoutMs: 2_000,
    totalTimeoutMs: 4_000,
    contentType: "application/xml",
    documentRoot: "timetable",
    headers: {},
    secrets: [],
    redirectHosts: [],
    skipReason: null,
    metadata: {
      name: SOURCE,
      homepageUrl: base,
      licence: "CC-BY-4.0",
      licenceUrl: null,
      attribution: "test",
    },
    urlAt: (at) => planUrl(at + 3 * HOUR),
    catchUp: planCatchUp(0, planUrl, pacer),
  };
}

function runner(clock: Clock, signal: AbortSignal, periodMs = 2_000, draw = 0): SourceRunner {
  const gate: RunnerContext["gate"] = {
    run: async (_provider, _signal, task) => {
      await task();
      return { ran: true };
    },
    pause: () => undefined,
  };
  const subject = new SourceRunner(
    planSource(new CatchUpPacer({ spacingMs: 0, coolDownMs: 0, quietWaitMs: 1_600 }), periodMs),
    {
      root,
      userAgent: "gerlines/0.1.0 (+test@example.org)",
      clock,
      random: () => draw,
      logger: silentLogger,
      index: new IndexSink(null, silentLogger),
      gate,
      isPaused: () => false,
      seedDir: null,
      signal,
    },
    "0199f000-0000-7000-8000-000000000000",
  );
  created.push(subject);
  return subject;
}

const hoursOf = (relative: readonly number[]) => relative.map((hours) => slot(H0 + hours * HOUR));

describe("SourceRunner and the plan catch-up", () => {
  it("asks the hours its sidecars do not hold, oldest first, goes on after a 404, records it once and never asks it again, also after a restart", async () => {
    const before = runner(clockFrom(T - 2 * HOUR), new AbortController().signal);
    await before.init();
    for (const hours of [-1, -3, -12])
      await before.attempt(`${base}/plan/8000105/${slot(H0 + hours * HOUR)}`);
    asked.length = 0;

    const stop = new AbortController();
    const running = runner(clockFrom(T), stop.signal);
    await running.init();
    const loop = running.loop();
    const expected = hoursOf([3, 2, 1, 0, -2, -4, -5, -6, -7, -8, -9, -10, -11, -13]);
    await until(() => expected.every((hour) => asked.includes(hour)), "the owed hours");
    await until(
      () => asked.filter((hour) => hour === slot(H0 + 3 * HOUR)).length >= 4,
      "two more polls",
    );
    stop.abort();
    await loop;
    const catchUps = asked.filter((hour) => hour !== slot(H0 + 3 * HOUR));
    expect(catchUps).toEqual(hoursOf([-13, -11, -10, -9, -8, -7, -6, -5, -4, -2, 0, 1, 2]));

    const records = await readFetchRecords(root, await listSidecars(root, SOURCE));
    const notServed = records.filter((record) => record.status === 404).map((record) => record.url);
    expect(notServed.map((url) => url.slice(-9))).toEqual(hoursOf([-13]));

    asked.length = 0;
    const restarted = runner(clockFrom(T + 60_000), stop.signal);
    await restarted.init();
    const owed = await restarted.source.catchUp?.owed(root, SOURCE, T + 60_000);
    expect(owed).toEqual([]);
  }, 30_000);

  it("counts a 404 for an hour younger than 12 hours as a try and goes on, then asks that hour again, three times in all", async () => {
    gone.add(slot(H0 - 5 * HOUR));
    const stop = new AbortController();
    const running = runner(clockFrom(T), stop.signal);
    await running.init();
    const loop = running.loop();
    await until(
      () => asked.filter((hour) => hour === slot(H0 - 5 * HOUR)).length >= 3,
      "the third try of the young 404",
    );
    stop.abort();
    await loop;
    const catchUps = asked.filter((hour) => hour !== slot(H0 + 3 * HOUR));
    expect(catchUps).toEqual(
      hoursOf([-13, -12, -11, -10, -9, -8, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2, -5, -5]),
    );
    const status = await sourceStatus(root, running.source, T + 60_000, 1);
    expect(status.catchUp?.notAvailable).toBe(1);
    const owed = await running.source.catchUp?.owed(root, SOURCE, T + 60_000);
    expect(owed?.map((item) => slot(item.hour))).toEqual([]);
  }, 30_000);

  it("keeps catch-up 404s and a 500 out of the failures: the status stays ok, and a failing regular poll then backs off as after one failure", async () => {
    for (let hours = -13; hours <= -12; hours += 1) gone.add(slot(H0 + hours * HOUR));
    failing.add(slot(H0 - 11 * HOUR));
    const stop = new AbortController();
    const clock = clockFrom(T);
    const subject = runner(clock, stop.signal, HOUR, 0.5);
    await subject.init();
    const loop = subject.loop();
    await until(() => asked.includes(slot(H0 - 11 * HOUR)), "the catch-up up to the 500");
    await until(async () => {
      const records = await readFetchRecords(root, await listSidecars(root, SOURCE));
      return records.some(
        (record) => record.provenance === PLAN_CATCH_UP_PROVENANCE && record.status === 500,
      );
    }, "the 500's sidecar line");
    expect(asked).toEqual(hoursOf([3, -13, -12, -11]));

    const now = clock.now();
    const during = await sourceStatus(root, subject.source, now, 1);
    expect(during.condition).toBe("ok");
    expect(during.lastError).toBeNull();
    expect(during.catchUp).toEqual({
      owed: 14,
      newestOwed: "2026-11-13T07:00:00.000Z",
      oldestOwed: "2026-11-12T18:00:00.000Z",
      notAvailable: 2,
      newestNotAvailable: "2026-11-12T17:00:00.000Z",
    });

    const text = formatStatus(await recorderStatus(root, [subject.source], now, 1));
    expect(text).toContain(
      "  catch-up: 14 plan hours owed, newest 2026-11-13T07:00:00.000Z, oldest 2026-11-12T18:00:00.000Z; 2 found not available, newest 2026-11-12T17:00:00.000Z",
    );

    failing.add(slot(H0 + 3 * HOUR));
    await subject.attempt();
    const after = (failures: number) =>
      nextAttemptAt({
        now,
        periodMs: HOUR,
        offsetMs: 0,
        jitterMs: 0,
        failures,
        retryAfterMs: null,
        backoff: backoffForPeriod(HOUR),
        random: () => 0.5,
      });
    expect(after(1)).toBe(Date.parse("2026-11-13T06:00:00Z"));
    expect(after(2)).toBe(Date.parse("2026-11-13T06:30:00Z"));
    expect(subject.nextDue(now)).toBe(after(1));
    const failed = await sourceStatus(root, subject.source, clock.now(), 1);
    expect(failed.condition).toBe("failing");
    expect(failed.lastError?.status).toBe(500);
    stop.abort();
    await loop;
  }, 30_000);

  it("keeps a regular poll that is late without a sleep, as after a slow catch-up answer: wall and monotonic time moved together", async () => {
    let wall = T;
    let monotonic = 0;
    const scripted: Clock = {
      now: () => wall,
      monotonic: () => monotonic,
      sleep: async (ms, signal) => {
        if (signal?.aborted || !(ms > 0)) return;
        wall += ms;
        monotonic += ms;
      },
    };
    onRequest = (hour) => {
      if (hour === slot(H0 + 3 * HOUR)) return;
      wall += 50_000;
      monotonic += 50_000;
    };
    const stop = new AbortController();
    const subject = runner(scripted, stop.signal, 60_000);
    await subject.init();
    const loop = subject.loop();
    const regular = async () =>
      (await readFetchRecords(root, await listSidecars(root, SOURCE))).filter(
        (record) => record.provenance === undefined,
      );
    await until(async () => (await regular()).length >= 3, "three regular polls");
    stop.abort();
    await loop;
    const [first, second] = await regular();
    expect(first?.startedAt).toBe(new Date(T).toISOString());
    expect(second?.startedAt).toBe(new Date(T + 100_000).toISOString());
  }, 30_000);

  it("leaves a regular poll that fell due during a sleep of the machine to the catch-up, which asks every hour the sleep left owed", async () => {
    const realStart = Date.now();
    let slept = 0;
    const clock = wallClock(
      {
        now: () => T + (Date.now() - realStart) + slept,
        monotonic: () => performance.now(),
        setTimer: (fire, ms) => setTimeout(fire, ms),
        clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
      20,
    );
    const before = runner(clockFrom(T - 2 * HOUR), new AbortController().signal);
    await before.init();
    for (let hours = -12; hours <= 3; hours += 1) {
      await before.attempt(`${base}/plan/8000105/${slot(H0 + hours * HOUR)}`);
    }
    asked.length = 0;
    const stop = new AbortController();
    const subject = runner(clock, stop.signal, HOUR);
    await subject.init();
    const loop = subject.loop();
    const records = async () => readFetchRecords(root, await listSidecars(root, SOURCE));
    await until(
      async () => (await records()).length === 18,
      "the regular poll and the 404 of the oldest hour before the sleep",
    );
    expect(asked).toEqual(hoursOf([3, -13]));
    asked.length = 0;
    slept = 2 * HOUR;
    await until(async () => (await records()).length === 20, "the hours the sleep left owed");
    const afterWake = (await records()).slice(18);
    stop.abort();
    await loop;
    expect([...asked].sort()).toEqual(hoursOf([4, 5]).sort());
    expect(afterWake.map((record) => record.provenance)).toEqual([
      PLAN_CATCH_UP_PROVENANCE,
      PLAN_CATCH_UP_PROVENANCE,
    ]);
  }, 30_000);
});

import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Clock, systemClock, WALL_CLOCK_STEP_MS } from "../clock.ts";
import { SITE_LIST_FORMAT, SITE_LIST_PATH } from "../hazards/observations.ts";
import { hazardSources } from "../hazards/sources.ts";
import { SweepRunner } from "../hazards/sweep-runner.ts";
import { silentLogger } from "../log.ts";
import { slotAfter } from "../policy/schedule.ts";
import { recorderSources, type SourceDefinition } from "../sources.ts";
import { TMP_DIR } from "../storage/paths.ts";
import { listSidecars, readFetchRecords } from "../storage/reader.ts";
import { IndexSink } from "./index-sink.ts";
import { type RunnerContext, SourceRunner } from "./source-runner.ts";

const net = vi.hoisted(() => ({ base: "", requested: [] as string[] }));

vi.mock("../fetch/http-fetch.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../fetch/http-fetch.ts")>();
  return {
    ...actual,
    fetchPayload: (
      request: Parameters<typeof actual.fetchPayload>[0],
      clock: Parameters<typeof actual.fetchPayload>[1],
      signal?: AbortSignal,
    ) => {
      net.requested.push(request.url);
      const url = new URL(request.url);
      const local = `${net.base}/${url.host}${url.pathname}`;
      return actual.fetchPayload({ ...request, url: local }, clock, signal);
    },
  };
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SLEEP_START = Date.parse("2030-03-04T08:00:00Z");
const SLEEP_END = Date.parse("2030-03-04T12:19:07Z");
const SLEPT = SLEEP_END - SLEEP_START;
const feed = readFileSync(new URL("../../test/fixtures/vbn-gtfs-rt-first40.pb", import.meta.url));
const observation = readFileSync(
  new URL("../../test/fixtures/hazards/dwd-obs-tu-00433-now.zip", import.meta.url),
);

/** The code before waits followed the wall clock: each wait one timer, which stands still while the machine sleeps. */
const singleTimer: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted || ms <= 0) {
        resolve();
        return;
      }
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      }
      signal?.addEventListener("abort", done, { once: true });
    }),
};

let server: Server;
let root = "";
let seed = "";

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? "";
    if (path.endsWith(".zip")) {
      response.writeHead(200, { etag: '"tu-00433"' }).end(observation);
      return;
    }
    response.writeHead(200, { "content-type": "application/x-protobuf" }).end(feed);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  net.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-sleep-wake-"));
  seed = await mkdtemp(join(tmpdir(), "gerlines-sleep-wake-seed-"));
  await mkdir(join(root, TMP_DIR), { recursive: true });
  net.requested.length = 0;
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
  await rm(seed, { recursive: true, force: true });
});

/** Lets real file and socket work finish while the timers stay fake. */
async function settleUntil(condition: () => boolean | Promise<boolean>, what: string) {
  const deadline = process.hrtime.bigint() + 10_000_000_000n;
  while (!(await condition())) {
    if (process.hrtime.bigint() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function context(clock: Clock, signal: AbortSignal): RunnerContext {
  return {
    root,
    userAgent: "gerlines/0.1.0 (+test@example.org)",
    clock,
    random: () => 0,
    logger: silentLogger,
    index: new IndexSink(null, silentLogger),
    gate: {
      run: async (_provider, _signal, task) => {
        await task();
        return { ran: true };
      },
      pause: () => undefined,
    },
    isPaused: () => false,
    seedDir: seed,
    signal,
  };
}

async function startedAt(source: string): Promise<number[]> {
  const records = await readFetchRecords(root, await listSidecars(root, source));
  return records.map((record) => Date.parse(record.startedAt)).sort((a, b) => a - b);
}

interface Wake {
  /** When the wait pending during the sleep was due, and when the runner's next request started. */
  readonly due: number;
  readonly next: number;
}

/**
 * Starts a runner at `start` on fake timers, lets its first request finish, goes to sleep at `SLEEP_START` with its
 * next wait pending and wakes at `SLEEP_END` (the wall clock jumps, the timers stand still, as in the Docker VM), and
 * returns when its next request started.
 */
async function sleepThrough(
  clock: Clock,
  start: number,
  source: SourceDefinition,
  run: (context: RunnerContext) => Promise<{ loop(): Promise<void> }>,
): Promise<Wake> {
  vi.useFakeTimers({ now: start, toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  const controller = new AbortController();
  let waiting = 0;
  const watched: Clock = {
    now: () => clock.now(),
    sleep: (ms, signal) => {
      if (ms > 0) waiting += 1;
      return clock.sleep(ms, signal).finally(() => {
        if (ms > 0) waiting -= 1;
      });
    },
  };
  const runner = await run(context(watched, controller.signal));
  const looping = runner.loop();
  await settleUntil(
    async () => (await startedAt(source.id)).length === 1 && waiting === 1,
    "the first request and the wait after it",
  );
  const [first = 0] = await startedAt(source.id);
  const due = slotAfter(first, source.periodMs, source.offsetMs % source.periodMs);
  expect(due).toBeGreaterThan(SLEEP_START);
  expect(due).toBeLessThan(SLEEP_END);
  await vi.advanceTimersByTimeAsync(SLEEP_START - Date.now());
  expect(waiting).toBe(1);
  vi.setSystemTime(SLEEP_END);
  const asked = net.requested.length;
  while (net.requested.length === asked) {
    if (Date.now() > due + SLEPT + WALL_CLOCK_STEP_MS) throw new Error("the runner never fired");
    await vi.advanceTimersToNextTimerAsync();
    await settleUntil(
      () => net.requested.length > asked || waiting === 1,
      "the request or the next step",
    );
  }
  await settleUntil(async () => (await startedAt(source.id)).length === 2, "the second record");
  const [, next = 0] = await startedAt(source.id);
  controller.abort();
  await vi.advanceTimersByTimeAsync(0);
  await looping;
  return { due, next };
}

function hourlyFeed(): SourceDefinition {
  const found = recorderSources({ otdChApiKey: null, sncbApiKey: null }).find(
    (source) => source.id === "delfi-gtfs-rt-deincr",
  );
  if (!found) throw new Error("no delfi-gtfs-rt-deincr");
  return found;
}

async function sourceRunner(source: SourceDefinition, context: RunnerContext) {
  const runner = new SourceRunner(source, context, "0199f000-0000-7000-8000-000000000003");
  await runner.init();
  return runner;
}

describe("a runner whose next poll fell due during a sleep of 4 h 19 min", () => {
  it("polls within 15 s of the wake on the system clock", async () => {
    const source = hourlyFeed();
    const { due, next } = await sleepThrough(
      systemClock,
      Date.parse("2030-03-04T07:50:00Z"),
      source,
      (context) => sourceRunner(source, context),
    );
    expect(due).toBeLessThan(SLEEP_END);
    expect(next).toBeGreaterThanOrEqual(SLEEP_END);
    expect(next - SLEEP_END).toBeLessThanOrEqual(WALL_CLOCK_STEP_MS);
  });

  it("slept its whole remaining wait again after the wake with one timer per wait, as the recorder did", async () => {
    const source = hourlyFeed();
    const { due, next } = await sleepThrough(
      singleTimer,
      Date.parse("2030-03-04T07:50:00Z"),
      source,
      (context) => sourceRunner(source, context),
    );
    expect(next).toBe(due + SLEPT);
    expect(next - SLEEP_END).toBeGreaterThan(20 * MINUTE);
  });
});

describe("an observation sweep whose slot passed during the sleep", () => {
  async function sweepRunner(context: RunnerContext) {
    const path = join(seed, SITE_LIST_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({
        format: SITE_LIST_FORMAT,
        producedAt: "2030-03-04T00:30:00Z",
        source: "test",
        groups: { temperature: ["00433"], precipitation: [], wind: [], gust: [] },
      }),
    );
    const runner = new SweepRunner(sweep(), context, "0199f000-0000-7000-8000-000000000004");
    await runner.init();
    return runner;
  }

  function sweep(): SourceDefinition {
    const found = hazardSources({ seedDir: seed }).find(
      (source) => source.id === "dwd-obs-temperature-now",
    );
    if (!found) throw new Error("no dwd-obs-temperature-now");
    return { ...found, offsetMs: 9 * HOUR + 11 * MINUTE };
  }

  it("sweeps within 15 s of the wake on the system clock", async () => {
    const { due, next } = await sleepThrough(
      systemClock,
      Date.parse("2030-03-04T07:30:00Z"),
      sweep(),
      sweepRunner,
    );
    expect(due).toBe(Date.parse("2030-03-04T09:11:00Z"));
    expect(next - SLEEP_END).toBeLessThanOrEqual(WALL_CLOCK_STEP_MS);
  });

  it("swept only the sleep's length after the slot with one timer per wait", async () => {
    const { due, next } = await sleepThrough(
      singleTimer,
      Date.parse("2030-03-04T07:30:00Z"),
      sweep(),
      sweepRunner,
    );
    expect(next).toBe(due + SLEPT);
  });
});

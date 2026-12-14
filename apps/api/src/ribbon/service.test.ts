import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { backgroundBuilds } from "../boards/background.ts";
import { readGate } from "../stats/reads.ts";
import { RibbonService } from "./service.ts";

const AT = Date.parse("2026-11-13T16:00:00Z");
const MINUTE_MS = 60_000;

beforeEach(() => void vi.useFakeTimers({ now: AT }));
afterEach(() => vi.useRealTimers());

function service(boardGate = readGate(8), ribbonGate = readGate(2)) {
  const reads: (() => void)[] = [];
  const measured = vi.fn(() => new Promise<never[]>((resolve) => reads.push(() => resolve([]))));
  const ribbon = new RibbonService({
    background: backgroundBuilds(boardGate, { error: () => undefined }),
    idle: () => boardGate.inFlight() === 0 && boardGate.waiting() === 0,
    reads: ribbonGate,
    store: {
      measured,
      unmeasured: async () => [],
      recorded: async () => new Set<number>([0]),
      warnings: async () => [],
      firstWarningFile: async () => null,
      sourceIds: async () => [],
    },
    timetable: { version: async () => ({ id: 53, label: "v" }) as never },
    catalog: { block: async () => [] },
    logger: { error: () => undefined },
    now: () => Date.now(),
    elapsed: () => Date.now(),
  });
  return { ribbon, measured, finish: () => reads.shift()?.() };
}

it("reads the shown day at start and answers at once while it is read again", async () => {
  const { ribbon, measured, finish } = service();
  ribbon.keepWarm(AT);
  expect(measured).toHaveBeenCalledTimes(1);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(ribbon.holds("2026-11-13")).toBe(true);
  await vi.advanceTimersByTimeAsync(6 * MINUTE_MS);
  const answer = await ribbon.ribbon("2026-11-13", Date.now());
  expect(answer.date).toBe("2026-11-13");
  expect(measured).toHaveBeenCalledTimes(2);
  finish();
  await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
  expect(measured).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(10 * MINUTE_MS);
  expect(measured).toHaveBeenCalledTimes(3);
});

it("waits for a day last read more than a quarter hour ago", async () => {
  const { ribbon, finish } = service();
  const first = ribbon.ribbon("2026-11-13", AT);
  finish();
  await first;
  await vi.advanceTimersByTimeAsync(16 * MINUTE_MS);
  expect(ribbon.holds("2026-11-13")).toBe(false);
  const settled = vi.fn();
  const again = ribbon.ribbon("2026-11-13", Date.now()).then(settled);
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).not.toHaveBeenCalled();
  finish();
  await again;
});

it("tries a failed warm up again after half a minute", async () => {
  const { ribbon, measured, finish } = service();
  measured.mockImplementationOnce(() => Promise.reject(new Error("statement timeout")));
  ribbon.keepWarm(AT);
  await vi.advanceTimersByTimeAsync(29_000);
  expect(measured).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(measured).toHaveBeenCalledTimes(2);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(ribbon.holds("2026-11-13")).toBe(true);
});

it("waits for a fresh read once a quarter hour has begun since the held one", async () => {
  const { ribbon, measured, finish } = service();
  await vi.advanceTimersByTimeAsync(14 * MINUTE_MS);
  const first = ribbon.ribbon("2026-11-13", Date.now());
  finish();
  await first;
  await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
  expect((await ribbon.ribbon("2026-11-13", AT + 14 * MINUTE_MS)).elapsed).toBe(69);
  const settled = vi.fn();
  const again = ribbon.ribbon("2026-11-13", Date.now()).then(settled);
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).not.toHaveBeenCalled();
  expect(measured).toHaveBeenCalledTimes(2);
  finish();
  await again;
});

it("reads the days next to an opened day in the background, one at a time and never ahead of today", async () => {
  const { ribbon, measured, finish } = service();
  const opened = ribbon.ribbon("2026-11-12", AT);
  finish();
  await opened;
  const charge = vi.fn(() => true);
  ribbon.warmAround("2026-11-12", charge);
  ribbon.warmAround("2026-11-12", charge);
  expect(measured).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(measured).toHaveBeenCalledTimes(2);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(measured).toHaveBeenCalledTimes(3);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(ribbon.holds("2026-11-11")).toBe(true);
  expect(ribbon.holds("2026-11-13")).toBe(true);
  expect(charge).toHaveBeenCalledTimes(2);
  ribbon.warmAround("2026-11-13", charge);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(measured).toHaveBeenCalledTimes(3);
  expect(ribbon.holds("2026-11-14")).toBe(false);
});

it("reads no neighbour while requests use the board gate, and charges nothing then", async () => {
  const boardGate = readGate(8);
  const { ribbon, measured, finish } = service(boardGate);
  const opened = ribbon.ribbon("2026-11-12", AT);
  finish();
  await opened;
  boardGate.tryEnter();
  const charge = vi.fn(() => true);
  ribbon.warmAround("2026-11-12", charge);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(measured).toHaveBeenCalledTimes(1);
  expect(charge).not.toHaveBeenCalled();
  boardGate.leave();
  ribbon.warmAround("2026-11-12", charge);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(measured).toHaveBeenCalledTimes(2);
});

it("reads no neighbour the client has no new day left for", async () => {
  const { ribbon, measured, finish } = service();
  const opened = ribbon.ribbon("2026-11-12", AT);
  finish();
  await opened;
  ribbon.warmAround("2026-11-12", () => false);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(measured).toHaveBeenCalledTimes(1);
});

it("reads at most two days at once through its own gate", async () => {
  const { ribbon, measured } = service(readGate(8), readGate(2, { waitMs: 60_000 }));
  for (const date of ["2026-11-10", "2026-11-11", "2026-11-12"]) void ribbon.ribbon(date, AT);
  await vi.advanceTimersByTimeAsync(0);
  expect(measured).toHaveBeenCalledTimes(2);
});

it("warms the instant it was started with, and moves on from it, not with the wall clock", async () => {
  const { ribbon, finish, measured } = service();
  const shown = Date.parse("2026-11-06T12:00:00Z");
  const asked = vi.spyOn(ribbon, "ribbon");
  measured.mockImplementationOnce(() => Promise.reject(new Error("statement timeout")));
  ribbon.keepWarm(shown);
  await vi.advanceTimersByTimeAsync(30_000);
  finish();
  await vi.advanceTimersByTimeAsync(10 * MINUTE_MS);
  expect(asked.mock.calls).toEqual([
    ["2026-11-06", shown],
    ["2026-11-06", shown],
    ["2026-11-06", shown + 10 * MINUTE_MS + 30_000],
  ]);
});

it("reads the days before today in the background after the start, one at a time, and keeps them read", async () => {
  const { ribbon, measured, finish } = service();
  ribbon.keepPastWarm(3);
  await vi.advanceTimersByTimeAsync(29_000);
  expect(measured).toHaveBeenCalledTimes(0);
  await vi.advanceTimersByTimeAsync(1_000);
  for (const read of [1, 2, 3]) {
    expect(measured).toHaveBeenCalledTimes(read);
    finish();
    await vi.advanceTimersByTimeAsync(1_000);
  }
  expect(measured).toHaveBeenCalledTimes(3);
  for (const day of ["2026-11-12", "2026-11-11", "2026-11-10"]) {
    expect(ribbon.holds(day)).toBe(true);
  }
  expect(ribbon.holds("2026-11-09")).toBe(false);
  await vi.advanceTimersByTimeAsync(55 * MINUTE_MS);
  expect(measured).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(6 * MINUTE_MS);
  expect(measured).toHaveBeenCalledTimes(4);
});

it("reads no day before today while requests use the board gate", async () => {
  const boardGate = readGate(8);
  const { ribbon, measured } = service(boardGate);
  await boardGate.enter(1);
  ribbon.keepPastWarm(2);
  await vi.advanceTimersByTimeAsync(45_000);
  expect(measured).toHaveBeenCalledTimes(0);
  boardGate.leave(1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(measured).toHaveBeenCalledTimes(1);
});

it("stops reading days before today when a request comes between two of them, and goes on later", async () => {
  const boardGate = readGate(8);
  const { ribbon, measured, finish } = service(boardGate);
  ribbon.keepPastWarm(3);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(measured).toHaveBeenCalledTimes(1);
  await boardGate.enter(1);
  finish();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(measured).toHaveBeenCalledTimes(1);
  boardGate.leave(1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(measured).toHaveBeenCalledTimes(2);
});

it("reads yesterday again while it is not settled, as its read is held a few minutes only", async () => {
  vi.setSystemTime(Date.parse("2026-11-13T03:00:00Z"));
  const { ribbon, measured, finish } = service();
  ribbon.keepPastWarm(1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(measured).toHaveBeenCalledTimes(1);
  finish();
  await vi.advanceTimersByTimeAsync(6 * MINUTE_MS);
  expect(measured).toHaveBeenCalledTimes(2);
  expect(ribbon.holds("2026-11-12")).toBe(true);
});

it("stops keeping the days before today read when told to", async () => {
  const { ribbon, measured } = service();
  const stop = ribbon.keepPastWarm(2);
  stop();
  await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
  expect(measured).toHaveBeenCalledTimes(0);
});

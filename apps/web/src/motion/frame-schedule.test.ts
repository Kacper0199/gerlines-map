import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FrameClock, FrameSchedule, MAX_LEAD_MS } from "./frame-schedule.ts";

/** The simulations run thousands of frames; a loaded runner takes a hundred times the usual tenth of a second. */
const LONG_RUN_MS = 120_000;
const HZ60 = 1000 / 60;
const HZ120 = 1000 / 120;

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

describe("FrameClock", () => {
  it("starts on the first frame and counts one period a frame at 60 Hz", () => {
    const clock = new FrameClock();
    expect(clock.tick(5000)).toBe(0);
    expect(clock.time).toBe(5000);
    for (let k = 1; k <= 120; k += 1) expect(clock.tick(5000 + k * HZ60)).toBe(1);
    expect(clock.period).toBeCloseTo(HZ60, 6);
    expect(clock.time).toBeCloseTo(5000 + 120 * HZ60, 6);
  });

  it("learns the pace of a 120 Hz display within a quarter of a second", () => {
    const clock = new FrameClock();
    for (let k = 0; k <= 30; k += 1) clock.tick(k * HZ120);
    expect(clock.period).toBeCloseTo(HZ120, 6);
    expect(clock.tick(31 * HZ120)).toBe(1);
  });

  it("counts the frames a display skipped and keeps its pace", () => {
    const clock = new FrameClock();
    for (let k = 0; k <= 60; k += 1) clock.tick(k * HZ60);
    expect(clock.tick(63 * HZ60)).toBe(3);
    expect(clock.period).toBeCloseTo(HZ60, 6);
    expect(clock.tick(64 * HZ60)).toBe(1);
  });

  it("smooths time stamps that come rounded to whole milliseconds", () => {
    const clock = new FrameClock();
    let worst = 0;
    for (let k = 0; k <= 600; k += 1) {
      const exact = 1000 + k * HZ60;
      clock.tick(Math.round(exact));
      if (k > 120) worst = Math.max(worst, Math.abs(clock.time - exact));
    }
    expect(clock.period).toBeCloseTo(HZ60, 1);
    expect(worst).toBeLessThan(0.5);
    const spacing: number[] = [];
    let last = clock.time;
    for (let k = 601; k <= 700; k += 1) {
      clock.tick(Math.round(1000 + k * HZ60));
      spacing.push(clock.time - last);
      last = clock.time;
    }
    expect(Math.max(...spacing) - Math.min(...spacing)).toBeLessThan(0.45);
  });

  it("starts again where it stands after a pause or a time that ran back", () => {
    const clock = new FrameClock();
    for (let k = 0; k <= 60; k += 1) clock.tick(k * HZ60);
    expect(clock.tick(60 * HZ60 + 4000)).toBe(0);
    expect(clock.time).toBe(60 * HZ60 + 4000);
    expect(clock.period).toBeCloseTo(HZ60, 6);
    expect(clock.tick(100)).toBe(0);
    expect(clock.time).toBe(100);
  });

  it("follows a display that changes its rate", () => {
    const clock = new FrameClock();
    let at = 0;
    for (let k = 0; k < 180; k += 1) {
      at += k < 90 ? HZ60 : HZ120;
      clock.tick(at);
    }
    expect(clock.period).toBeCloseTo(HZ120, 6);
    expect(clock.tick(at + HZ120)).toBe(1);
  });
});

interface Shown {
  readonly at: number;
}

interface Simulation {
  interval: number;
  frames: number;
  skipped?: (k: number) => boolean;
  latency: (k: number) => number;
  wanted?: (k: number) => boolean;
  /** The time stamps come rounded to this many milliseconds (a browser's clock is no finer). */
  grain?: number;
  /** The time of the first frame: stamps are not multiples of the frame interval. */
  start?: number;
}

function stampOf(time: number, grain: number): number {
  return grain > 0 ? Math.round(time / grain) * grain : time;
}

/** Runs a schedule against a display and a worker: which frame each animation frame showed, and what was asked. */
function simulate({
  interval,
  frames,
  latency,
  skipped = () => false,
  wanted = () => true,
  grain = 0,
  start = 0,
}: Simulation) {
  const schedule = new FrameSchedule<Shown>();
  const inFlight: { at: number; arrives: number }[] = [];
  const shown: { time: number; content: number | null; several: number }[] = [];
  const asked: number[] = [];
  let content: number | null = null;
  let lastArrival = 0;
  for (let k = 0; k < frames; k += 1) {
    if (skipped(k)) continue;
    const time = start + k * interval;
    while ((inFlight[0]?.arrives ?? Number.POSITIVE_INFINITY) <= time) {
      const frame = inFlight.shift() as { at: number };
      schedule.arrived(frame.at, { at: frame.at });
    }
    const { show, ask } = schedule.frame(stampOf(time, grain), wanted(k));
    content = show.at(-1)?.at ?? content;
    shown.push({ time, content, several: show.length });
    for (const at of ask) {
      lastArrival = Math.max(lastArrival, time + latency(k));
      inFlight.push({ at, arrives: lastArrival });
      asked.push(at);
    }
  }
  return { shown, asked, schedule };
}

function errors(
  shown: readonly { time: number; content: number | null }[],
  from: number,
): number[] {
  return shown.slice(from).map((frame) => (frame.content ?? Number.NaN) - frame.time);
}

/** How far the step of the shown instant from one picture to the next is off the time between them, ms, sorted. */
function stepResiduals(shown: readonly { time: number; content: number | null }[]): number[] {
  const residuals: number[] = [];
  for (let i = 31; i < shown.length; i += 1) {
    const frame = shown[i] as { time: number; content: number | null };
    const before = shown[i - 1] as { time: number; content: number | null };
    residuals.push(
      Math.abs(
        (frame.content ?? Number.NaN) - (before.content ?? Number.NaN) - (frame.time - before.time),
      ),
    );
  }
  return residuals.sort((a, b) => a - b);
}

/**
 * The way frames were asked for before: one at a time, of the moment the worker handles the tick (`posted` ms after
 * the animation frame began), drawn in the first animation frame after the answer came.
 */
function drawnOnArrival(
  interval: number,
  frames: number,
  skipped: (k: number) => boolean,
  posted: readonly number[],
  answer: readonly number[],
): { time: number; content: number | null }[] {
  const shown: { time: number; content: number | null }[] = [];
  let content: number | null = null;
  let inFlight: { sampled: number; arrives: number } | null = null;
  for (let k = 0; k < frames; k += 1) {
    if (skipped(k)) continue;
    const time = k * interval;
    if (inFlight && inFlight.arrives <= time) {
      content = inFlight.sampled;
      inFlight = null;
    }
    shown.push({ time, content });
    if (!inFlight) {
      const sampled = time + (posted[k] as number);
      inFlight = { sampled, arrives: sampled + (answer[k] as number) };
    }
  }
  return shown;
}

describe("FrameSchedule", () => {
  it("asks three frames ahead at 60 Hz and shows every frame at the instant it was made for", () => {
    const run = simulate({ interval: HZ60, frames: 600, latency: () => 6 });
    expect(run.asked[0]).toBeCloseTo(3 * HZ60, 6);
    for (const error of errors(run.shown, 5)) expect(Math.abs(error)).toBeLessThan(1e-6);
    expect(run.shown.slice(5).every((frame) => frame.several === 1)).toBe(true);
  });

  it("asks six frames ahead at 120 Hz, so the worker still has 50 ms", () => {
    const run = simulate({ interval: HZ120, frames: 600, latency: () => 45 });
    const last = run.asked[run.asked.length - 1] as number;
    expect(last - 599 * HZ120).toBeCloseTo(6 * HZ120, 6);
    for (const error of errors(run.shown, 40)) expect(Math.abs(error)).toBeLessThan(1e-6);
  });

  it("asks one frame ahead where a frame takes longer than the lead, and follows a display as slow as three frames a second", () => {
    const slow = simulate({ interval: 100, frames: 200, latency: () => 30 });
    const last = slow.asked[slow.asked.length - 1] as number;
    expect(last - 199 * 100).toBeCloseTo(100, 6);
    for (const error of errors(slow.shown, 30)) expect(Math.abs(error)).toBeLessThan(1e-6);

    const software = simulate({ interval: 1000 / 3, frames: 120, latency: () => 30 });
    for (const error of errors(software.shown, 30)) expect(Math.abs(error)).toBeLessThan(1e-6);
    expect(software.schedule.time).toBeCloseTo((119 * 1000) / 3, 3);
  });

  it(
    "leaves no instant out at any refresh rate, whatever the grain of the time stamps: every picture is on time",
    () => {
      for (const hz of [
        24,
        30,
        50,
        60,
        1000 / 15,
        1000 / 22.5,
        72,
        75,
        90,
        100,
        120,
        144,
        165,
        240,
      ]) {
        for (const grain of [0, 0.001, 0.005, 0.1, 1]) {
          const run = simulate({
            interval: 1000 / hz,
            frames: 2400,
            latency: () => 3,
            grain,
            start: 1234.567,
          });
          const late = errors(run.shown, 200).filter(
            (error) => Math.abs(error) > Math.max(1.05 * grain, 1e-6),
          );
          expect(late, `${hz} Hz, stamps to ${grain} ms`).toHaveLength(0);
          expect(
            run.shown.slice(200).filter((frame) => frame.several !== 1),
            `${hz} Hz, stamps to ${grain} ms: one frame a picture`,
          ).toHaveLength(0);
        }
      }
    },
    LONG_RUN_MS,
  );

  it("never asks for an instant further ahead than the worker believes: the longest lead and the clock's slack", () => {
    for (const interval of [HZ120, HZ60, 1000 / 24, 100, 333, 499, 900]) {
      const run = simulate({ interval, frames: 80, latency: () => 5 });
      const times = run.shown.map((frame) => frame.time);
      for (const at of run.asked) {
        const asking = times.filter((time) => time < at).at(-1) ?? 0;
        expect(at - asking).toBeLessThanOrEqual(1.35 * MAX_LEAD_MS + 1e-6);
      }
    }
  });

  it("stays on time when the worker's answers come at any moment within the lead", () => {
    const next = random(7);
    const run = simulate({ interval: HZ60, frames: 2000, latency: () => 1 + 47 * next() });
    for (const error of errors(run.shown, 5)) expect(Math.abs(error)).toBeLessThan(1e-6);
  });

  it("stays on time across one or two frames the display skipped: it asks for the instants in between as well", () => {
    const next = random(11);
    const skipped = new Set<number>();
    for (let k = 20; k < 3000; k += 1) if (next() < 0.06) skipped.add(k);
    const run = simulate({
      interval: HZ60,
      frames: 3000,
      skipped: (k) => skipped.has(k),
      latency: () => 2 + 12 * next(),
    });
    expect(skipped.size).toBeGreaterThan(100);
    let afterOneSkip = 0;
    for (let i = 5; i < run.shown.length; i += 1) {
      const frame = run.shown[i] as { time: number; content: number | null };
      const gap = Math.round((frame.time - (run.shown[i - 1]?.time ?? 0)) / HZ60);
      if (gap === 2) afterOneSkip += 1;
      if (gap <= 3) expect(Math.abs((frame.content ?? Number.NaN) - frame.time)).toBeLessThan(1e-6);
    }
    expect(afterOneSkip).toBeGreaterThan(100);
  });

  it("shows nothing made for a later instant and never goes back", () => {
    const next = random(3);
    const run = simulate({
      interval: HZ60,
      frames: 2000,
      skipped: () => next() < 0.15,
      latency: () => 1 + 60 * next() * next(),
    });
    let last = Number.NEGATIVE_INFINITY;
    for (const frame of run.shown) {
      if (frame.content === null) continue;
      expect(frame.content).toBeLessThanOrEqual(frame.time + HZ60 / 4 + 1e-6);
      expect(frame.content).toBeGreaterThanOrEqual(last);
      last = frame.content;
    }
    for (let i = 1; i < run.asked.length; i += 1) {
      expect(run.asked[i] as number).toBeGreaterThan(run.asked[i - 1] as number);
    }
  });

  it("shows a late answer in the next frame and is on time again right after", () => {
    const run = simulate({
      interval: HZ60,
      frames: 300,
      latency: (k) => (k === 100 ? 4.2 * HZ60 : 5),
    });
    const wrong = errors(run.shown, 5)
      .map((error, index) => ({ error, frame: index + 5 }))
      .filter(({ error }) => Math.abs(error) > 1e-6);
    expect(wrong.length).toBeGreaterThan(0);
    expect(wrong.length).toBeLessThanOrEqual(3);
    expect(wrong.every(({ error }) => error < 0 && error > -2.5 * HZ60)).toBe(true);
    expect(wrong.every(({ frame }) => frame >= 100 && frame <= 107)).toBe(true);
  });

  it("asks nothing while it is not wanted, and one instant when it is wanted again", () => {
    const run = simulate({
      interval: HZ60,
      frames: 400,
      latency: () => 5,
      wanted: (k) => k % 8 === 0,
    });
    expect(run.asked).toHaveLength(50);
    for (let i = 1; i < run.asked.length; i += 1) {
      expect((run.asked[i] as number) - (run.asked[i - 1] as number)).toBeCloseTo(8 * HZ60, 3);
    }
  });

  it("stops asking while the worker does not answer and starts again after a second", () => {
    const schedule = new FrameSchedule<Shown>();
    let asks = 0;
    for (let k = 0; k < 60; k += 1) asks += schedule.frame(k * HZ60, true).ask.length;
    expect(asks).toBe(schedule.inFlight);
    expect(asks).toBe(10);
    let later = 0;
    for (let k = 60; k < 200; k += 1) later += schedule.frame(k * HZ60, true).ask.length;
    expect(later).toBeGreaterThan(0);
  });

  it("shows a frame that carries no instant at once", () => {
    const schedule = new FrameSchedule<Shown>();
    schedule.arrived(undefined, { at: -1 });
    expect(schedule.frame(100, false).show).toEqual([{ at: -1 }]);
  });

  it("works from time stamps rounded to milliseconds: the instants asked for are evenly spaced", () => {
    const run = simulate({ interval: HZ60, frames: 900, latency: () => 5, grain: 1 });
    const spacing: number[] = [];
    for (let i = 300; i < run.asked.length; i += 1) {
      spacing.push((run.asked[i] as number) - (run.asked[i - 1] as number));
    }
    expect(Math.max(...spacing) - Math.min(...spacing)).toBeLessThan(0.5);
    const late = errors(run.shown, 300).filter((error) => Math.abs(error) > 1);
    expect(late).toHaveLength(0);
  });

  it(
    "under the delays measured on a loaded machine nineteen pictures in twenty are exactly on time, where asking for now and drawing on arrival left every one a little off",
    () => {
      const next = random(20261208);
      const tail = (median: number, p99: number) => {
        const u = next();
        return u < 0.95 ? median * (0.3 + 1.4 * next()) : median + (p99 - median) * next() * 1.6;
      };
      const skipped = new Set<number>();
      for (let k = 30; k < 6000; k += 1) if (next() < 0.02) skipped.add(k);
      const answer: number[] = [];
      const posted: number[] = [];
      for (let k = 0; k < 6000; k += 1) {
        answer.push(tail(6, 46));
        posted.push(tail(1, 13.5));
      }
      const run = simulate({
        interval: HZ60,
        frames: 6000,
        skipped: (k) => skipped.has(k),
        latency: (k) => answer[k] as number,
      });
      const scheduled = stepResiduals(run.shown);
      const before = stepResiduals(
        drawnOnArrival(HZ60, 6000, (k) => skipped.has(k), posted, answer),
      );
      const at = (values: readonly number[], share: number) =>
        values[Math.floor(values.length * share)] as number;

      expect(at(scheduled, 0.5)).toBeLessThan(1e-6);
      expect(at(scheduled, 0.95)).toBeLessThan(1e-6);
      expect(at(before, 0.5)).toBeGreaterThan(0.2);
      expect(at(before, 0.95)).toBeGreaterThan(8);
      expect(at(scheduled, 0.99)).toBeLessThanOrEqual(at(before, 0.99));
    },
    LONG_RUN_MS,
  );

  it(
    "whatever the display skips and however long the worker takes within a frame, a shown frame is at most the skipped time behind",
    () => {
      fc.assert(
        fc.property(
          fc.integer({ min: 1, max: 1_000_000 }),
          fc.double({ min: 0, max: 0.3, noNaN: true }),
          fc.constantFrom(HZ60, HZ120, 1000 / 90),
          (seed, share, interval) => {
            const next = random(seed);
            const run = simulate({
              interval,
              frames: 800,
              skipped: (k) => k > 30 && next() < share,
              latency: () => 1 + (2 * interval - 2) * next(),
            });
            let behind = 0;
            for (let i = 40; i < run.shown.length; i += 1) {
              const frame = run.shown[i] as { time: number; content: number | null };
              const gap = frame.time - (run.shown[i - 1]?.time ?? frame.time);
              const error = (frame.content ?? Number.NaN) - frame.time;
              expect(error).toBeLessThanOrEqual(1e-6);
              expect(error).toBeGreaterThanOrEqual(-Math.max(gap, 6 * interval) - 1e-6);
              if (error < -1e-6) behind += 1;
            }
            expect(behind).toBeLessThanOrEqual(run.shown.length * 0.2);
          },
        ),
        { numRuns: 60, seed: 20261208 },
      );
    },
    LONG_RUN_MS,
  );
});

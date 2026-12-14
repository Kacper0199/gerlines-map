import { describe, expect, it } from "vitest";
import { easedProgress, type FadeRecord, readFade } from "../e2e/support/fade.ts";

/** The easing the pinned title's transition reported (2026-12-10). */
const EASE_OUT = "cubic-bezier(0.2, 0.7, 0.2, 1)";
const fadeOut = (start: number | null) => ({
  from: 1,
  to: 0,
  duration: 200,
  easing: EASE_OUT,
  start,
});
const FADE_OUT = fadeOut(30);
const RAN: FadeRecord["events"] = [
  { type: "transitionrun", elapsed: 0 },
  { type: "transitionend", elapsed: 200 },
];

const pictures = (rows: readonly (readonly [number, number | null])[]) =>
  rows.map(([time, opacity]) => ({ time, opacity }));

/** The pinned title fading out in Chromium at the full CPU rate, a picture every 16 ms (2026-12-10). */
const AT_60_HZ = pictures([
  [0, 1],
  [17, 1],
  [33, 1],
  [48, 0.698763],
  [64, 0.43902],
  [79, 0.272392],
  [94, 0.173523],
  [111, 0.111194],
  [129, 0.0705584],
  [143, 0.0430898],
  [160, 0.0246268],
  [175, 0.0125715],
  [190, 0.00509958],
  [207, 0.00117132],
  [223, 0],
  [239, 0],
]);

/** The same fade at a twentieth of the CPU rate, a picture every 140 to 250 ms like the CI runner (2026-12-10). */
const AT_5_HZ = pictures([
  [0, 1],
  [361, 0.27224],
  [504, 0],
  [710, 0],
  [959, 0],
]);

/** The opacities the CI runner showed of the same fade (2026-12-10), at its mean of a picture every 200 ms. */
const CI_RUNNER = pictures([
  [0, 1],
  [200, 1],
  [400, 1],
  [600, 1],
  [800, 0],
  [1000, 0],
  [1200, 0],
]);

describe("easedProgress", () => {
  it("follows the easing curve and leaves other easings out", () => {
    expect(easedProgress("linear", 0.5)).toBeCloseTo(0.5, 6);
    expect(easedProgress(EASE_OUT, 0.5)).toBeCloseTo(0.93, 2);
    expect(easedProgress(EASE_OUT, 0.7)).toBeCloseTo(0.981, 2);
    expect(easedProgress("ease-out", 0)).toBeCloseTo(0, 6);
    expect(easedProgress("ease-out", 1)).toBeCloseTo(1, 6);
    expect(easedProgress("steps(4, end)", 0.5)).toBeNull();
  });
});

describe("readFade", () => {
  it("counts the pictures between the ends when the browser draws enough of them", () => {
    const reading = readFade({ pictures: AT_60_HZ, transitions: [FADE_OUT], events: RAN }, 1, 0);
    expect(reading.judged).toBe(true);
    expect(reading.ran).toBe(true);
    expect(reading.between).toBeGreaterThanOrEqual(3);
    expect(reading.against).toEqual([]);
    expect(reading.last).toBe(0);
  });

  it("does not count them at the pace of a software renderer, where the transition itself is the proof", () => {
    for (const [shown, start] of [
      [AT_5_HZ, 320],
      [CI_RUNNER, 500],
    ] as const) {
      const reading = readFade(
        { pictures: shown, transitions: [fadeOut(start)], events: RAN },
        1,
        0,
      );
      expect(reading.judged, reading.why).toBe(false);
      expect(reading.ran).toBe(true);
      expect(reading.transition?.duration).toBe(200);
      expect(reading.last).toBe(0);
    }
  });

  it("does not count them where the browser stalls inside the fade, however fast it draws around it", () => {
    const stalled = pictures([
      [0, 1],
      [16, 1],
      [33, 1],
      [50, 0.698763],
      [210, 0.00117132],
      [226, 0],
      [243, 0],
    ]);
    const reading = readFade({ pictures: stalled, transitions: [fadeOut(34)], events: RAN }, 1, 0);
    expect(reading.expected).toBe(1);
    expect(reading.judged, reading.why).toBe(false);
    expect(reading.ran).toBe(true);
  });

  it("does not count the pictures read while the transition waited for its start time", () => {
    const waiting = pictures([
      [0, 0],
      [16, 0],
      [33, 0],
      [50, 0],
      [66, 0],
      [83, 0],
      [100, 0],
      [116, 0],
      [133, 0],
      [150, 0],
      [166, 1],
      [183, 1],
    ]).map((picture) => ({ ...picture, pending: picture.time > 0 && picture.time < 166 }));
    const reading = readFade(
      {
        pictures: waiting,
        transitions: [{ ...FADE_OUT, from: 0, to: 1, start: 10, duration: 150 }],
        events: [{ type: "transitionend", elapsed: 150 }],
      },
      0,
      1,
    );
    expect(reading.between).toBe(0);
    expect(reading.judged, reading.why).toBe(false);
    expect(reading.ran).toBe(true);
  });

  it("does not count them for a transition without a start", () => {
    const reading = readFade(
      { pictures: AT_60_HZ, transitions: [fadeOut(null)], events: RAN },
      1,
      0,
    );
    expect(reading.judged).toBe(false);
  });

  it("finds no fade where the opacity snaps without a transition", () => {
    const reading = readFade({ pictures: CI_RUNNER, transitions: [], events: [] }, 1, 0);
    expect(reading.transition).toBeNull();
    expect(reading.ran).toBe(false);
  });

  it("finds no fade where the transition runs the other way", () => {
    const reading = readFade(
      { pictures: AT_60_HZ, transitions: [{ ...FADE_OUT, from: 0, to: 1 }], events: RAN },
      1,
      0,
    );
    expect(reading.transition).toBeNull();
  });

  it("does not count a transition that is cancelled or ends early", () => {
    const cancelled = readFade(
      {
        pictures: AT_60_HZ,
        transitions: [FADE_OUT],
        events: [
          { type: "transitionrun", elapsed: 0 },
          { type: "transitioncancel", elapsed: 80 },
        ],
      },
      1,
      0,
    );
    expect(cancelled.ran).toBe(false);
    const early = readFade(
      {
        pictures: AT_60_HZ,
        transitions: [FADE_OUT],
        events: [{ type: "transitionend", elapsed: 120 }],
      },
      1,
      0,
    );
    expect(early.ran).toBe(false);
  });

  it("names the pictures that move against the fade", () => {
    const flicker = pictures([
      [0, 1],
      [16, 0.6],
      [32, 0.9],
      [48, 0.2],
      [64, 0],
    ]);
    const reading = readFade({ pictures: flicker, transitions: [FADE_OUT], events: RAN }, 1, 0);
    expect(reading.against).toEqual([2]);
  });

  it("reads a fade in from a pinned bar that was not yet in the page", () => {
    const reading = readFade(
      {
        pictures: pictures([
          [0, null],
          [16, 0],
          [32, 0.4],
          [48, 0.7],
          [64, 0.9],
          [80, 0.98],
          [96, 1],
        ]),
        transitions: [{ ...FADE_OUT, from: 0, to: 1, duration: 60, start: 10 }],
        events: [{ type: "transitionend", elapsed: 60 }],
      },
      0,
      1,
    );
    expect(reading.transition?.duration).toBe(60);
    expect(reading.ran).toBe(true);
    expect(reading.last).toBe(1);
    expect(reading.against).toEqual([]);
  });
});

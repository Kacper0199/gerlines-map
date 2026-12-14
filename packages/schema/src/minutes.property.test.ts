import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { trainedDelayMinutes, wholeDelayMinutes, wholeDelayMinutesOrNull } from "./minutes.ts";

const RUNS = { seed: 20_261_211, numRuns: 200 } as const;
const DAY_S = 86_400;

const wholeSeconds = fc.integer({ min: -2 * DAY_S, max: 2 * DAY_S });
const anySeconds = fc.oneof(
  wholeSeconds,
  fc.double({ min: -2 * DAY_S, max: 2 * DAY_S, noNaN: true }),
  fc.constantFrom(-0, -1e-300, -59.999, -60, -60.0001, 59.999, 60),
);

describe("wholeDelayMinutes, the shared minute rule", () => {
  it("truncates whole seconds toward zero", () => {
    fc.assert(
      fc.property(wholeSeconds, (seconds) => {
        const expected = seconds < 0 ? -Math.floor(-seconds / 60) : Math.floor(seconds / 60);
        expect(wholeDelayMinutes(seconds)).toBe(expected === 0 ? 0 : expected);
      }),
      RUNS,
    );
  });

  it("is never minus zero and keeps less than a minute behind the seconds, on their side of zero", () => {
    fc.assert(
      fc.property(anySeconds, (seconds) => {
        const minutes = wholeDelayMinutes(seconds);
        expect(Object.is(minutes, -0)).toBe(false);
        expect(Number.isInteger(minutes)).toBe(true);
        const rest = seconds - minutes * 60;
        expect(Math.abs(rest)).toBeLessThan(60);
        expect(rest === 0 || Math.sign(rest) === Math.sign(seconds)).toBe(true);
      }),
      RUNS,
    );
  });

  it("never falls as the delay grows", () => {
    fc.assert(
      fc.property(anySeconds, anySeconds, (a, b) => {
        const [low, high] = a <= b ? [a, b] : [b, a];
        expect(wholeDelayMinutes(low)).toBeLessThanOrEqual(wholeDelayMinutes(high));
      }),
      RUNS,
    );
  });

  it("is symmetric around zero", () => {
    fc.assert(
      fc.property(anySeconds, (seconds) => {
        expect(wholeDelayMinutes(-seconds)).toBe(-wholeDelayMinutes(seconds) + 0);
      }),
      RUNS,
    );
  });

  it("keeps a missing delay missing and reads a present one by the same rule", () => {
    fc.assert(
      fc.property(fc.option(anySeconds, { nil: undefined }), fc.boolean(), (seconds, asNull) => {
        const given = seconds === undefined && asNull ? null : seconds;
        expect(wholeDelayMinutesOrNull(given)).toBe(
          given === null || given === undefined ? null : wholeDelayMinutes(given),
        );
      }),
      RUNS,
    );
  });
});

describe("trainedDelayMinutes, the forecast table's minute", () => {
  it("rounds down, is never minus zero and never above the shown minute", () => {
    fc.assert(
      fc.property(anySeconds, (seconds) => {
        const minutes = trainedDelayMinutes(seconds);
        expect(Object.is(minutes, -0)).toBe(false);
        expect(minutes).toBe(Math.floor(seconds / 60) + 0);
        expect(minutes).toBeLessThanOrEqual(wholeDelayMinutes(seconds));
        expect(wholeDelayMinutes(seconds) - minutes).toBeLessThanOrEqual(1);
      }),
      RUNS,
    );
  });
});

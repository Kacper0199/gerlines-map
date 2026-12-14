import { describe, expect, it } from "vitest";
import type { Figures, ProfileLeg } from "./model.ts";
import { profileStrip, STRIP_MIN_SCALE_MINUTES } from "./strip.ts";

const known = (meanGainS: number, losing = 0, gaining = 0): Figures => ({
  status: "known",
  runs: 30,
  medianGainS: 0,
  p80GainS: 0,
  meanGainS,
  losing,
  gaining,
});
const MISSING: Figures = { status: "missing", runs: 2, reason: "too_few_runs" };

function leg(index: number, train: Figures, all: Figures = known(0)): ProfileLeg {
  return {
    index,
    from: `S${index}`,
    to: `S${index + 1}`,
    fromVertex: null,
    toVertex: null,
    train,
    all,
  };
}

describe("profileStrip", () => {
  it("draws the mean change up where the train loses time and down where it makes time up", () => {
    const strip = profileStrip([leg(0, known(120)), leg(1, known(-60))], "minutes");
    expect(strip.bars).toMatchObject([
      { leg: 0, status: "known", basis: "train", minutes: 2, up: 1, down: 0 },
      { leg: 1, status: "known", basis: "train", minutes: -1, up: 0, down: 0.5 },
    ]);
    expect(strip.scaleMinutes).toBe(2);
  });

  it("draws the share losing a minute up and the share making one up down, on a half or whole scale", () => {
    const strip = profileStrip(
      [leg(0, known(30, 0.4, 0.1)), leg(1, known(-20, 0.05, 0.25))],
      "shares",
    );
    expect(strip.shareCeiling).toBe(0.5);
    expect(strip.bars[0]).toMatchObject({ up: 0.8, down: 0.2 });
    expect(strip.bars[1]).toMatchObject({ up: 0.1, down: 0.5 });
    expect(profileStrip([leg(0, known(30, 0.7, 0))], "shares").shareCeiling).toBe(1);
  });

  it("keeps a leg without figures on either side a gap, never a bar of zero", () => {
    const strip = profileStrip([leg(0, MISSING, MISSING)], "minutes");
    expect(strip.bars).toEqual([{ leg: 0, status: "missing" }]);
    expect(strip.worst).toBeNull();
  });

  it("shows all trains in neutral where this train has too few runs, and counts those legs", () => {
    const strip = profileStrip(
      [leg(0, MISSING, known(90, 0.3, 0.1)), leg(1, known(60))],
      "minutes",
    );
    expect(strip.bars[0]).toMatchObject({ basis: "all", gain: 0, minutes: 1.5 });
    expect(strip.fallback).toEqual({ legs: 1, trainRuns: 2 });
    expect(strip.worst).toEqual({ leg: 1, minutes: 1 });
  });

  it("does not blow small values up: the scale is at least two minutes and at most the curtain's cap", () => {
    const small = profileStrip([leg(0, known(20)), leg(1, known(-10))], "minutes");
    expect(small.scaleMinutes).toBe(STRIP_MIN_SCALE_MINUTES);
    expect(small.bars[0]).toMatchObject({ up: 20 / 60 / 2 });
    const large = profileStrip([leg(0, known(30 * 60))], "minutes");
    expect(large.scaleMinutes).toBe(10);
    expect(large.bars[0]).toMatchObject({ up: 1 });
  });

  it("names the leg with the most time lost and the one with the most made up, from a whole minute", () => {
    const strip = profileStrip(
      [
        leg(0, known(59)),
        leg(1, known(180)),
        leg(2, known(90)),
        leg(3, known(-120)),
        leg(4, known(-30)),
      ],
      "minutes",
    );
    expect(strip.worst).toEqual({ leg: 1, minutes: 3 });
    expect(strip.best).toEqual({ leg: 3, minutes: -2 });
  });

  it("colours a bar by the difference to all trains, not by its own height", () => {
    const strip = profileStrip(
      [leg(0, known(180), known(180)), leg(1, known(60), known(-120))],
      "minutes",
    );
    expect(strip.bars[0]).toMatchObject({ gain: 0 });
    expect(strip.bars[1]).toMatchObject({ gain: 3 });
  });
});

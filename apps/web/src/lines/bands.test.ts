import type { ProfileDirection, ProfileSection } from "@gerlines/schema/line-runs";
import { describe, expect, it } from "vitest";
import { BAND_METRICS, bandsOf, tallestBand } from "./bands.ts";

const A = { stopPlaceId: "84892393-d4a0-58f6-8ebf-ffc0ea51c474", name: "A" };
const B = { stopPlaceId: "59d8d662-afe2-574a-bd61-fd06c6d1875c", name: "B" };

function section(index: number, over: Partial<ProfileSection>): ProfileSection {
  return {
    index,
    from: A,
    to: B,
    fromM: index * 1000,
    toM: (index + 1) * 1000,
    status: "known",
    runs: 40,
    medianChangeS: 0,
    p90ChangeS: 0,
    losingShare: 0,
    gainingShare: 0,
    meanChangeS: 0,
    medianDelayS: 0,
    speed: { scheduledKmh: 80, observedKmh: 80 },
    ...over,
  };
}

function direction(sections: ProfileSection[]): ProfileDirection {
  return { direction: 0, from: A, to: B, lengthM: sections.length * 1000, sections };
}

const MISSING = section(2, {
  status: "too_few_runs",
  runs: 7,
  medianChangeS: null,
  p90ChangeS: null,
  losingShare: null,
  gainingShare: null,
  meanChangeS: null,
  medianDelayS: null,
  speed: { scheduledKmh: null, observedKmh: null },
});

describe("bandsOf", () => {
  it("offers two measures: shares of runs and the mean minutes", () => {
    expect(BAND_METRICS).toEqual(["shares", "minutes"]);
  });

  it("stands the share losing up and hangs the share making up down, on one scale", () => {
    const set = bandsOf(
      direction([
        section(0, { losingShare: 0.04, gainingShare: 0.3 }),
        section(1, { losingShare: 0.2, gainingShare: 0.44 }),
        section(2, { losingShare: 0.4, gainingShare: 0 }),
        section(3, { losingShare: 0.84, gainingShare: 0.05 }),
      ]),
      "shares",
    );
    expect(set.ceiling).toBe(1);
    expect(set.bands.map((band) => band.height)).toEqual([0.04, 0.2, 0.4, 0.84]);
    expect(set.bands.map((band) => band.depth)).toEqual([0.3, 0.44, 0, 0.05]);
    expect(set.bands.map((band) => band.tone)).toEqual([1, 1, 2, 3]);
    expect(set.bands.map((band) => band.downTone)).toEqual([-2, -2, 0, -1]);
  });

  it("stands the map wall for the share that dominates, red where more runs lose and blue where more make up", () => {
    const set = bandsOf(
      direction([
        section(0, { losingShare: 0.2, gainingShare: 0.44 }),
        section(1, { losingShare: 0.4, gainingShare: 0.1 }),
        section(2, { losingShare: 0, gainingShare: 0.01 }),
        section(3, { losingShare: 0, gainingShare: 0 }),
      ]),
      "shares",
    );
    expect(set.bands.map((band) => band.wallTone)).toEqual([-2, 2, -1, 0]);
    expect(set.bands[0]?.wall).toBeCloseTo(0.88, 6);
    expect(set.bands[1]?.wall).toBeCloseTo(0.8, 6);
    expect(set.bands[3]?.wall).toBe(0);
  });

  it("scales the shares to half when no section passes 50 %, so a line of small shares still reads", () => {
    const set = bandsOf(
      direction([
        section(0, { losingShare: 0.43, gainingShare: 0 }),
        section(1, { losingShare: 0.1, gainingShare: 0.25 }),
      ]),
      "shares",
    );
    expect(set.ceiling).toBe(0.5);
    expect(set.bands[0]?.height).toBeCloseTo(0.86, 6);
    expect(set.bands[1]?.depth).toBeCloseTo(0.5, 6);
    expect(set.bands[0]?.tone).toBe(2);
  });

  it("gives any share above zero at least the lightest step of its colour, never the grey of no change", () => {
    const set = bandsOf(
      direction([section(0, { losingShare: 0.02, gainingShare: 0.03 })]),
      "shares",
    );
    expect(set.bands[0]).toMatchObject({ tone: 1, downTone: -1 });
  });

  it("draws the mean change up when time is lost and down when it is made up, to a ceiling of 1, 2 or 5 minutes", () => {
    const set = bandsOf(
      direction([
        section(0, { meanChangeS: 45 }),
        section(1, { meanChangeS: -79 }),
        section(2, { meanChangeS: 0 }),
      ]),
      "minutes",
    );
    expect(set.ceiling).toBe(120);
    expect(set.bands[0]).toMatchObject({ value: 45, depth: 0, tone: 1 });
    expect(set.bands[0]?.height).toBeCloseTo(45 / 120, 6);
    expect(set.bands[1]).toMatchObject({
      value: -79,
      height: 0,
      tone: -1,
      downTone: -1,
      wallTone: -1,
    });
    expect(set.bands[1]?.depth).toBeCloseTo(79 / 120, 6);
    expect(set.bands[1]?.wall).toBeCloseTo(79 / 120, 6);
    expect(set.bands[2]).toMatchObject({ height: 0, depth: 0, tone: 0 });
    expect(bandsOf(direction([section(0, { meanChangeS: 20 })]), "minutes").ceiling).toBe(60);
    expect(bandsOf(direction([section(0, { meanChangeS: 900 })]), "minutes").ceiling).toBe(300);
  });

  it("keeps every fact of a section for the readout, whatever the measure", () => {
    const set = bandsOf(
      direction([
        section(0, {
          losingShare: 0.2,
          gainingShare: 0.44,
          meanChangeS: -79,
          speed: { scheduledKmh: 99.6, observedKmh: 99.6 },
        }),
      ]),
      "minutes",
    );
    expect(set.bands[0]).toMatchObject({
      losing: 0.2,
      gaining: 0.44,
      meanS: -79,
      scheduledKmh: 99.6,
    });
  });

  it("reads an answer without the newer fields as missing, never as zero", () => {
    const old = section(0, { losingShare: 0.3 });
    delete (old as { gainingShare?: number | null }).gainingShare;
    delete (old as { meanChangeS?: number | null }).meanChangeS;
    expect(bandsOf(direction([old]), "shares").bands[0]).toMatchObject({
      height: 0.6,
      depth: null,
    });
    expect(bandsOf(direction([old]), "minutes").bands[0]).toMatchObject({
      value: null,
      height: null,
    });
  });

  it("keeps a section without enough runs free of every figure", () => {
    for (const metric of BAND_METRICS) {
      const set = bandsOf(direction([section(0, {}), section(1, {}), MISSING]), metric);
      expect(set.known).toBe(2);
      expect(set.bands[2]).toMatchObject({
        status: "too_few_runs",
        runs: 7,
        value: null,
        height: null,
        depth: null,
        tone: null,
      });
    }
  });
});

describe("tallestBand", () => {
  it("is the tallest wall, the earlier one on a tie", () => {
    const set = bandsOf(
      direction([
        section(0, { losingShare: 0.3 }),
        section(1, { losingShare: 0.6 }),
        section(2, { losingShare: 0.6 }),
      ]),
      "shares",
    );
    expect(tallestBand(set)?.index).toBe(1);
  });

  it("is null when no section has figures", () => {
    expect(tallestBand(bandsOf(direction([MISSING]), "shares"))).toBeNull();
  });
});

import type { ProfileDirection, ProfileSection } from "@gerlines/schema/line-runs";
import { type GainClass, gainClass } from "../profile/scale.ts";

/** What a band along the line stands for; the first one is the view's opening measure. */
export const BAND_METRICS = ["shares", "minutes"] as const;
export type BandMetric = (typeof BAND_METRICS)[number];

/** The share a full bar stands for: half when no section passes it, else every run. */
export const SHARE_CEILINGS = [0.5, 1] as const;
/** The mean change a full bar stands for: the first of these that holds the largest section. */
export const MINUTES_CEILINGS_S = [60, 120, 300] as const;
/** Shares of runs from which the tone steps up; any share above zero takes at least the lightest step. */
export const LOSING_STEPS = [0, 0.25, 0.5] as const;

export type BandStatus = ProfileSection["status"];

export interface Band {
  readonly index: number;
  readonly from: string;
  readonly to: string;
  readonly fromId: string;
  readonly toId: string;
  readonly fromM: number | null;
  readonly toM: number | null;
  readonly status: BandStatus;
  readonly runs: number;
  /** The measure's own value: the share losing time, or the mean change in seconds; null without figures. */
  readonly value: number | null;
  /** Bar height above the baseline from 0 to 1 of the ceiling; null where nothing is drawn. */
  readonly height: number | null;
  /** Bar depth below the baseline, time made up, from 0 to 1 of the ceiling; null where it is not known. */
  readonly depth: number | null;
  /** Red loses, grey holds, blue gains, on the scale of the train profile; blue when a section only makes up time. */
  readonly tone: GainClass | null;
  readonly downTone: GainClass | null;
  /** The wall on the map: the share or mean that dominates, from 0 to 1 of the ceiling; null without figures. */
  readonly wall: number | null;
  /** Red where more runs lose time, blue where more make it up. */
  readonly wallTone: GainClass | null;
  readonly losing: number | null;
  readonly gaining: number | null;
  readonly meanS: number | null;
  readonly scheduledKmh: number | null;
}

export interface BandSet {
  readonly metric: BandMetric;
  /** The value a bar of full height stands for, in the measure's unit. */
  readonly ceiling: number;
  readonly bands: readonly Band[];
  readonly known: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

type Step = 0 | 1 | 2 | 3;

function shareTone(share: number): Step {
  if (share >= LOSING_STEPS[2]) return 3;
  if (share >= LOSING_STEPS[1]) return 2;
  if (share > LOSING_STEPS[0]) return 1;
  return 0;
}

const negative = (step: Step): GainClass => (step === 0 ? 0 : (-step as GainClass));

function minutesCeiling(sections: readonly ProfileSection[]): number {
  const largest = Math.max(0, ...sections.map((section) => Math.abs(section.meanChangeS ?? 0)));
  return MINUTES_CEILINGS_S.find((ceiling) => largest <= ceiling) ?? MINUTES_CEILINGS_S[2];
}

type Figures = Pick<Band, "value" | "height" | "depth" | "tone" | "downTone" | "wall" | "wallTone">;

const NO_FIGURES: Figures = {
  value: null,
  height: null,
  depth: null,
  tone: null,
  downTone: null,
  wall: null,
  wallTone: null,
};

function shareCeiling(sections: readonly ProfileSection[]): number {
  const largest = Math.max(
    0,
    ...sections.map((section) => Math.max(section.losingShare ?? 0, section.gainingShare ?? 0)),
  );
  return SHARE_CEILINGS.find((ceiling) => largest <= ceiling) ?? SHARE_CEILINGS[1];
}

function shareFigures(section: ProfileSection, ceiling: number): Figures {
  const losing = section.losingShare;
  if (losing === null) return NO_FIGURES;
  const gaining = section.gainingShare ?? null;
  const up = shareTone(losing);
  const down = gaining === null ? 0 : negative(shareTone(gaining));
  const gains = gaining !== null && gaining > losing;
  return {
    value: losing,
    height: clamp01(losing / ceiling),
    depth: gaining === null ? null : clamp01(gaining / ceiling),
    tone: up,
    downTone: down,
    wall: clamp01((gains ? (gaining as number) : losing) / ceiling),
    wallTone: gains ? down : up,
  };
}

function minuteFigures(section: ProfileSection, ceiling: number): Figures {
  const mean = section.meanChangeS ?? null;
  if (mean === null) return NO_FIGURES;
  const tone = gainClass(mean / 60);
  return {
    value: mean,
    height: clamp01(Math.max(0, mean) / ceiling),
    depth: clamp01(Math.max(0, -mean) / ceiling),
    tone,
    downTone: mean < 0 ? tone : 0,
    wall: clamp01(Math.abs(mean) / ceiling),
    wallTone: tone,
  };
}

/** The bands of one direction for one measure, section by section in running order. */
export function bandsOf(direction: ProfileDirection, metric: BandMetric): BandSet {
  const ceiling =
    metric === "shares" ? shareCeiling(direction.sections) : minutesCeiling(direction.sections);
  const bands = direction.sections.map((section): Band => {
    const known = section.status === "known";
    const figures = !known
      ? NO_FIGURES
      : metric === "shares"
        ? shareFigures(section, ceiling)
        : minuteFigures(section, ceiling);
    return {
      index: section.index,
      from: section.from.name,
      to: section.to.name,
      fromId: section.from.stopPlaceId,
      toId: section.to.stopPlaceId,
      fromM: section.fromM,
      toM: section.toM,
      status: section.status,
      runs: section.runs,
      losing: known ? section.losingShare : null,
      gaining: known ? (section.gainingShare ?? null) : null,
      meanS: known ? (section.meanChangeS ?? null) : null,
      scheduledKmh: section.speed.scheduledKmh,
      ...figures,
    };
  });
  return { metric, ceiling, bands, known: bands.filter((band) => band.height !== null).length };
}

/** The section that stands out: the tallest bar, the earlier one on a tie; null when no section has figures. */
export function tallestBand(set: BandSet): Band | null {
  let tallest: Band | null = null;
  for (const band of set.bands) {
    if (band.height === null) continue;
    if (tallest === null || band.height > (tallest.height as number)) tallest = band;
  }
  return tallest;
}

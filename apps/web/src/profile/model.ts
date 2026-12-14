import type { StatsTrainSegments } from "@gerlines/schema/stats";
import { CURTAIN_CAP_MINUTES, curtainMinutes, type GainClass, gainClass } from "./scale.ts";

/** What the strip of the card stands for: the mean change in minutes, or the shares losing and making up a minute. */
export type Quantile = "minutes" | "shares";

export type MissingReason = "no_runs" | "too_few_runs" | "no_gains" | "not_in_profile";

export interface KnownFigures {
  readonly status: "known";
  readonly runs: number;
  readonly medianGainS: number;
  readonly p80GainS: number;
  readonly meanGainS: number;
  /** Share of runs that lose a minute or more on the leg. */
  readonly losing: number;
  /** Share of runs that make up more than a minute: the bins that end at minus one minute or below. */
  readonly gaining: number;
}

export interface MissingFigures {
  readonly status: "missing";
  readonly runs: number;
  readonly reason: MissingReason;
}

export type Figures = KnownFigures | MissingFigures;

/** One leg between two consecutive stops of the train, with the profile figures the API holds for that pair of places. */
export interface ProfileLeg {
  readonly index: number;
  readonly from: string;
  readonly to: string;
  /** Position of the stop on the drawn route as a fractional vertex index, null while the route is not placed. */
  readonly fromVertex: number | null;
  readonly toVertex: number | null;
  readonly train: Figures;
  readonly all: Figures;
}

/** What the map draws of the profile: the legs with their figures and the quantile the colour and the curtain follow. */
export interface ProfileOverlay {
  readonly legs: readonly ProfileLeg[];
  readonly quantile: Quantile;
}

/** The leg under the pointer, in pixels of the map container. */
export interface ProfileHover {
  readonly leg: number;
  readonly x: number;
  readonly y: number;
}

export interface StopRef {
  readonly stopPlaceId: string;
  readonly name: string;
  /** Every scheduled and predicted arrival and departure of the stop in Unix seconds, each once. */
  readonly times?: readonly number[];
  readonly cancelled?: boolean;
}

export interface BuiltProfile {
  readonly legs: readonly ProfileLeg[];
  /** Whether every stop has a position on the drawn route. */
  readonly placed: boolean;
  /**
   * Legs the answer holds under the same two station names but other station ids. They stay without figures, since
   * a name is not an identity; the card says how many there are.
   */
  readonly sameNameOtherIds: number;
}

type ApiFigures = StatsTrainSegments["segments"][number]["train"];
type GainBins = StatsTrainSegments["gainBins"];

const MINUTE_S = 60;

function sharesOf(counts: readonly number[], bins: GainBins): { losing: number; gaining: number } {
  let total = 0;
  let losing = 0;
  let gaining = 0;
  counts.forEach((count, index) => {
    const bin = bins[index];
    total += count;
    if (!bin) return;
    if (bin.fromS !== null && bin.fromS >= MINUTE_S) losing += count;
    if (bin.toS !== null && bin.toS <= -MINUTE_S) gaining += count;
  });
  return total === 0
    ? { losing: 0, gaining: 0 }
    : { losing: losing / total, gaining: gaining / total };
}

function figuresOf(api: ApiFigures, bins: GainBins): Figures {
  return api.status === "known"
    ? {
        status: "known",
        runs: api.runs,
        medianGainS: api.medianGainS,
        p80GainS: api.p80GainS,
        meanGainS: api.meanGainS,
        ...sharesOf(api.gainCounts, bins),
      }
    : { status: "missing", runs: api.runs, reason: api.reason };
}

const NOT_IN_PROFILE: MissingFigures = { status: "missing", runs: 0, reason: "not_in_profile" };

function indexOf(answer: StatsTrainSegments) {
  const byPair = new Map<string, StatsTrainSegments["segments"][number]>();
  const byNames = new Set<string>();
  for (const segment of answer.segments) {
    const key = `${segment.from.id}|${segment.to.id}`;
    if (!byPair.has(key)) byPair.set(key, segment);
    byNames.add(`${segment.from.name}|${segment.to.name}`);
  }
  return { byPair, byNames };
}

/**
 * The legs of the train's stop list matched to the answer by the ids of the two stop places. A pair the
 * answer does not hold stays a leg without figures: the profile never fills a gap with a neighbour.
 */
export function buildProfileLegs(
  stops: readonly StopRef[],
  answer: StatsTrainSegments,
  stopVertices: Float32Array | undefined,
): BuiltProfile {
  const { byPair, byNames } = indexOf(answer);
  const placed = stopVertices !== undefined && stopVertices.length === stops.length;
  const legs: ProfileLeg[] = [];
  let sameNameOtherIds = 0;
  for (let index = 0; index + 1 < stops.length; index++) {
    const from = stops[index] as StopRef;
    const to = stops[index + 1] as StopRef;
    const segment = byPair.get(`${from.stopPlaceId}|${to.stopPlaceId}`);
    if (!segment && byNames.has(`${from.name}|${to.name}`)) sameNameOtherIds++;
    legs.push({
      index,
      from: from.name,
      to: to.name,
      fromVertex: placed ? (stopVertices[index] as number) : null,
      toVertex: placed ? (stopVertices[index + 1] as number) : null,
      train: segment ? figuresOf(segment.train, answer.gainBins) : NOT_IN_PROFILE,
      all: segment ? figuresOf(segment.all, answer.gainBins) : NOT_IN_PROFILE,
    });
  }
  return { legs, placed, sameNameOtherIds };
}

export type LegMeasure =
  | {
      readonly status: "known";
      /** Whose figures the leg shows: this train's, or all trains' where this train has too few runs. */
      readonly basis: "train" | "all";
      readonly trainRuns: number;
      /** Mean change of the shown figures in seconds. */
      readonly trainS: number;
      readonly allS: number;
      readonly differenceMinutes: number;
      readonly gain: GainClass;
      readonly curtainMinutes: number;
      readonly losing: number;
      readonly gaining: number;
    }
  | {
      readonly status: "missing";
      readonly side: "train" | "all";
      readonly reason: MissingReason;
      readonly runs: number;
    };

/**
 * The colour class and curtain height of a leg by the mean change, which a median of whole minutes hides. Where this
 * train has too few runs the leg shows all trains in neutral, so a train of one run still has a profile; missing only
 * when all trains have no figures either.
 */
export function legMeasure(leg: ProfileLeg): LegMeasure {
  const all = leg.all.status === "known" ? leg.all : null;
  if (leg.train.status === "missing" && all === null) {
    return { status: "missing", side: "train", reason: leg.train.reason, runs: leg.train.runs };
  }
  if (all === null) {
    const side = leg.all as MissingFigures;
    return { status: "missing", side: "all", reason: side.reason, runs: side.runs };
  }
  const own = leg.train.status === "known" ? leg.train : null;
  const shown = own ?? all;
  const differenceMinutes = own === null ? 0 : (own.meanGainS - all.meanGainS) / 60;
  return {
    status: "known",
    basis: own === null ? "all" : "train",
    trainRuns: leg.train.runs,
    trainS: shown.meanGainS,
    allS: all.meanGainS,
    differenceMinutes,
    gain: own === null ? 0 : gainClass(differenceMinutes),
    curtainMinutes: Math.min(CURTAIN_CAP_MINUTES, curtainMinutes(shown.meanGainS)),
    losing: shown.losing,
    gaining: shown.gaining,
  };
}

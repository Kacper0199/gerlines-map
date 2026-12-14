import { TrainCategory } from "@gerlines/schema";
import type { AnswerSource } from "@gerlines/schema/sources";
import {
  STATS_MAX_DAYS,
  type StatsDay,
  type StatsDelayBin,
  type StatsFreshness,
  type StatsOperator,
  type StatsSummary,
} from "@gerlines/schema/stats";
import { z } from "zod";
import { berlinTimeOrNull, percent, tenthMinutes } from "../format.ts";
import type { HandleRegistry } from "../ledger.ts";
import { table } from "../table.ts";
import { name, ownText } from "../text.ts";
import type { SourcePart } from "../tool.ts";
import {
  berlinInstant,
  blockSources,
  count,
  minutes,
  operatorHandle,
  percentage,
  SOURCES,
  serviceDay,
  thirdPartyName,
} from "./common.ts";

export const STATS_DAYS_SHOWN = 31;

const share = percentage.nullable();
const delay = minutes.nullable();

export const periodInput = {
  from: z.iso
    .date()
    .optional()
    .describe("First Berlin service day, YYYY-MM-DD; the same as to when left out"),
  to: z.iso
    .date()
    .optional()
    .describe(
      `Last Berlin service day, inclusive; today when left out. At most ${STATS_MAX_DAYS} days`,
    ),
  categories: z
    .array(TrainCategory)
    .min(1)
    .max(9)
    .optional()
    .describe("Only trains of these categories; all when left out"),
};

/** The days between two service days, both included. */
export function daysBetween(from: string, to: string): number {
  return (
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  );
}

export function periodIssues(input: {
  from?: string | undefined;
  to?: string | undefined;
}): string | null {
  if (input.from !== undefined && input.to !== undefined) {
    if (input.from > input.to) return "from must not be after to";
    if (daysBetween(input.from, input.to) > STATS_MAX_DAYS)
      return `a period covers at most ${STATS_MAX_DAYS} days`;
  }
  return null;
}

export function periodQuery(input: {
  from?: string | undefined;
  to?: string | undefined;
  categories?: readonly string[] | undefined;
}): URLSearchParams {
  const query = new URLSearchParams();
  if (input.from) query.set("from", input.from);
  if (input.to) query.set("to", input.to);
  if (input.categories) query.set("category", [...new Set(input.categories)].join(","));
  return query;
}

export const Summary = z.strictObject({
  stops: count.describe("Scheduled stops in scope"),
  cancelled: count,
  additional: count.describe("Stops added to the timetable"),
  noData: count.describe("Stops without any observation"),
  observed: count,
  observedArrivals: count.describe("Arrivals with an observed delay, the base of punctuality"),
  punctual6Percent: share.describe("Observed arrivals less than 6 minutes late, DB's rule"),
  punctual16Percent: share.describe("Observed arrivals less than 16 minutes late"),
  cancelledPercent: share,
  meanDelayMinutes: delay,
  medianDelayMinutes: delay,
  p90DelayMinutes: delay.describe("9 in 10 observed arrivals are at most this late"),
  maxDelayMinutes: delay,
  platformChanged: count,
  observedCarried: count.describe("Observations carried from the last report of a feed"),
  observedPropagated: count.describe("Observations propagated from an earlier stop"),
});

export const ShortSummary = z.strictObject({
  stops: count,
  cancelled: count,
  observedArrivals: count,
  punctual6Percent: share,
  punctual16Percent: share,
  cancelledPercent: share,
  meanDelayMinutes: delay,
  medianDelayMinutes: delay,
});

export function summaryOf(summary: StatsSummary): z.infer<typeof Summary> {
  return {
    stops: summary.stops,
    cancelled: summary.cancelled,
    additional: summary.additional,
    noData: summary.noData,
    observed: summary.observed,
    observedArrivals: summary.observedArrivals,
    punctual6Percent: percent(summary.punctual6),
    punctual16Percent: percent(summary.punctual16),
    cancelledPercent: percent(summary.cancelledShare),
    meanDelayMinutes: tenthMinutes(summary.meanDelayS),
    medianDelayMinutes: tenthMinutes(summary.medianDelayS),
    p90DelayMinutes: tenthMinutes(summary.p90DelayS),
    maxDelayMinutes: tenthMinutes(summary.maxDelayS),
    platformChanged: summary.platformChanged,
    observedCarried: summary.observedCarried,
    observedPropagated: summary.observedPropagated,
  };
}

export function shortSummaryOf(summary: StatsSummary): z.infer<typeof ShortSummary> {
  return {
    stops: summary.stops,
    cancelled: summary.cancelled,
    observedArrivals: summary.observedArrivals,
    punctual6Percent: percent(summary.punctual6),
    punctual16Percent: percent(summary.punctual16),
    cancelledPercent: percent(summary.cancelledShare),
    meanDelayMinutes: tenthMinutes(summary.meanDelayS),
    medianDelayMinutes: tenthMinutes(summary.medianDelayS),
  };
}

export const DayRow = z.strictObject({
  day: serviceDay,
  stops: count,
  cancelled: count,
  observedArrivals: count,
  punctual6Percent: share,
  punctual16Percent: share,
  meanDelayMinutes: delay,
});

export const DaysBlock = z.strictObject({
  total: count,
  shownFrom: serviceDay.nullable(),
  table: table(DayRow, STATS_DAYS_SHOWN),
});

export function dayRowOf(day: StatsDay): z.infer<typeof DayRow> {
  return {
    day: day.day,
    stops: day.stops,
    cancelled: day.cancelled,
    observedArrivals: day.observedArrivals,
    punctual6Percent: percent(day.punctual6),
    punctual16Percent: percent(day.punctual16),
    meanDelayMinutes: tenthMinutes(day.meanDelayS),
  };
}

export function daysOf(days: readonly StatsDay[]): z.infer<typeof DaysBlock> {
  const rows = days.slice(-STATS_DAYS_SHOWN).map(dayRowOf);
  return { total: days.length, shownFrom: rows[0]?.day ?? null, table: rows };
}

export const HistogramBin = z.strictObject({
  fromMinutes: minutes.nullable().describe("Lower bound, included; null is open"),
  toMinutes: minutes.nullable().describe("Upper bound, excluded; null is open"),
  count,
});

export function histogramOf(bins: readonly StatsDelayBin[]): z.infer<typeof HistogramBin>[] {
  return bins.map((bin) => ({
    fromMinutes: bin.fromS === null ? null : bin.fromS / 60,
    toMinutes: bin.toS === null ? null : bin.toS / 60,
    count: bin.count,
  }));
}

export const Freshness = z.strictObject({
  refreshedAt: berlinInstant.nullable(),
  maxLagMinutes: count,
  note: ownText(300),
});

export function freshnessOf(freshness: StatsFreshness): z.infer<typeof Freshness> {
  return {
    refreshedAt: berlinTimeOrNull(freshness.refreshedAt),
    maxLagMinutes: freshness.maxLagMinutes,
    note: freshness.note,
  };
}

/** The provenance of a statistic: its refresh time and the sources block of the answer. */
export function statsSource(
  freshness: StatsFreshness,
  block: readonly AnswerSource[] | undefined,
): SourcePart {
  return {
    dataTime: berlinTimeOrNull(freshness.refreshedAt),
    dataTimeKind: freshness.refreshedAt === null ? "none" : "statistics_refreshed",
    ...blockSources(block, SOURCES.statistics),
  };
}

export const OperatorRef = z.strictObject({
  operator: operatorHandle,
  name: thirdPartyName.nullable(),
});

export function operatorRef(
  operator: StatsOperator | null,
  ledger: HandleRegistry,
): z.infer<typeof OperatorRef> | null {
  if (operator === null) return null;
  const label = name(operator.name ?? operator.id);
  return {
    operator: ledger.register({ kind: "operator", id: operator.id, label }),
    name: operator.name === null ? null : label,
  };
}

export const Period = z.strictObject({ from: serviceDay, to: serviceDay, days: count });

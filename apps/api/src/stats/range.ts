import type { RollupBefore } from "@gerlines/db";
import { addDays, localDate, TIMETABLE_TIME_ZONE } from "@gerlines/schema/service-day";
import type { StatsRange } from "./service.ts";

const berlinHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIMETABLE_TIME_ZONE,
  hour: "2-digit",
  hourCycle: "h23",
});

/** Trains of a service day run on after midnight; from this hour of the next day the leg rollups count it as over. */
const SERVICE_DAY_OVER_HOUR = 6;

/**
 * `range` cut at the whole Berlin hour of `at` when it reaches into that day or the one before, whose trains still run
 * after midnight; a period that ended earlier is whole.
 */
export function cutRange(range: StatsRange, at: number): StatsRange {
  const day = localDate(at);
  if (range.to < addDays(day, -1)) return range;
  const before: RollupBefore = { day, hour: Number(berlinHour.format(at)) };
  return { ...range, before };
}

/**
 * The service days of `range` that were over at its `before`, for figures that are stored per whole day; null when
 * none was.
 */
export function finishedDays({ before, ...range }: StatsRange): StatsRange | null {
  if (!before) return range;
  const last = addDays(before.day, before.hour < SERVICE_DAY_OVER_HOUR ? -2 : -1);
  if (range.from > last) return null;
  return range.to > last ? { ...range, to: last } : range;
}

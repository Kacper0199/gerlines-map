import type { OutlookCopy } from "@gerlines/i18n/outlook";
import type { DisruptionDuration } from "@gerlines/schema/outlooks";

export type DurationClass = DisruptionDuration["classes"][number];

const HOUR = 60;
const MINUTES_UP_TO = 120;

/** Minutes up to two hours, then hours and minutes. */
export function timeText(minutes: number, copy: OutlookCopy["time"]): string {
  if (minutes < MINUTES_UP_TO) return copy.min(String(minutes));
  const hours = String(Math.floor(minutes / HOUR));
  const rest = minutes % HOUR;
  return rest === 0 ? copy.h(hours) : copy.hmin(hours, String(rest));
}

/** The causes by how many disruptions were counted, the groups of causes apart. */
export function durationLists(classes: readonly DurationClass[]): {
  causes: DurationClass[];
  families: DurationClass[];
} {
  const byRuns = [...classes].sort((a, b) => b.episodes - a.episodes || a.id.localeCompare(b.id));
  return {
    causes: byRuns.filter((entry) => entry.level === "cause"),
    families: byRuns.filter((entry) => entry.level === "family"),
  };
}

/** The curve's points up to `limit` minutes, with one more on the limit so the line reaches the edge. */
export function curveUntil(
  survival: DurationClass["survival"],
  limit: number,
): { minutes: number; share: number }[] {
  const inside = survival.filter((point) => point.minutes <= limit);
  const before = inside.at(-1);
  const after = survival.find((point) => point.minutes > limit);
  if (before === undefined || after === undefined || before.minutes === limit) return [...inside];
  const part = (limit - before.minutes) / (after.minutes - before.minutes);
  return [...inside, { minutes: limit, share: before.share + (after.share - before.share) * part }];
}

import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { STATS_PATHS, STATS_RHYTHM_MAX_DAYS, StatsRhythm } from "@gerlines/schema/stats";
import type { ReactNode } from "react";
import { useShownTime } from "../layers/shown-time.ts";
import { DelayRiver } from "./charts/DelayRiver.tsx";
import { hourName } from "./charts/HourChart.tsx";
import { WeekGrid } from "./charts/WeekGrid.tsx";
import { DataTable } from "./DataTable.tsx";
import { numberFormat, weekdayName } from "./format.ts";
import { percentOf } from "./model.ts";
import { ResourceLoading } from "./ResourceState.tsx";
import { riverHours, weekCells } from "./rhythm-model.ts";
import { Section } from "./Section.tsx";
import { instantFor, type StatsData } from "./stats-client.ts";
import { useResource } from "./use-resource.ts";
import { STATS_STEP_MS } from "./use-stats.ts";

type OverviewData = Extract<StatsData, { kind: "network" | "land" | "station" }>;

export function rhythmUrl(data: OverviewData, shownMs: number | null = null): string | null {
  if (data.period.days > STATS_RHYTHM_MAX_DAYS) return null;
  const { from, to } = data.period;
  const query = new URLSearchParams({ from, to, ...instantFor(data.period, shownMs) });
  if (data.kind === "land") query.set("land", data.land.code);
  if (data.kind === "station") query.set("station", data.station.id);
  return `${STATS_PATHS.rhythm}?${query}`;
}

/**
 * When trains run late: one day as a stream of late arrivals, more days as a grid of weekday and hour. The plain hour
 * chart (`fallback`) stands in for a period the hours are not served for, or when they could not be read.
 */
export function RhythmSection({
  data,
  tables,
  fallback,
}: {
  data: OverviewData;
  tables: boolean;
  fallback: ReactNode;
}) {
  const { outlook, delay } = useOutlookCopy();
  const locale = useLocale();
  const { view } = useResource(rhythmUrl(data, useShownTime(STATS_STEP_MS)), StatsRhythm);
  const count = numberFormat(locale, 0);
  const { rhythm } = outlook;
  const oneDay = data.period.days === 1;
  if (view.state === "idle" || view.state === "failed") return fallback;
  if (view.state === "loading") {
    return (
      <Section title={oneDay ? rhythm.river : rhythm.grid}>
        <ResourceLoading />
      </Section>
    );
  }
  const { cells } = view.data;
  if (cells.every((cell) => cell.observedArrivals === 0)) return null;
  if (!oneDay) {
    const week = weekCells(cells);
    const covered = new Set(cells.map((cell) => cell.day)).size;
    return (
      <Section title={rhythm.grid} info={rhythm.gridNote}>
        {tables ? (
          <DataTable
            caption={rhythm.grid}
            head={[rhythm.weekday, rhythm.punctual, rhythm.observed, rhythm.days]}
            rows={week.map((cell) => [
              `${weekdayName(cell.weekday, locale, "short")} ${hourName(cell.hour)}`,
              percentOf(cell.share, locale) ?? delay.noData,
              count.format(cell.observed),
              String(cell.days),
            ])}
          />
        ) : (
          <WeekGrid cells={week} />
        )}
        {covered < data.period.days ? (
          <p className="type-caption text-ink-muted">
            {rhythm.covered(String(covered), String(data.period.days))}
          </p>
        ) : null}
      </Section>
    );
  }
  const hours = riverHours(cells).slice(0, view.data.before?.hour);
  return (
    <Section title={rhythm.river} info={rhythm.riverNote}>
      {tables ? (
        <DataTable
          caption={rhythm.river}
          head={[rhythm.hour, rhythm.late6, rhythm.late16, rhythm.cancelled]}
          rows={hours.map((entry) => [
            hourName(entry.hour),
            count.format(entry.late6),
            count.format(entry.late16),
            count.format(entry.cancelled),
          ])}
        />
      ) : (
        <DelayRiver hours={hours} />
      )}
    </Section>
  );
}

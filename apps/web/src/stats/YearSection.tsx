import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { NETWORK_OUTLOOK_PATH, NetworkOutlook } from "@gerlines/schema/outlooks";
import { Skeleton } from "@gerlines/ui";
import { type ReactNode, useRef } from "react";
import type { StatsArea } from "./area.ts";
import { YearCalendar } from "./charts/YearCalendar.tsx";
import { DataTable } from "./DataTable.tsx";
import { formatDay, numberFormat } from "./format.ts";
import { percentOf } from "./model.ts";
import { addDays } from "./periods.ts";
import { ResourceFailed, ResourceLoading } from "./ResourceState.tsx";
import { type YearDay, yearDays, yearValues } from "./rhythm-model.ts";
import { InfoText, Section } from "./Section.tsx";
import { useStatsStore } from "./store.ts";
import { useResource } from "./use-resource.ts";
import { useSeen } from "./use-seen.ts";
import { useStats } from "./use-stats.ts";

const YEAR_DAYS = 366;

function Year({
  days,
  values,
  held,
  last,
  tables,
  info,
}: {
  days: readonly string[];
  values: ReadonlyMap<string, YearDay>;
  held: readonly YearDay[];
  last: string;
  tables: boolean;
  info: ReactNode;
}) {
  const { outlook, stats } = useOutlookCopy();
  const locale = useLocale();
  const setPeriod = useStatsStore((state) => state.setPeriod);
  const title = outlook.year.title;
  const shown = days.filter((day) => day <= last);
  const worst = [...held].sort((a, b) => a.share - b.share)[0];
  const sourceName = (source: "own" | "finals") =>
    source === "own" ? outlook.year.own : outlook.year.finals;
  return (
    <Section title={title} info={info}>
      {tables ? (
        <DataTable
          caption={title}
          head={[
            stats.table.day,
            stats.punctual.title,
            stats.fact.observedArrivals,
            outlook.year.source,
          ]}
          rows={held.map((value) => [
            formatDay(value.day, locale),
            percentOf(value.share, locale) ?? "",
            numberFormat(locale, 0).format(value.arrivals),
            sourceName(value.source),
          ])}
        />
      ) : (
        <YearCalendar
          days={days}
          values={values}
          last={last}
          onPick={(day) => {
            if (values.get(day)?.source === "own") {
              setPeriod({ kind: "custom", from: day, to: day });
            }
          }}
        />
      )}
      {worst === undefined ? null : (
        <p className="type-label">
          {outlook.year.worst(formatDay(worst.day, locale), percentOf(worst.share, locale) ?? "")}
        </p>
      )}
      <p className="type-caption text-ink-muted">
        {outlook.year.count(String(held.length), String(shown.length))}
      </p>
    </Section>
  );
}

/**
 * The year up to the shown day: our own statistics, and for Germany the collected finals on days those do not hold. A
 * day of our own opens its statistics; the finals have none behind them.
 */
export function YearSection({
  area,
  last,
  tables,
}: {
  area: StatsArea;
  last: string;
  tables: boolean;
}) {
  const { outlook } = useOutlookCopy();
  const place = useRef<HTMLDivElement>(null);
  const seen = useSeen(place);
  return (
    <div ref={place} className="flex flex-col" data-slot="year-section" data-seen={seen}>
      {seen ? (
        <YearFigures area={area} last={last} tables={tables} />
      ) : (
        <Section title={outlook.year.title}>
          <Skeleton className="h-52 w-full rounded-2xl" />
        </Section>
      )}
    </div>
  );
}

function YearFigures({ area, last, tables }: { area: StatsArea; last: string; tables: boolean }) {
  const { outlook } = useOutlookCopy();
  const { view, retry } = useStats(area, { from: addDays(last, 1 - YEAR_DAYS), to: last }, false);
  const finals = useResource(
    area.kind === "network" ? NETWORK_OUTLOOK_PATH : null,
    NetworkOutlook,
  ).view;
  const title = outlook.year.title;
  if (view.state === "idle" || view.state === "loading" || finals.state === "loading") {
    return (
      <Section title={title}>
        <ResourceLoading className="h-52" />
      </Section>
    );
  }
  const germany =
    finals.state === "ready"
      ? finals.data.entities.find((entity) => entity.id === "germany")
      : null;
  const own = view.data !== null && "byDay" in view.data ? view.data.byDay : [];
  const days = yearDays(last);
  const values = yearValues(
    own,
    (germany?.history ?? []).filter((entry) => entry.day < last),
  );
  const shown = days.filter((day) => day <= last);
  const held = shown.flatMap((day) => values.get(day) ?? []);
  if (held.length === 0) {
    return (
      <Section title={title}>
        {view.state === "failed" ? (
          <ResourceFailed
            failure={{
              kind: view.failure,
              ...(view.retryAfterS === undefined ? {} : { retryAfterS: view.retryAfterS }),
            }}
            retry={retry}
          />
        ) : (
          <p className="type-body text-ink-muted">
            {outlook.year.count("0", String(shown.length))}
          </p>
        )}
      </Section>
    );
  }
  return (
    <Year
      days={days}
      values={values}
      held={held}
      last={last}
      tables={tables}
      info={
        <InfoText
          lines={[
            own.length === 0 ? outlook.year.noteOwn : outlook.year.note,
            outlook.year.partial,
            held.some((value) => value.source === "finals") && outlook.year.finalsNote,
          ]}
        />
      }
    />
  );
}

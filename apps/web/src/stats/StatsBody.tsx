import { useLocale } from "@gerlines/i18n/react";
import { useStatsCopy } from "@gerlines/i18n/stats";
import type { StatsDay, StatsDelayBin, StatsNetwork, StatsRunGroup } from "@gerlines/schema/stats";
import { StateMessage } from "@gerlines/ui";
import { useState } from "react";
import type { StatsArea } from "./area.ts";
import { ChoiceMenu } from "./ChoiceMenu.tsx";
import { CategoryBars, categoryLabel } from "./charts/CategoryBars.tsx";
import { DayChart } from "./charts/DayChart.tsx";
import { bandTitle, DelayCaption, DelayChart } from "./charts/DelayChart.tsx";
import { HourChart, hourName } from "./charts/HourChart.tsx";
import { DataTable } from "./DataTable.tsx";
import { Facts, Headline } from "./Facts.tsx";
import { formatDay, numberFormat } from "./format.ts";
import {
  delayBands,
  delayClasses,
  durationText,
  emptyReason,
  hourSeries,
  percentOf,
} from "./model.ts";
import { NumberText, Percent } from "./NumberText.tsx";
import { LandTable, StationTable } from "./PlaceTables.tsx";
import { RhythmSection } from "./RhythmSection.tsx";
import { InfoText, Section } from "./Section.tsx";
import type { StatsData } from "./stats-client.ts";
import { YearSection } from "./YearSection.tsx";

function Empty({
  reason,
  earlyHint,
}: {
  reason: "no-stops" | "no-realtime" | "no-arrivals";
  earlyHint: boolean;
}) {
  const copy = useStatsCopy();
  return (
    <StateMessage
      kind="empty"
      title={copy.stats.empty.title}
      description={
        <>
          <span className="block">{copy.stats.empty[reason]}</span>
          {earlyHint ? <span className="mt-1 block">{copy.stats.empty.newDay}</span> : null}
        </>
      }
      className="py-8"
    />
  );
}

function DelaySection({
  histogram,
  tables,
}: {
  histogram: readonly StatsDelayBin[];
  tables: boolean;
}) {
  const copy = useStatsCopy();
  const locale = useLocale();
  const totals = delayClasses(histogram);
  const count = numberFormat(locale, 0);
  return (
    <Section
      title={copy.stats.delay.title}
      info={copy.stats.delay.band.info}
      infoLabel={copy.stats.delay.band.infoLabel}
    >
      <p className="type-caption -mt-2 pt-1 text-ink-muted">
        {totals.total === 0 ? copy.stats.delay.band.none : <DelayCaption histogram={histogram} />}
      </p>
      {totals.total === 0 ? null : tables ? (
        <DataTable
          caption={copy.stats.delay.title}
          head={[copy.stats.delay.band.axis, copy.stats.fact.observed, copy.stats.table.share]}
          rows={delayBands(histogram).map((band) => [
            bandTitle(band, copy),
            count.format(band.count),
            percentOf(band.share, locale, copy.stats.under) ?? "",
          ])}
        />
      ) : (
        <DelayChart histogram={histogram} />
      )}
    </Section>
  );
}

function DaySection({ days, tables }: { days: readonly StatsDay[]; tables: boolean }) {
  const copy = useStatsCopy();
  const locale = useLocale();
  if (days.length < 2) return null;
  return (
    <Section title={copy.stats.day.title} info={copy.stats.day.note}>
      {tables ? (
        <DataTable
          caption={copy.stats.day.title}
          head={[
            copy.stats.table.day,
            copy.stats.punctual.title,
            copy.stats.fact.observedArrivals,
            copy.stats.fact.mean,
          ]}
          rows={days.map((entry) => [
            formatDay(entry.day, locale),
            percentOf(entry.punctual6, locale) ?? copy.delay.noData,
            numberFormat(locale, 0).format(entry.observedArrivals),
            durationText(entry.meanDelayS, locale, copy.delay.minutes) ?? copy.delay.noData,
          ])}
        />
      ) : (
        <DayChart days={days} />
      )}
    </Section>
  );
}

function HourSection({
  hours,
  average,
  until,
  tables,
}: {
  hours: StatsNetwork["byHour"];
  until: number | undefined;
  average: number | null;
  tables: boolean;
}) {
  const copy = useStatsCopy();
  const locale = useLocale();
  if (hours.every((entry) => entry.observedArrivals === 0)) return null;
  return (
    <Section title={copy.stats.hour.title} info={copy.stats.hour.note}>
      {tables ? (
        <DataTable
          caption={copy.stats.hour.title}
          head={[
            copy.stats.table.hour,
            copy.stats.punctual.title,
            copy.stats.fact.observedArrivals,
            copy.stats.fact.mean,
          ]}
          rows={hourSeries(hours)
            .slice(0, until)
            .map((entry) => [
              hourName(entry.hour),
              percentOf(entry.punctual6, locale) ?? copy.delay.noData,
              numberFormat(locale, 0).format(entry.observedArrivals),
              durationText(entry.meanDelayS, locale, copy.delay.minutes) ?? copy.delay.noData,
            ])}
        />
      ) : (
        <HourChart hours={hours} average={average} until={until} />
      )}
    </Section>
  );
}

function CategorySection({ rows }: { rows: StatsNetwork["byCategory"] }) {
  const copy = useStatsCopy();
  if (rows.length === 0) return null;
  return (
    <Section
      title={copy.stats.category.title}
      info={<InfoText lines={[copy.stats.category.note, copy.stats.category.covers]} />}
    >
      <CategoryBars rows={rows} />
    </Section>
  );
}

function OperatorSection({ rows }: { rows: readonly OperatorRow[] }) {
  const copy = useStatsCopy();
  if (rows.length === 0) return null;
  return (
    <Section title={copy.stats.operators.title}>
      <ul className="flex flex-col">
        {rows.map((row) => (
          <li
            key={row.operator?.id ?? "unknown"}
            className="type-body flex items-baseline justify-between gap-3 border-b py-1.5 last:border-b-0"
          >
            <span className="min-w-0 wrap-break-word">
              {row.operator?.name ?? row.operator?.id ?? copy.stats.operators.unknown}
            </span>
            <span className="type-data shrink-0">
              {row.summary.punctual6 === null ? (
                copy.delay.noData
              ) : (
                <Percent share={row.summary.punctual6} />
              )}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

interface OperatorRow {
  readonly operator: { readonly id: string; readonly name: string | null } | null;
  readonly summary: StatsNetwork["summary"];
}

function Departures({ observed, punctual6 }: { observed: number; punctual6: number | null }) {
  const copy = useStatsCopy();
  return (
    <dl className="m-0 flex flex-col" data-slot="departures">
      <div className="flex items-baseline justify-between gap-3 py-1.5">
        <dt className="type-body text-ink-muted">{copy.stats.fact.departures}</dt>
        <dd className="type-data m-0">
          <NumberText value={observed} />
        </dd>
      </div>
      <div className="flex items-baseline justify-between gap-3 py-1.5">
        <dt className="type-body text-ink-muted">{copy.stats.fact.departuresPunctual}</dt>
        <dd className="type-data m-0">
          {punctual6 === null ? (
            <span className="type-body font-normal text-ink-muted">{copy.delay.noData}</span>
          ) : (
            <Percent share={punctual6} />
          )}
        </dd>
      </div>
    </dl>
  );
}

function Overview({
  data,
  area,
  shownDay,
  tables,
  earlyHint,
}: {
  data: Extract<StatsData, { kind: "network" | "land" | "station" }>;
  area: StatsArea;
  shownDay: string;
  tables: boolean;
  earlyHint: boolean;
}) {
  const reason = emptyReason(data.summary);
  const year = <YearSection area={area} last={shownDay} tables={tables} />;
  if (reason === "no-stops") {
    return (
      <>
        <Empty reason={reason} earlyHint={earlyHint} />
        {year}
      </>
    );
  }
  return (
    <>
      <div className="flex flex-col gap-3">
        <Headline summary={data.summary} />
        <Facts summary={data.summary} />
        {data.kind === "station" ? <Departures {...data.departures} /> : null}
      </div>
      <RhythmSection
        data={data}
        tables={tables}
        fallback={
          <HourSection
            hours={data.byHour}
            average={data.summary.punctual6}
            until={data.period.days === 1 ? data.before?.hour : undefined}
            tables={tables}
          />
        }
      />
      <CategorySection rows={data.byCategory} />
      <DaySection days={data.byDay} tables={tables} />
      {year}
      <DelaySection histogram={data.delayHistogram} tables={tables} />
      {data.kind === "network" ? <LandTable rows={data.byLand} /> : null}
      {data.kind === "station" ? null : <StationTable data={data} />}
      {data.kind === "station" ? <OperatorSection rows={data.byOperator} /> : null}
    </>
  );
}

function groupName(copy: ReturnType<typeof useStatsCopy>, group: StatsRunGroup): string {
  const operator = group.operator?.name ?? group.operator?.id ?? copy.stats.operators.unknown;
  const parts = [operator, categoryLabel(copy, group.category)];
  if (group.line !== null) parts.push(copy.stats.scope.line(group.line));
  return parts.join(", ");
}

function Runs({
  data,
  tables,
  earlyHint,
}: {
  data: Extract<StatsData, { kind: "train" | "line" }>;
  tables: boolean;
  earlyHint: boolean;
}) {
  const copy = useStatsCopy();
  const [picked, setPicked] = useState<string | null>(null);
  const names = data.groups.map((entry) => groupName(copy, entry));
  const index = Math.max(0, names.indexOf(picked ?? ""));
  const group = data.groups[index];
  if (group === undefined) return <Empty reason="no-stops" earlyHint={earlyHint} />;
  const reason = emptyReason(group.summary);
  const results =
    reason === "no-stops" ? (
      <Empty reason={reason} earlyHint={earlyHint} />
    ) : (
      <>
        <Headline summary={group.summary} />
        <Facts summary={group.summary} runs={group.runs} />
        <DelaySection histogram={group.delayHistogram} tables={tables} />
        <DaySection days={group.byDay} tables={tables} />
      </>
    );
  if (data.groups.length < 2) {
    return (
      <>
        <p className="type-body-strong">{names[index]}</p>
        {results}
      </>
    );
  }
  const shown = names[index] ?? "";
  return (
    <div className="flex flex-col gap-3" data-slot="run-groups">
      <ChoiceMenu
        slot="group-menu"
        name={copy.stats.ui.namedChoice(copy.stats.groupsTitle, shown)}
        value={shown}
        choices={names.map((name) => ({ value: name, label: name }))}
        onChoose={setPicked}
        className="w-full"
      />
      <div className="flex flex-col gap-3">{results}</div>
    </div>
  );
}

export function StatsBody({
  data,
  area,
  shownDay,
  tables,
  earlyHint,
}: {
  data: StatsData;
  area: StatsArea;
  shownDay: string;
  tables: boolean;
  earlyHint: boolean;
}) {
  return data.kind === "train" || data.kind === "line" ? (
    <Runs data={data} tables={tables} earlyHint={earlyHint} />
  ) : (
    <Overview data={data} area={area} shownDay={shownDay} tables={tables} earlyHint={earlyHint} />
  );
}

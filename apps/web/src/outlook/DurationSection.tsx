import { causeLabel } from "@gerlines/i18n/causes";
import { type OutlookCopy, useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { DISRUPTION_DURATION_PATH, DisruptionDuration } from "@gerlines/schema/outlooks";
import { Button, cn, Notice } from "@gerlines/ui";
import { InfoIcon } from "@gerlines/ui/icons";
import { useState } from "react";
import { DataTable } from "../stats/DataTable.tsx";
import { formatDay, numberFormat } from "../stats/format.ts";
import { NumberText } from "../stats/NumberText.tsx";
import { ResourceFailed, ResourceLoading } from "../stats/ResourceState.tsx";
import { Section, SectionTitle } from "../stats/Section.tsx";
import { useResource } from "../stats/use-resource.ts";
import { type DurationClass, durationLists, timeText } from "./duration-model.ts";
import { Method } from "./Method.tsx";
import { SourcesNote } from "./SourcesNote.tsx";
import { SurvivalChart } from "./SurvivalChart.tsx";
import { ThirdTrain } from "./ThirdTrain.tsx";

/** The outlook speaks of no station, so it asks for the third train reading of the group it was judged at. */
const DURATIONS_URL = `${DISRUPTION_DURATION_PATH}?third_train=other_stations`;

const FOLDED = 8;

function useCauseName(): (id: string) => string {
  const { outlook } = useOutlookCopy();
  const locale = useLocale();
  const families: Readonly<Record<string, string>> = outlook.family;
  return (id) => families[id] ?? causeLabel(id, locale) ?? id;
}

function Figures({ entry }: { entry: DurationClass }) {
  const { outlook, stats } = useOutlookCopy();
  const { duration, time } = outlook;
  const { p25, p50, p75, p90 } = entry.quantiles;
  const rows = [
    { label: duration.median, value: timeText(p50, time) },
    { label: duration.p90, value: timeText(p90, time) },
    {
      label: duration.half,
      value: stats.period.range(timeText(p25, time), timeText(p75, time)),
    },
  ];
  return (
    <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-platter p-3">
      {rows.map(({ label, value }, index) => (
        <div
          key={label}
          className={cn("flex min-w-0 flex-col", index === 2 && "order-last col-span-2")}
        >
          <dt className="type-caption text-ink-muted">{label}</dt>
          <dd className="type-data m-0 whitespace-nowrap">{value}</dd>
        </div>
      ))}
      <div className="flex min-w-0 flex-col">
        <dt className="type-caption text-ink-muted">{duration.runs}</dt>
        <dd className="type-data m-0 whitespace-nowrap">
          <NumberText value={entry.episodes} />
        </dd>
      </div>
    </dl>
  );
}

function CauseRow({
  entry,
  max,
  chosen,
  time,
  onChoose,
}: {
  entry: DurationClass;
  max: number;
  chosen: boolean;
  time: OutlookCopy["time"];
  onChoose: () => void;
}) {
  const nameOf = useCauseName();
  const { p25, p50, p75 } = entry.quantiles;
  const left = (minutes: number) => `${(Math.min(minutes, max) / max) * 100}%`;
  return (
    <li>
      <button
        type="button"
        aria-pressed={chosen}
        onClick={onChoose}
        className={cn(
          "focus-ring press-row grid min-h-target w-full grid-cols-[minmax(0,1fr)_72px_56px] items-center gap-3 rounded-lg px-2 text-left hover:bg-raised focus-visible:outline-offset-[-2px]!",
          chosen &&
            "relative bg-raised before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-pill before:bg-(--gl-focus)",
        )}
      >
        <span className="type-body leading-tight">{nameOf(entry.id)}</span>
        <span aria-hidden="true" className="relative h-4">
          <span
            className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-ink/25"
            style={{ left: left(p25), right: `calc(100% - ${left(p75)})` }}
          />
          <span
            className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink"
            style={{ left: left(p50) }}
          />
        </span>
        <span className="num text-right text-[13px]">{timeText(p50, time)}</span>
      </button>
    </li>
  );
}

function Causes({ data, tables }: { data: DisruptionDuration; tables: boolean }) {
  const { outlook } = useOutlookCopy();
  const locale = useLocale();
  const nameOf = useCauseName();
  const { causes, families } = durationLists(data.classes);
  const all = [...causes, ...families];
  const [picked, setPicked] = useState<string | null>("infrastructure.signal");
  const [open, setOpen] = useState(false);
  const entry = all.find(({ id }) => id === picked) ?? all[0];
  const { duration, time } = outlook;
  if (entry === undefined) return null;
  if (tables) {
    return (
      <DataTable
        caption={duration.title}
        head={[duration.list, "25 %", "50 %", "75 %", "90 %", duration.runs]}
        rows={all.map(({ id, quantiles, episodes }) => [
          nameOf(id),
          ...[quantiles.p25, quantiles.p50, quantiles.p75, quantiles.p90].map((minutes) =>
            timeText(minutes, time),
          ),
          numberFormat(locale, 0).format(episodes),
        ])}
      />
    );
  }
  const shown = open ? causes : causes.slice(0, FOLDED);
  const max = Math.max(...(open ? all : shown).map(({ quantiles }) => quantiles.p75));
  const row = (item: DurationClass) => (
    <CauseRow
      key={item.id}
      entry={item}
      max={max}
      chosen={item.id === entry.id}
      time={time}
      onChoose={() => setPicked(item.id)}
    />
  );
  return (
    <>
      <div className="flex flex-col gap-2" data-slot="duration-curve">
        <h4 className="type-body-strong" aria-live="polite">
          {nameOf(entry.id)}
        </h4>
        <SurvivalChart entry={entry} />
        <p className="type-caption text-ink-muted">{duration.curve}</p>
        <Figures entry={entry} />
        <ThirdTrain entry={entry} where={data.thirdTrain} />
      </div>
      <div className="flex flex-col gap-1">
        <SectionTitle
          title={duration.list}
          info={duration.listNote}
          level={4}
          className="type-body-strong"
        />
        <ul className="flex flex-col">{shown.map(row)}</ul>
        {open ? (
          <>
            <h4 className="type-label pt-2 text-ink-muted">{duration.families}</h4>
            <ul className="flex flex-col">{families.map(row)}</ul>
          </>
        ) : null}
        <Button
          variant="secondary"
          className="mt-1 self-start"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? outlook.tables.less : outlook.tables.more}
        </Button>
      </div>
    </>
  );
}

/** Completed disruptions by cause: how long trains at a station kept naming it. History, never a forecast. */
export function DurationSection({ tables }: { tables: boolean }) {
  const { outlook } = useOutlookCopy();
  const locale = useLocale();
  const nameOf = useCauseName();
  const { duration } = outlook;
  const { view, retry } = useResource(DURATIONS_URL, DisruptionDuration);
  if (view.state === "failed") {
    return (
      <Section title={duration.title}>
        <ResourceFailed failure={view.failure} retry={retry} />
      </Section>
    );
  }
  if (view.state !== "ready") {
    return (
      <Section title={duration.title}>
        <ResourceLoading className="h-72" />
      </Section>
    );
  }
  const { data } = view;
  if (!data.available || data.classes.length === 0) {
    return (
      <Section title={duration.title}>
        <Notice role="status" icon={<InfoIcon />}>
          {outlook.reasons[data.reason ?? "not_shown"]}
        </Notice>
      </Section>
    );
  }
  const counted =
    data.window === null
      ? null
      : duration.note(
          formatDay(data.window.firstDay, locale),
          formatDay(data.window.lastDay, locale),
        );
  return (
    <Section title={duration.title} note={duration.history}>
      <Causes data={data} tables={tables} />
      <div className="type-caption flex flex-col gap-1 text-ink-muted">
        {data.notShownByRule.length === 0 ? null : <p>{duration.persons}</p>}
        {data.notShown.length === 0 ? null : (
          <p>{`${duration.notShown(String(data.notShown.length))}.`}</p>
        )}
        <Method section="duration">
          {counted === null ? null : <p>{counted}</p>}
          {data.episode === null ? null : <p>{duration.what(String(data.episode.evas))}</p>}
          {data.notShown.length === 0 ? null : (
            <p>
              {`${duration.notShownNote} ${data.notShown.map(({ id }) => nameOf(id)).join(", ")}.`}
            </p>
          )}
        </Method>
      </div>
      <SourcesNote sources={data.sources} section="duration" />
    </Section>
  );
}

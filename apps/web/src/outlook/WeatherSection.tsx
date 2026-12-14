import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import {
  WEATHER_DELAY_PATH,
  WeatherDelay,
  type WeatherDelayStatement,
} from "@gerlines/schema/forecasts";
import { Notice } from "@gerlines/ui";
import { InfoIcon } from "@gerlines/ui/icons";
import { DataTable } from "../stats/DataTable.tsx";
import { formatDay, numberFormat } from "../stats/format.ts";
import { ResourceFailed, ResourceLoading } from "../stats/ResourceState.tsx";
import { Section } from "../stats/Section.tsx";
import { useResource } from "../stats/use-resource.ts";
import { Method } from "./Method.tsx";
import { SourcesNote } from "./SourcesNote.tsx";
import { binText, pointsMax, weatherClasses } from "./weather-model.ts";

/** One kind of train: the estimate as a dot on its 95 % interval, from no difference on the left. */
function IntervalRow({ statement, max }: { statement: WeatherDelayStatement; max: number }) {
  const { outlook } = useOutlookCopy();
  const locale = useLocale();
  const { estimate, low, high } = statement.difference;
  const left = (value: number) => `${(Math.max(0, value) / max) * 100}%`;
  const points = numberFormat(locale, 1);
  return (
    <li className="grid grid-cols-[96px_1fr_44px] items-center gap-2" data-statement={statement.id}>
      <span className="type-caption text-ink-muted">{outlook.groups[statement.group]}</span>
      <span aria-hidden="true" className="relative h-5 border-l border-hairline-strong">
        <span
          className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-ink/25"
          style={{ left: left(low), width: `${((high - Math.max(0, low)) / max) * 100}%` }}
        />
        <span
          className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink ring-2 ring-surface"
          style={{ left: left(estimate) }}
        />
      </span>
      <span className="type-data text-right">{`+${points.format(estimate)}`}</span>
      <span className="sr-only">
        {`${outlook.weather.interval} ${points.format(low)} ${points.format(high)}`}
      </span>
    </li>
  );
}

function Curves({ data, tables }: { data: WeatherDelay; tables: boolean }) {
  const { outlook, stats } = useOutlookCopy();
  const locale = useLocale();
  const { weather } = outlook;
  const points = numberFormat(locale, 1);
  const count = numberFormat(locale, 0);
  const classes = weatherClasses(data.statements);
  const max = pointsMax(data.statements);
  const textOf = (statement: WeatherDelayStatement, bin: "bin" | "reference") =>
    binText(statement[bin].label, statement.unit, weather, locale);
  if (classes.length === 0) return <p className="type-body text-ink-muted">{weather.empty}</p>;
  if (tables) {
    return (
      <DataTable
        caption={weather.title}
        head={[weather.title, weather.axis, weather.interval, weather.arrivals, weather.days]}
        rows={data.statements.map((statement) => [
          `${textOf(statement, "bin")}, ${outlook.groups[statement.group]}`,
          points.format(statement.difference.estimate),
          stats.period.range(
            points.format(statement.difference.low),
            points.format(statement.difference.high),
          ),
          count.format(statement.counts.observed),
          count.format(statement.counts.days),
        ])}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {classes.map(({ key, first, statements }) => (
        <div key={key} className="flex flex-col gap-1.5">
          <div>
            <h4 className="type-body-strong">
              {`${weather.variables[first.variable as keyof typeof weather.variables] ?? first.variable} ${textOf(first, "bin")}`}
            </h4>
            <p className="type-caption text-ink-muted">
              {weather.against(textOf(first, "reference"))}
              {first.window === undefined
                ? null
                : `. ${weather.window(
                    formatDay(first.window.firstDay, locale),
                    formatDay(first.window.lastDay, locale),
                  )}`}
            </p>
          </div>
          <ul className="flex flex-col">
            {statements.map((statement) => (
              <IntervalRow key={statement.id} statement={statement} max={max} />
            ))}
          </ul>
        </div>
      ))}
      <div
        aria-hidden="true"
        className="num -mt-3 ml-[104px] mr-[52px] flex justify-between text-[11px] text-ink-muted"
      >
        {[0, max / 2, max].map((value) => (
          <span key={value}>{count.format(value)}</span>
        ))}
      </div>
      <p className="type-caption text-ink-muted">{weather.axis}</p>
    </div>
  );
}

export function WeatherSection({ tables }: { tables: boolean }) {
  const { outlook } = useOutlookCopy();
  const locale = useLocale();
  const { weather } = outlook;
  const { view, retry } = useResource(WEATHER_DELAY_PATH, WeatherDelay);
  if (view.state === "failed") {
    return (
      <Section title={weather.title}>
        <ResourceFailed failure={view.failure} retry={retry} />
      </Section>
    );
  }
  if (view.state !== "ready") {
    return (
      <Section title={weather.title}>
        <ResourceLoading />
      </Section>
    );
  }
  const { data } = view;
  if (!data.available) {
    return (
      <Section title={weather.title}>
        <Notice role="status" icon={<InfoIcon />}>
          {outlook.reasons[data.reason ?? "not_shown"]}
        </Notice>
      </Section>
    );
  }
  const hidden = data.notShown?.primary.length ?? 0;
  return (
    <Section title={weather.title} note={weather.noteShort}>
      <Curves data={data} tables={tables} />
      <p className="type-label">{modelLabel(data.model.labels, locale) ?? weather.label}</p>
      {hidden === 0 ? null : (
        <p className="type-caption text-ink-muted">
          {`${weather.notShown(String(hidden), String(hidden + data.statements.length))}.`}
        </p>
      )}
      <Method section="weather">
        <p>{weather.note}</p>
        {hidden === 0 ? null : <p>{weather.notShownNote}</p>}
      </Method>
      <SourcesNote sources={data.sources} section="weather" />
    </Section>
  );
}

/** The registry words the label in English, German and Polish; another language shows its own catalogue sentence. */
function modelLabel(
  labels: Readonly<Record<"en" | "de" | "pl", string>> | null | undefined,
  locale: string,
): string | undefined {
  return labels?.[locale as "en" | "de" | "pl"];
}

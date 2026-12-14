import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { NetworkOutlook, type OUTLOOK_ENTITIES } from "@gerlines/schema/outlooks";
import { InfoTip, Notice, TextWithInfo } from "@gerlines/ui";
import { InfoIcon } from "@gerlines/ui/icons";
import { useState } from "react";
import { useShownTime } from "../layers/shown-time.ts";
import { ChoiceMenu } from "../stats/ChoiceMenu.tsx";
import { DataTable } from "../stats/DataTable.tsx";
import { formatDay, numberFormat } from "../stats/format.ts";
import { percentNumber, percentOf, percentSign } from "../stats/model.ts";
import { NumberText } from "../stats/NumberText.tsx";
import { addDays } from "../stats/periods.ts";
import { ResourceFailed, ResourceLoading } from "../stats/ResourceState.tsx";
import { useResource } from "../stats/use-resource.ts";
import { FanChart, FanLegend } from "./FanChart.tsx";
import {
  CHART_DAYS,
  headlineForecast,
  type NetworkEntity,
  Q,
  rangeHits,
  UNTOUCHED_WEEKS,
  untouchedHits,
} from "./fan-model.ts";
import { Method } from "./Method.tsx";
import { HOUR_MS, networkUrl } from "./network-url.ts";
import { SourcesNote } from "./SourcesNote.tsx";

function Headline({ entity, tomorrow }: { entity: NetworkEntity; tomorrow: string | null }) {
  const { outlook, stats } = useOutlookCopy();
  const locale = useLocale();
  const { fan } = outlook;
  const forecast = headlineForecast(entity);
  const quantiles = forecast?.quantiles;
  if (forecast === null || !quantiles) {
    return (
      <>
        <h3 className="type-title">{fan.title}</h3>
        <Notice role="status" icon={<InfoIcon />}>
          {fan.none}
        </Notice>
      </>
    );
  }
  const percent = (share: number | undefined) => percentOf(share ?? null, locale) ?? "";
  const day = formatDay(forecast.targetDay, locale);
  const titles = new Map([
    [tomorrow === null ? null : addDays(tomorrow, -1), fan.titleToday],
    [tomorrow, fan.titleTomorrow],
  ]);
  const title = titles.get(forecast.targetDay);
  const { worseThanUsual: worse } = forecast;
  return (
    <>
      <div className="flex flex-col gap-0.5">
        <h3 className="type-title">{title ?? fan.titleDay(day)}</h3>
        <p className="type-caption text-ink-muted">{fan.measure}</p>
      </div>
      <div className="flex items-end justify-between gap-4">
        <p className="flex items-baseline gap-1">
          <span className="type-display" data-testid="fan-median">
            <NumberText value={percentNumber(quantiles[Q.p50] ?? 0)} digits={1} />
          </span>
          <span className="type-body-strong text-ink-muted">{percentSign(locale)}</span>
        </p>
        {forecast.usual === null ? null : (
          <p className="type-caption pb-1 text-right text-ink-muted">
            {fan.usual(percent(forecast.usual))}
          </p>
        )}
      </div>
      <p className="type-body">
        <TextWithInfo text={stats.ui.range(percent(quantiles[Q.p10]), percent(quantiles[Q.p90]))}>
          <InfoTip label={stats.ui.about(fan.measure)} align="start">
            {fan.range(percent(quantiles[Q.p10]), percent(quantiles[Q.p90]))}
          </InfoTip>
        </TextWithInfo>
      </p>
      {worse === null ? null : (
        <p className="type-body text-ink-muted">
          {fan.worse(percent(worse.chance), percent(worse.threshold))}
        </p>
      )}
      {title !== undefined || entity.lastObserved === null ? null : (
        <div>
          <p className="type-caption text-ink-muted">{fan.otherDay}</p>
          <Method section="network">
            <p>{fan.origin(formatDay(entity.lastObserved.day, locale), day)}</p>
          </Method>
        </div>
      )}
    </>
  );
}

function Entity({
  entity,
  tables,
  tomorrow,
}: {
  entity: NetworkEntity;
  tables: boolean;
  tomorrow: string | null;
}) {
  const { outlook, stats } = useOutlookCopy();
  const locale = useLocale();
  const { fan } = outlook;
  const history = entity.history.slice(-CHART_DAYS);
  const { hits, days } = rangeHits(history);
  const untouched = untouchedHits(entity.history);
  const scores = headlineForecast(entity)?.scores ?? null;
  const percent = (share: number) => percentOf(share, locale) ?? "";
  const points = (share: number) => numberFormat(locale, 1).format(share * 100);
  return (
    <>
      <Headline entity={entity} tomorrow={tomorrow} />
      {tables ? (
        <DataTable
          caption={fan.chart}
          head={[fan.day, fan.outcome, fan.median, fan.band80]}
          rows={history.map((day) => [
            formatDay(day.day, locale, "short").replaceAll(" ", "\u00a0"),
            percent(day.share),
            day.dayAhead === null ? fan.noForecast : percent(day.dayAhead.median),
            day.dayAhead === null
              ? ""
              : stats.period.range(percent(day.dayAhead.low), percent(day.dayAhead.high)),
          ])}
        />
      ) : (
        <div className="flex flex-col gap-2">
          <FanChart entity={entity} history={history} />
          <FanLegend fan={entity.horizons.length > 0} />
        </div>
      )}
      {days === 0 ? null : (
        <div className="flex flex-col gap-1 rounded-xl bg-platter p-3" data-slot="range-hits">
          <p className="type-body-strong">
            <TextWithInfo text={fan.hits(String(hits), String(days))}>
              <InfoTip label={stats.ui.about(fan.chart)} align="start" className="font-normal">
                {fan.hitsNote}
              </InfoTip>
            </TextWithInfo>
          </p>
          {untouched === null && scores === null ? null : (
            <Method section="network">
              {untouched === null ? null : (
                <p>
                  {fan.untouched(
                    String(untouched.hits),
                    String(untouched.days),
                    formatDay(UNTOUCHED_WEEKS.from, locale),
                    formatDay(UNTOUCHED_WEEKS.to, locale),
                  )}
                </p>
              )}
              {scores === null ? null : (
                <p>
                  {fan.error(points(scores.maeModel), points(scores.maeNaive), String(scores.days))}
                </p>
              )}
            </Method>
          )}
        </div>
      )}
    </>
  );
}

/** The network's next day with its fan, and the last eight weeks of forecasts against what happened. */
export function NetworkSection({ tables }: { tables: boolean }) {
  const { outlook, stats } = useOutlookCopy();
  const [chosen, setChosen] = useState<(typeof OUTLOOK_ENTITIES)[number]>("germany");
  const { view, retry } = useResource(networkUrl(useShownTime(HOUR_MS)), NetworkOutlook);
  if (view.state === "failed") {
    return (
      <section className="flex flex-col gap-3" aria-label={outlook.fan.title}>
        <h3 className="type-title">{outlook.fan.title}</h3>
        <ResourceFailed failure={view.failure} retry={retry} />
      </section>
    );
  }
  if (view.state !== "ready") return <ResourceLoading className="h-80" />;
  const { data } = view;
  const entity = data.entities.find((entry) => entry.id === chosen) ?? data.entities[0];
  if (!data.available || entity === undefined) {
    return (
      <section className="flex flex-col gap-3" aria-label={outlook.fan.title}>
        <h3 className="type-title">{outlook.fan.title}</h3>
        <Notice role="status" icon={<InfoIcon />}>
          {outlook.reasons[data.reason ?? "not_shown"]}
        </Notice>
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-3" aria-label={outlook.fan.title}>
      <ChoiceMenu
        slot="outlook-scope-menu"
        name={stats.ui.namedChoice(stats.area.label, outlook.groups[entity.id])}
        value={entity.id}
        choices={data.entities.map(({ id }) => ({ value: id, label: outlook.groups[id] }))}
        onChoose={setChosen}
        className="w-[calc(50%-4px)]"
      />
      <Entity entity={entity} tables={tables} tomorrow={data.tomorrow?.day ?? null} />
      <SourcesNote sources={data.sources} section="network" />
    </section>
  );
}

import { usePredictCopy } from "@gerlines/i18n/predict";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { useTrainCardCopy } from "@gerlines/i18n/train-card";
import { FORECAST_MODELS_PATH, ForecastModels } from "@gerlines/schema/forecasts";
import { Badge, ClockText } from "@gerlines/ui";
import type { ReactNode } from "react";
import { formatDay } from "../../../stats/format.ts";
import { useResource } from "../../../stats/use-resource.ts";
import { DelayPill } from "../card/DelayPill.tsx";
import { TitleInfo } from "../card/TitleInfo.tsx";
import { chanceState } from "./chance-state.ts";
import { type ForecastMinuteWords, forecastMinuteParts } from "./forecast-minutes.ts";
import type { NextStopForecast as NextStop } from "./next-stop.ts";

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="type-body min-w-0 text-ink-muted">{label}</dt>
      <dd className="flex shrink-0 items-baseline gap-2">{children}</dd>
    </div>
  );
}

function Minutes({ value, words }: { value: number; words: ForecastMinuteWords }) {
  const parts = forecastMinuteParts(value, words);
  return (
    <span className="type-caption text-ink-muted">
      <span className="num">{parts.value}</span> {parts.unit}
    </span>
  );
}

/**
 * The chances of a late arrival from the feed's own forecasts: no contract serves a number for a train yet, so one row
 * carries the state the model registry gives their producer; which chances and the days it was tested on are in the
 * info tip. Without the registry the row is left out.
 */
function useChances(): { tag: string; lines: readonly string[] } | null {
  const card = useTrainCardCopy();
  const locale = useLocale();
  const { view } = useResource(FORECAST_MODELS_PATH, ForecastModels);
  const found = chanceState(view.state === "ready" ? view.data.models : null);
  if (found === null) return null;
  const tag = {
    collecting: card.forecastCollecting,
    not_shown: card.forecastNotShown,
    may_be_shown: card.forecastChecked,
  }[found.state];
  const note = card.forecastChancesState(
    formatDay(found.window.firstDay, locale),
    formatDay(found.window.lastDay, locale),
  );
  return { tag, lines: [card.forecastChance(6), card.forecastChance(16), note] };
}

/**
 * The forecast for the next stop, one row per fact: what the live data expects, then the range history gives where the
 * forecast covers the stop (the typical arrival and the time 8 in 10 runs arrive by), then the chances in the state the
 * model registry gives them. How the range was found, or why there is none, and what the chances are sit behind the
 * info tip of the title. Neutral ink only: a forecast is never coloured like a measured delay, except the live data's own
 * delay pill.
 */
export function NextStopForecast({ forecast }: { forecast: NextStop }) {
  const copy = usePredictCopy();
  const card = useTrainCardCopy();
  const { clock } = useFormatters();
  const chances = useChances();
  const title = card.forecastFor(forecast.stop);
  const { feed } = forecast;
  return (
    <section aria-label={title} data-slot="forecast-next" className="flex flex-col gap-2">
      <TitleInfo title={title} level={4} className="type-label">
        <span className="flex flex-col gap-1.5">
          {forecast.kind === "range" ? (
            <span className="block">
              {forecast.row.basis === "feed_plus_spread"
                ? copy.predict.spread[forecast.row.level]
                : copy.predict.level[forecast.row.level]}
            </span>
          ) : (
            <span data-slot="forecast-none" className="block">
              {card.forecastNoRange}
            </span>
          )}
          {chances?.lines.map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </span>
      </TitleInfo>
      <dl className="flex flex-col gap-1.5">
        {feed ? (
          <Line label={card.forecastFeed}>
            {feed.scheduledMs !== null && feed.scheduledMs !== feed.ms ? (
              <s className="type-data-small text-ink-muted decoration-1">
                <ClockText text={clock(feed.scheduledMs)} />
              </s>
            ) : null}
            <ClockText text={clock(feed.ms)} className="type-data" />
            {feed.delayMinutes ? (
              <DelayPill minutes={feed.delayMinutes} labels={copy.delay} size="row" />
            ) : null}
          </Line>
        ) : null}
        {forecast.kind === "range" ? (
          <>
            <Line label={card.forecastTypical}>
              <ClockText text={clock(forecast.typicalMs)} className="type-data" />
              <Minutes value={forecast.typicalMinutes} words={copy.delay} />
            </Line>
            <Line label={card.forecastBound}>
              <ClockText text={clock(forecast.boundMs)} className="type-data" />
              <Minutes value={forecast.boundMinutes} words={copy.delay} />
            </Line>
          </>
        ) : null}
        {chances ? (
          <div data-slot="forecast-chance" className="flex items-center justify-between gap-3">
            <dt className="type-body min-w-0 text-ink-muted">{card.depthChances}</dt>
            <dd className="shrink-0">
              <Badge variant="muted" className="h-[22px] rounded-md px-2 text-[12px]">
                {chances.tag}
              </Badge>
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

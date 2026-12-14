import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import {
  FORECAST_MODELS_PATH,
  type ForecastModel,
  ForecastModels,
} from "@gerlines/schema/forecasts";
import { NetworkOutlook } from "@gerlines/schema/outlooks";
import {
  cn,
  IconButton,
  InfoTip,
  Popover,
  PopoverContent,
  PopoverTrigger,
  TextWithInfo,
  textWithInfoLabel,
} from "@gerlines/ui";
import {
  CheckIcon,
  ClockIcon,
  CloseIcon,
  DurationIcon,
  HideIcon,
  type Icon,
  ListIcon,
  MinusIcon,
} from "@gerlines/ui/icons";
import { useId, useRef } from "react";
import { useShownTime } from "../layers/shown-time.ts";
import { formatDay } from "../stats/format.ts";
import { ResourceFailed, ResourceLoading } from "../stats/ResourceState.tsx";
import { SectionTitle } from "../stats/Section.tsx";
import { useResource } from "../stats/use-resource.ts";
import { CHART_DAYS, isMiss, rangeHits } from "./fan-model.ts";
import { HOUR_MS, networkUrl } from "./network-url.ts";
import { byState, checkLines, type GateResult, type ModelState } from "./record-model.ts";
import { readableReport, reportRows } from "./report-text.ts";
import { SourcesNote } from "./SourcesNote.tsx";

const RESULT_ICON: Record<GateResult, Icon> = {
  passed: CheckIcon,
  failed: CloseIcon,
  not_enough_data: MinusIcon,
  not_run: ClockIcon,
};

const STATE_ICON: Record<ModelState, Icon> = {
  may_be_shown: CheckIcon,
  collecting: DurationIcon,
  not_shown: HideIcon,
};

function StatePill({ state }: { state: ModelState }) {
  const { outlook } = useOutlookCopy();
  const IconOf = STATE_ICON[state];
  return (
    <span
      className={cn(
        "type-label inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2",
        state === "may_be_shown" ? "bg-delay-ok-fill text-delay-ok-text" : "bg-raised text-ink",
      )}
    >
      <IconOf aria-hidden="true" size={14} />
      {outlook.record.state[state]}
    </span>
  );
}

function Checks({ model }: { model: ForecastModel }) {
  const { outlook } = useOutlookCopy();
  return (
    <ul className="flex flex-col gap-1.5" aria-label={outlook.record.checks}>
      {checkLines(model.gates).map(({ check, result }) => {
        const IconOf = RESULT_ICON[result];
        return (
          <li key={check} className="flex items-start gap-2" data-result={result}>
            <span
              aria-hidden="true"
              className={cn(
                "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full",
                result === "failed" && "bg-error text-surface",
                result === "passed" && "text-live",
                result !== "failed" && result !== "passed" && "text-ink-muted",
              )}
            >
              <IconOf size={result === "failed" ? 11 : 15} />
            </span>
            <span className="type-body min-w-0 flex-1 leading-snug">{outlook.check[check]}</span>
            {result === "passed" ? (
              <span className="sr-only">{outlook.record.result[result]}</span>
            ) : (
              <span
                className={cn(
                  "type-caption shrink-0 pt-0.5 font-semibold",
                  result === "failed" ? "text-ink" : "text-ink-muted",
                )}
              >
                {outlook.record.result[result]}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The test report of a model, written by its registry in English: the days it was tested on, its sentence in short
 * rows and the result of every gate with its sources, dates as days and minus as a minus sign. It opens from a button
 * in the card head, one per card instead of a labelled disclosure under every card, and names the method it reports on.
 */
function Report({ model, title }: { model: ForecastModel; title: string }) {
  const { outlook } = useOutlookCopy();
  const locale = useLocale();
  const popup = useRef<HTMLDivElement>(null);
  const readable = (text: string) => readableReport(text, (iso) => formatDay(iso, "en"));
  return (
    <Popover>
      <PopoverTrigger
        data-slot="record-report"
        render={
          <IconButton label={outlook.record.detail} tooltip variant="secondary">
            <ListIcon aria-hidden="true" />
          </IconButton>
        }
      />
      <PopoverContent
        ref={popup}
        initialFocus={popup}
        side="bottom"
        align="end"
        data-report=""
        className="type-caption max-h-[min(60vh,320px)] w-[min(320px,calc(100vw-16px))] gap-2 overflow-y-auto text-ink-muted"
      >
        <p className="flex flex-col">
          <span>{outlook.record.detail}</span>
          <span className="type-label text-ink">{title}</span>
        </p>
        <p>
          {outlook.record.window(
            formatDay(model.window.firstDay, locale),
            formatDay(model.window.lastDay, locale),
          )}
        </p>
        <ul lang="en" data-slot="report-rows" className="flex flex-col gap-1">
          {reportRows(readable(model.sentence)).map((row) => (
            <li key={row}>{row}</li>
          ))}
        </ul>
        <ul lang="en" className="flex flex-col gap-1.5">
          {model.gates.map((gate) => (
            <li key={gate.id} className="wrap-break-word">
              <span className="font-semibold text-ink">{outlook.record.result[gate.result]}</span>
              {`: ${reportRows(readable(gate.rule)).join(" ")}`}
            </li>
          ))}
        </ul>
        <SourcesNote sources={model.sources} open />
      </PopoverContent>
    </Popover>
  );
}

function ModelCard({ model }: { model: ForecastModel }) {
  const { outlook, stats } = useOutlookCopy();
  const words = outlook.model[model.id as keyof typeof outlook.model];
  const titleId = useId();
  return (
    <article className="flex flex-col gap-3 rounded-2xl bg-platter p-3.5" data-model={model.id}>
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <h4
            className="type-body-strong min-w-0 pt-0.5"
            lang={words === undefined ? "en" : undefined}
            aria-labelledby={words === undefined ? undefined : textWithInfoLabel(titleId)}
          >
            {words === undefined ? (
              model.title
            ) : (
              <TextWithInfo id={titleId} text={words.title}>
                <InfoTip label={stats.ui.about(words.title)} align="start" className="font-normal">
                  {words.text}
                </InfoTip>
              </TextWithInfo>
            )}
          </h4>
          <StatePill state={model.state} />
        </div>
        <Report model={model} title={words?.title ?? model.title} />
      </header>
      <Checks model={model} />
    </article>
  );
}

/** Every recent day-ahead forecast for Germany as one square, a miss as a filled one. */
function MissStrip() {
  const { outlook } = useOutlookCopy();
  const locale = useLocale();
  const { view } = useResource(networkUrl(useShownTime(HOUR_MS)), NetworkOutlook);
  if (view.state !== "ready") return null;
  const germany = view.data.entities.find(({ id }) => id === "germany");
  const days = (germany?.history ?? []).filter((day) => day.dayAhead !== null).slice(-CHART_DAYS);
  const { hits } = rangeHits(days);
  const [first, last] = [days[0], days.at(-1)];
  if (first === undefined || last === undefined) return null;
  const { fan, record } = outlook;
  return (
    <section className="flex flex-col gap-2" aria-label={record.misses}>
      <h4 className="type-body-strong">{record.misses}</h4>
      <div
        role="img"
        aria-label={fan.hits(String(hits), String(days.length))}
        className="grid grid-cols-[repeat(28,minmax(0,1fr))] gap-[3px]"
      >
        {days.map((day) => (
          <span
            key={day.day}
            title={`${formatDay(day.day, locale)}, ${isMiss(day) ? fan.miss : fan.inside}`}
            data-miss={isMiss(day)}
            className={cn(
              "aspect-square rounded-[3px]",
              isMiss(day) ? "bg-(--gl-delay-major)" : "border border-ink/40",
            )}
          />
        ))}
      </div>
      <div className="num flex justify-between text-[11px] text-ink-muted">
        <span>{formatDay(first.day, locale, "short")}</span>
        <span>{formatDay(last.day, locale, "short")}</span>
      </div>
      <ul className="type-caption flex gap-4 text-ink-muted">
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 rounded-[3px] border border-ink/40" />
          {fan.inside}
        </li>
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2.5 rounded-[3px] bg-(--gl-delay-major)" />
          {fan.miss}
        </li>
      </ul>
      <p className="type-label">{fan.hits(String(hits), String(days.length))}</p>
    </section>
  );
}

/** The track record: every method with its state, its checks in plain words and its misses. */
export default function RecordView() {
  const { outlook } = useOutlookCopy();
  const { view, retry } = useResource(FORECAST_MODELS_PATH, ForecastModels);
  const { record } = outlook;
  return (
    <div className="flex flex-col gap-5" data-slot="record-view">
      <header>
        <SectionTitle title={record.title} info={record.intro} className="type-title" />
      </header>
      <MissStrip />
      {view.state === "failed" ? <ResourceFailed failure={view.failure} retry={retry} /> : null}
      {view.state === "loading" ? <ResourceLoading className="h-80" /> : null}
      {view.state === "ready" && view.data.models.length === 0 ? (
        <p className="type-body text-ink-muted">{record.empty}</p>
      ) : null}
      {view.state === "ready"
        ? byState(view.data.models).map(({ state, models }) => (
            <section key={state} className="flex flex-col gap-2" aria-label={record.group[state]}>
              <h3 className="type-title text-[18px]">{record.group[state]}</h3>
              {models.map((model) => (
                <ModelCard key={model.id} model={model} />
              ))}
            </section>
          ))
        : null}
    </div>
  );
}

import type { Locale } from "@gerlines/i18n";
import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { type StatsPageCopy, useStatsCopy } from "@gerlines/i18n/stats";
import { BottomSheet, IconButton, SheetMore, Skeleton, StateMessage, Toggle } from "@gerlines/ui";
import { CloseIcon, TableIcon } from "@gerlines/ui/icons";
import {
  lazy,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { restoreFocus, slotButton } from "../a11y/focus.ts";
import { useFocusOnOpen } from "../a11y/use-focus-on-open.ts";
import { TimeUnknown } from "../board/TimeUnknown.tsx";
import { HeldSwap } from "../components/shell/HeldSwap.tsx";
import {
  PanelNavActions,
  StandaloneOnly,
  usePanelHosted,
} from "../components/shell/panel/host.tsx";
import { Segmented } from "../components/shell/Segmented.tsx";
import { useEscape } from "../hooks/use-escape.ts";
import { useWorldTime, useWorldTimeUnknown } from "../state/world-clock.ts";
import { AreaField, AreaMenu } from "./AreaPicker.tsx";
import type { StatsArea } from "./area.ts";
import { hourName } from "./charts/HourChart.tsx";
import { formatDay } from "./format.ts";
import { useNoFuturePeriod } from "./future-period.ts";
import { useLandSync } from "./land-sync.ts";
import { daysWithData, productOfLines } from "./model.ts";
import { PeriodFields, PeriodMenu } from "./PeriodPicker.tsx";
import { Provenance } from "./Provenance.tsx";
import { berlinDay, FIRST_DAY, type PeriodChoice, periodRange, validateRange } from "./periods.ts";
import { ResourceLoading, RetryButton } from "./ResourceState.tsx";
import { StatsBody } from "./StatsBody.tsx";
import { useSheetHeight } from "./sheet-height.ts";
import type { StatsData } from "./stats-client.ts";
import { STATS_VIEWS, type StatsPanelView as StatsTab, useStatsStore } from "./store.ts";
import { useCooldown } from "./use-cooldown.ts";
import { useLaender } from "./use-laender.ts";
import { type StatsView, useStats } from "./use-stats.ts";

const OutlookView = lazy(() => import("../outlook/OutlookView.tsx"));
const RecordView = lazy(() => import("../outlook/RecordView.tsx"));

const NEW_DAY_UNTIL_HOUR = 4;
const MINUTE_MS = 60_000;

function berlinHour(ms: number): number {
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(ms);
  return Number(hour);
}

function useScopeTitle(area: StatsArea | null, data: StatsData | null): string | null {
  const copy = useStatsCopy();
  const locale = useLocale();
  const laender = useLaender();
  if (area === null) return null;
  switch (area.kind) {
    case "network":
      return copy.stats.area.network;
    case "land":
      return laender.find((land) => land.code === area.code)?.names[locale] ?? area.code;
    case "station":
      return area.name;
    case "train": {
      const product =
        data?.kind === "train" ? productOfLines(data.groups.map((g) => g.line)) : null;
      return product === null ? copy.stats.scope.train(area.number) : `${product} ${area.number}`;
    }
    case "line":
      return copy.stats.scope.line(area.name);
  }
}

function Failure({
  view,
  retry,
}: {
  view: Extract<StatsView, { state: "failed" }>;
  retry: () => void;
}) {
  const copy = useStatsCopy();
  const waiting = useCooldown(view.retryAfterS, view);
  return (
    <StateMessage
      kind="error"
      title={copy.stats.ui.failedTitle}
      description={copy.stats.errors[view.failure]}
      className="py-8"
      action={
        <RetryButton
          waiting={waiting}
          retry={retry}
          label={copy.train.retry}
          waitLabel={copy.stats.retryIn}
        />
      }
    />
  );
}

/** The period under the title: its day, or its first and last day and how many days it has. */
function periodLine(
  copy: StatsPageCopy,
  locale: Locale,
  shown: { from: string; to: string; days: number },
): string {
  if (shown.from === shown.to) return formatDay(shown.from, locale);
  return `${copy.stats.period.range(formatDay(shown.from, locale), formatDay(shown.to, locale))}, ${copy.stats.period.days(shown.days)}`;
}

/** The qualifier under the period line when the answer holds fewer days with data than the period has. */
function coverageLine(
  copy: StatsPageCopy,
  shown: { from: string; to: string; days: number },
  data: StatsData | null,
): string | null {
  if (shown.from === shown.to || data === null) return null;
  const known = daysWithData(data);
  return known < shown.days ? copy.stats.period.daysWithData(known, shown.days) : null;
}

/** Today's figures in the first hours of the service day the map shows are few: the night trains count on the day before. */
function newDayHint(kind: string, answered: boolean, shownMs: number | null): boolean {
  return (
    kind === "today" && answered && shownMs !== null && berlinHour(shownMs) < NEW_DAY_UNTIL_HOUR
  );
}

/** Any period before the time is known, so no day of the device is read or named: loading, or not known with Try again. */
function WaitingForTime() {
  return useWorldTimeUnknown().unknown ? <TimeUnknown className="py-8" /> : <ResourceLoading />;
}

/** The world's time, its Berlin day and the period's days counted to it; null and unused until the time is known. */
function useShownRange(period: PeriodChoice) {
  const shownMs = useWorldTime(MINUTE_MS);
  const today = shownMs === null ? null : berlinDay(shownMs);
  return { shownMs, today, range: periodRange(period, today ?? FIRST_DAY) };
}

function Results({ phone }: { phone: boolean }) {
  const copy = useStatsCopy();
  const locale = useLocale();
  const area = useStatsStore((state) => state.area);
  const period = useStatsStore((state) => state.period);
  const tables = useStatsStore((state) => state.tables);
  const { shownMs, today, range } = useShownRange(period);
  const { view, retry } = useStats(today === null ? null : area, range, period.kind === "today");
  const title = useScopeTitle(area, view.data);
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnOpen(heading, !phone);
  const check = validateRange(range.from, range.to);
  if (today === null) return <WaitingForTime />;
  if (area === null || title === null || !check.ok) return null;
  const shown = view.data?.period ?? { ...range, days: check.days };
  const periodText = periodLine(copy, locale, shown);
  const coverage = coverageLine(copy, shown, view.data);
  const before = view.data?.before;
  const earlyHint = newDayHint(period.kind, view.data !== null, shownMs);
  return (
    <div
      className="flex flex-col gap-3"
      aria-busy={view.state === "loading" || view.state === "refreshing"}
    >
      <header className="flex flex-col gap-1 pt-1">
        <h2
          ref={heading}
          tabIndex={-1}
          className="type-headline wrap-break-word text-[24px] outline-none sm:text-[28px]"
        >
          {title}
        </h2>
        <p className="type-body text-ink-muted">
          {periodText}
          {coverage === null ? null : (
            <span data-slot="stats-coverage" className="block">
              {coverage}
            </span>
          )}
          {before === undefined ? null : (
            <span className="block">{copy.stats.before(hourName(before.hour))}</span>
          )}
          {view.state === "refreshing" ? <span className="ml-2">{copy.stats.updating}</span> : null}
        </p>
      </header>
      {view.state === "loading" || view.state === "idle" ? (
        <div role="status" data-slot="stats-skeleton" className="flex flex-col gap-3">
          <p className="type-caption text-ink-muted">{copy.stats.loading}</p>
          <div className="flex flex-col gap-1">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="my-1 h-11 w-36" />
            <Skeleton className="h-3 w-44" />
            <Skeleton className="mt-2 h-2.5 w-full rounded-pill" />
            <div className="flex gap-4 pt-2">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-3 w-20" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-2xl bg-platter p-3.5">
            {["a", "b", "c", "d", "e", "f"].map((key) => (
              <div key={key} className="flex flex-col gap-1.5 py-0.5">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-4 w-16" />
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {view.state === "failed" ? <Failure view={view} retry={retry} /> : null}
      {view.data !== null ? (
        <div
          className={
            view.state === "refreshing"
              ? "flex flex-col gap-5 opacity-60 transition-opacity"
              : "flex flex-col gap-5"
          }
        >
          <StatsBody
            key={JSON.stringify(area)}
            data={view.data}
            area={area}
            shownDay={today}
            tables={tables}
            earlyHint={earlyHint}
          />
          <Provenance data={view.data} />
        </div>
      ) : null}
    </div>
  );
}

/** Area and period as two menus in one row, under the view switch. */
function Choosers(): ReactNode {
  return (
    <div className="grid grid-cols-2 gap-2" data-slot="stats-choosers">
      <AreaMenu />
      <PeriodMenu />
    </div>
  );
}

/** The field the chosen area or period needs, if any. */
function Fields(): ReactNode {
  return (
    <div className="flex flex-col gap-3 pt-1 empty:hidden" data-slot="stats-fields">
      <AreaField />
      <PeriodFields />
    </div>
  );
}

function ViewSwitch({ onIntent }: { onIntent: (view: StatsTab) => void }) {
  const { outlook } = useOutlookCopy();
  const view = useStatsStore((state) => state.view);
  const setView = useStatsStore((state) => state.setView);
  return (
    <Segmented
      label={outlook.tabs.label}
      value={view}
      onValueChange={setView}
      onOptionIntent={onIntent}
      options={STATS_VIEWS.map((value) => ({ value, label: outlook.tabs[value] }))}
    />
  );
}

/**
 * The three views, each loaded when it is first pointed at or chosen. The view on screen stays until the next one has
 * loaded, then they crossfade.
 */
function StatsViews({
  phone,
  tables,
  intent,
}: {
  phone: boolean;
  tables: boolean;
  intent: StatsTab | null;
}) {
  const view = useStatsStore((state) => state.view);
  return (
    <HeldSwap
      view={view}
      warm={intent}
      fallback={<ResourceLoading className="h-80" />}
      render={(shown) =>
        shown === "history" ? (
          <div className="flex flex-col gap-3">
            <Fields />
            {phone ? (
              <SheetMore>
                <Results phone />
              </SheetMore>
            ) : (
              <Results phone={false} />
            )}
          </div>
        ) : (
          <div className="pt-1">
            {shown === "outlook" ? <OutlookView tables={tables} /> : <RecordView />}
          </div>
        )
      }
    />
  );
}

const PEEK_MAX = 440;
const PEEK_SHARE = 0.5;

function subscribeResize(notify: () => void): () => void {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

/** The phone sheet peeks high enough to show the controls and the headline figure, at most half the screen. */
function usePeekHeight(): number {
  const height = useSyncExternalStore(
    subscribeResize,
    () => window.innerHeight,
    () => 0,
  );
  return Math.min(PEEK_MAX, Math.round(height * PEEK_SHARE));
}

function useScrollTopOnAreaChange(panel: RefObject<HTMLElement | null>, active: boolean): void {
  const kind = useStatsStore((state) => `${state.view}.${state.kind}`);
  const shown = useRef(kind);
  useEffect(() => {
    if (shown.current === kind) return;
    shown.current = kind;
    if (!active) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    panel.current?.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  }, [kind, active, panel]);
}

export default function StatsPanel({ phone }: { phone: boolean }) {
  const peekHeight = usePeekHeight();
  const copy = useStatsCopy();
  const history = useStatsStore((state) => state.view === "history");
  const tables = useStatsStore((state) => state.tables);
  const setTables = useStatsStore((state) => state.setTables);
  const setOpen = useStatsStore((state) => state.setOpen);
  const [intent, setIntent] = useState<StatsTab | null>(null);
  const close = useCallback(() => {
    setOpen(false);
    restoreFocus(slotButton("stats-button"));
  }, [setOpen]);
  const body = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  useScrollTopOnAreaChange(article, !phone);
  useLandSync();
  useNoFuturePeriod(useWorldTime(MINUTE_MS));
  useEscape(close);
  useSheetHeight(body, phone);
  const hosted = usePanelHosted();
  const tableToggle = (
    <Toggle
      aria-label={copy.stats.table.toggle}
      title={copy.stats.table.toggle}
      pressed={tables}
      onPressedChange={setTables}
      className="size-target bg-raised text-ink shadow-[inset_0_0_0_1px_var(--gl-control-ring)] hover:bg-raised-hover hover:shadow-[inset_0_0_0_1px_var(--gl-control-ring-hover)] active:bg-raised-active aria-pressed:bg-ink aria-pressed:text-on-ink aria-pressed:shadow-none aria-pressed:hover:bg-ink/85"
    >
      <TableIcon aria-hidden="true" />
    </Toggle>
  );
  const actions = (
    <>
      {tableToggle}
      <IconButton label={copy.stats.close} variant="secondary" onClick={close}>
        <CloseIcon aria-hidden="true" />
      </IconButton>
    </>
  );
  const content = (
    <div
      ref={body}
      className={phone ? "flex flex-col gap-3 px-4 pb-4" : "flex flex-col gap-3 px-4 pt-4 pb-4"}
    >
      {phone ? <ViewSwitch onIntent={setIntent} /> : null}
      {history && phone ? <Choosers /> : null}
      <StatsViews phone={phone} tables={tables} intent={intent} />
    </div>
  );
  if (phone) {
    return (
      <BottomSheet
        label={copy.stats.title}
        peekHeight={peekHeight}
        expandLabel={copy.stats.sheetExpand}
        collapseLabel={copy.stats.sheetCollapse}
        leading={<span className="type-label text-ink-muted">{copy.stats.title}</span>}
        trailing={<div className="flex items-center gap-2">{actions}</div>}
        className="pointer-events-auto z-20"
      >
        {content}
      </BottomSheet>
    );
  }
  return (
    <article
      ref={article}
      aria-label={copy.stats.title}
      className="card-surface card-enter pointer-events-auto flex min-h-0 flex-col overflow-y-auto"
    >
      <div data-slot="stats-head" className="sticky top-0 z-10 shrink-0 border-b bg-surface">
        <StandaloneOnly>
          <div className="flex min-h-target items-center justify-between gap-2 pl-4 pr-1 pt-2">
            <span className="type-label text-ink-muted">{copy.stats.title}</span>
            <div className="flex items-center gap-2">{actions}</div>
          </div>
        </StandaloneOnly>
        {hosted ? <PanelNavActions>{tableToggle}</PanelNavActions> : null}
        <div className="flex flex-col gap-2 px-4 pb-3">
          <ViewSwitch onIntent={setIntent} />
          {history ? <Choosers /> : null}
        </div>
      </div>
      {content}
    </article>
  );
}

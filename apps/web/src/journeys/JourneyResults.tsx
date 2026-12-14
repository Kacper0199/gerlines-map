import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import type { Journey } from "@gerlines/schema/journeys";
import { Button, InfoTip, Segmented, Skeleton, StateMessage } from "@gerlines/ui";
import { ChevronDownIcon, ChevronUpIcon } from "@gerlines/ui/icons";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import { SourceNote } from "../board/SourceNote.tsx";
import { useEscape } from "../hooks/use-escape.ts";
import { NARROW_DESKTOP_QUERY, useMediaQuery } from "../hooks/use-media-query.ts";
import { type BarScale, barScale } from "./bar-scale.ts";
import { closeJourneyDetails } from "./close-details.ts";
import { formatWeekday, type JourneysCopy } from "./format.ts";
import { JourneyDetail } from "./JourneyDetail.tsx";
import { JourneyRow } from "./JourneyRow.tsx";
import type { JourneyError } from "./journeys-client.ts";
import { type ResultsState, usePlannerStore } from "./planner-store.ts";
import { PLANNER_CATEGORIES } from "./planner-url.ts";
import { JOURNEY_ORDERS, orderJourneys } from "./reliable-order.ts";
import { resultsScrollTop } from "./results-scroll.ts";

type ReadyResults = Extract<ResultsState, { status: "ready" }>;

const RESULTS_TOP_GAP = 8;

function errorText(copy: JourneysCopy, error: JourneyError): string {
  switch (error) {
    case "busy":
      return copy.errors.busy;
    case "stop":
      return copy.errors.stop;
    case "rejected":
      return copy.errors.rejected;
    case "limited":
      return copy.errors.limited;
    default:
      return copy.errors.unavailable;
  }
}

function PageButton({
  direction,
  results,
}: {
  direction: "earlier" | "later";
  results: ReadyResults;
}) {
  const copy = useJourneysCopy();
  const page = usePlannerStore((state) => state.page);
  const cursor = direction === "earlier" ? results.earlierCursor : results.laterCursor;
  if (!cursor) return null;
  const Icon = direction === "earlier" ? ChevronUpIcon : ChevronDownIcon;
  return (
    <Button
      variant="quiet"
      className="mx-1 justify-start self-start"
      loading={results.paging === direction}
      disabled={results.paging !== null && results.paging !== direction}
      onClick={() => void page(direction)}
    >
      <Icon aria-hidden="true" />
      {direction === "earlier" ? copy.journeys.earlier : copy.journeys.later}
    </Button>
  );
}

function LoadingRows() {
  const copy = useJourneysCopy();
  return (
    <div className="flex flex-col gap-5 px-4 py-3" aria-busy="true">
      <span className="sr-only">{copy.journeys.searching}</span>
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex flex-col gap-2">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-4 w-28" />
        </div>
      ))}
    </div>
  );
}

/** Nothing found: the message, what the filters left out and the way to search without them. */
function EmptyResults({ removed }: { removed: number }) {
  const copy = useJourneysCopy();
  const filtered = usePlannerStore(
    (state) =>
      state.categories.length < PLANNER_CATEGORIES.length ||
      state.operator.trim() !== "" ||
      state.preset !== "all",
  );
  const widen = usePlannerStore((state) => state.widen);
  return (
    <StateMessage
      kind="empty"
      title={copy.journeys.empty}
      description={removed > 0 ? copy.journeys.removed(removed) : undefined}
      action={
        filtered ? (
          <Button variant="secondary" onClick={() => void widen()}>
            {copy.journeys.widen}
          </Button>
        ) : undefined
      }
      className="py-8"
    />
  );
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * Brings the results of a search the visitor asked for to the top of the body that scrolls them, unless the shown
 * journey is already in view. Only that body moves: `scrollIntoView` would also scroll the clipped panel.
 */
function useScrollIntoView(ref: RefObject<HTMLElement | null>): void {
  const reveals = usePlannerStore((state) => state.reveals);
  useEffect(() => {
    const element = ref.current;
    if (reveals === 0 || !element) return;
    const container = scrollParent(element);
    if (!container) return;
    const frame = container.getBoundingClientRect();
    const shown = element.querySelector("[data-slot=journey-row][aria-pressed=true]");
    const top = resultsScrollTop(
      { top: frame.top, bottom: frame.bottom, scrollTop: container.scrollTop },
      element.getBoundingClientRect(),
      shown?.getBoundingClientRect() ?? null,
      RESULTS_TOP_GAP,
    );
    if (top === null) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo?.({ top, behavior: reduced ? "auto" : "smooth" });
  }, [ref, reveals]);
}

/** Find journeys leaves the page with its search, so a focus it held goes on to the results. */
function useFocusAfterSearch(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (document.activeElement === document.body && usePlannerStore.getState().reveals > 0) {
      ref.current?.focus({ preventScroll: true });
    }
  }, [ref]);
}

/** The hours the bars of the list stand under. */
function TimeAxis({ scale }: { scale: BarScale }) {
  const { journeys } = useJourneysCopy();
  const { clock } = useFormatters();
  if (scale.kind === "length") {
    return <p className="type-caption m-0 px-4 text-ink-muted">{journeys.barLength}</p>;
  }
  return (
    <div aria-hidden="true" data-slot="time-axis" className="relative mx-4 h-4">
      {scale.ticks.map((tick) => (
        <span
          key={tick.ms}
          className="num absolute -translate-x-1/2 text-[12px] text-ink-muted leading-4"
          style={{ left: `${Math.min(97, Math.max(3, tick.at * 100))}%` }}
        >
          {clock(tick.ms).slice(0, 2)}
        </span>
      ))}
    </div>
  );
}

function ResultsHead({
  journeys,
  headRef,
}: {
  journeys: readonly Journey[];
  headRef: RefObject<HTMLHeadingElement | null>;
}) {
  const copy = useJourneysCopy();
  const locale = useLocale();
  const order = usePlannerStore((state) => state.order);
  const setOrder = usePlannerStore((state) => state.setOrder);
  const first = journeys[0];
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4">
      <div className="flex flex-col">
        <span className="flex items-center gap-1">
          <h3 ref={headRef} tabIndex={-1} className="type-title m-0 outline-none">
            {copy.journeys.found(journeys.length)}
          </h3>
          <InfoTip label={copy.journeys.reliabilityAbout} align="start">
            {copy.journeys.reliability.rule}
          </InfoTip>
        </span>
        {first ? (
          <span className="type-caption text-ink-muted">
            {formatWeekday(locale, Date.parse(first.departure))}
          </span>
        ) : null}
      </div>
      {journeys.length > 1 ? (
        <Segmented
          label={copy.journeys.order}
          value={order}
          onValueChange={setOrder}
          options={JOURNEY_ORDERS.map((item) => ({
            value: item,
            label: copy.journeys.orders[item],
          }))}
        />
      ) : null}
    </div>
  );
}

function FailedResults({ error }: { error: JourneyError }) {
  const copy = useJourneysCopy();
  const search = usePlannerStore((state) => state.search);
  return (
    <StateMessage
      kind="error"
      title={copy.journeys.failedTitle}
      description={errorText(copy.journeys, error)}
      action={
        error === "busy" || error === "unavailable" ? (
          <Button variant="secondary" onClick={() => void search()}>
            {copy.journeys.retry}
          </Button>
        ) : undefined
      }
      className="py-8"
    />
  );
}

/** The shown journey under its row on a narrower screen; like the card beside the panel, Escape closes it first. */
function InlineDetails({ journey }: { journey: Journey }) {
  useEscape(closeJourneyDetails);
  return (
    <div className="px-2 pt-3 pb-4">
      <JourneyDetail journey={journey} headed={false} />
    </div>
  );
}

function JourneyItems({ journeys }: { journeys: readonly Journey[] }) {
  const order = usePlannerStore((state) => state.order);
  const reliability = usePlannerStore((state) => state.reliability);
  const selectedId = usePlannerStore((state) => state.selectedId);
  const select = usePlannerStore((state) => state.select);
  const inline = useMediaQuery(NARROW_DESKTOP_QUERY);
  const scale = useMemo(() => barScale(journeys), [journeys]);
  const listed = useMemo(
    () => orderJourneys(journeys, order, reliability),
    [journeys, order, reliability],
  );
  return (
    <>
      <TimeAxis scale={scale} />
      <ul className="m-0 flex list-none flex-col border-hairline border-y p-0">
        {listed.map((journey) => (
          <li key={journey.id} className="border-hairline border-b px-2 py-1 last:border-b-0">
            <JourneyRow
              journey={journey}
              scale={scale}
              selected={journey.id === selectedId}
              onSelect={() => select(journey.id)}
            />
            {inline && journey.id === selectedId ? <InlineDetails journey={journey} /> : null}
          </li>
        ))}
      </ul>
    </>
  );
}

function ReadyBody({ results }: { results: ReadyResults }) {
  const copy = useJourneysCopy();
  const head = useRef<HTMLHeadingElement>(null);
  useFocusAfterSearch(head);
  const found = results.journeys.length > 0;
  return (
    <>
      {found ? <ResultsHead journeys={results.journeys} headRef={head} /> : null}
      <PageButton direction="earlier" results={results} />
      {found ? (
        <JourneyItems journeys={results.journeys} />
      ) : (
        <EmptyResults removed={results.removed} />
      )}
      <PageButton direction="later" results={results} />
      <div role="status" className="flex flex-col gap-1 px-4">
        {results.pageError ? (
          <p className="type-caption m-0 text-ink">{errorText(copy.journeys, results.pageError)}</p>
        ) : null}
        {results.removed > 0 && found ? (
          <p className="type-caption m-0 text-ink-muted">
            {copy.journeys.removed(results.removed)}
          </p>
        ) : null}
        {results.liveUnavailable ? (
          <p className="type-caption m-0 text-ink">{copy.journeys.liveUnavailable}</p>
        ) : null}
        {results.partial ? (
          <p className="type-caption m-0 text-ink-muted">{copy.journeys.partial}</p>
        ) : null}
      </div>
      <div className="flex flex-col px-4">
        <p className="type-caption m-0 text-ink-muted">{copy.journeys.source}</p>
        <SourceNote
          sources={results.liveSources.flatMap(({ id, attribution, link, licence }) =>
            attribution === null ? [] : [{ key: id, text: attribution, link, licence: licence.id }],
          )}
        />
      </div>
    </>
  );
}

/**
 * The journeys found on one shared time axis, earliest or most reliable first, with Earlier and Later around them. The
 * chosen one is drawn on the map; its trains open beside the panel, or under its row on a narrower screen.
 */
export function JourneyResults() {
  const copy = useJourneysCopy();
  const results = usePlannerStore((state) => state.results);
  const section = useRef<HTMLElement>(null);
  useScrollIntoView(section);
  if (results.status === "idle") return null;
  return (
    <section
      ref={section}
      aria-label={copy.journeys.results}
      className="flex scroll-mt-2 flex-col gap-2 pb-4"
    >
      {results.status === "loading" ? <LoadingRows /> : null}
      {results.status === "error" ? <FailedResults error={results.error} /> : null}
      {results.status === "ready" ? <ReadyBody results={results} /> : null}
    </section>
  );
}

import { useCopy } from "@gerlines/i18n/react";
import { useTrainCardCopy } from "@gerlines/i18n/train-card";
import { Badge, CategoryMark, cn } from "@gerlines/ui";
import { type ReactNode, useRef } from "react";
import { useCardHeadingFocus } from "../../../a11y/card-focus.ts";
import type { ShortRun, TrainCardModel } from "../model.ts";
import { DelayPill } from "./DelayPill.tsx";

export interface TitleWords {
  readonly line: (line: string) => string;
  readonly trainNumber: (number: string) => string;
}

/** The title as the card writes it: a bare number is never a title, it reads Train 541 or Line 527. */
export function trainTitle(model: TrainCardModel, words: TitleWords, fallback: string): string {
  if (model.title === null) {
    return fallback;
  }
  switch (model.titleKind) {
    case "line":
      return words.line(model.title);
    case "number":
      return words.trainNumber(model.title);
    default:
      return model.title;
  }
}

/** One long word (Lößnitzgrundbahn) must fit the title column, so the size steps down with its length. */
export function titleSizeClass(title: string): string {
  const longest = title.split(/\s+/).reduce((most, word) => Math.max(most, word.length), 0);
  if (longest >= 17) {
    return "text-[20px]";
  }
  if (longest >= 13) {
    return "text-[22px] sm:text-[24px]";
  }
  return "text-[28px] sm:text-[32px]";
}

const CAPTION = "type-caption inline-flex max-w-[11rem] items-center gap-1.5 text-ink-muted";

/** Under the delay: where it holds (at the next stop, or now), or that there is no realtime data or it is old. */
function DelayCaption({ model }: { model: TrainCardModel }) {
  const copy = useCopy();
  const card = useTrainCardCopy();
  if (!model.realtime || model.stale) {
    return (
      <span className={CAPTION}>
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full shadow-[inset_0_0_0_2px_var(--gl-ink-muted)]"
        />
        {model.realtime ? copy.live.stale : copy.card.timetableOnly}
      </span>
    );
  }
  if (model.delayNow) {
    return <span className={CAPTION}>{copy.card.now}</span>;
  }
  if (model.delayStop !== null) {
    return (
      <span className={cn(CAPTION, "justify-end text-right")}>
        <span className="min-w-0 text-balance">{card.delayAt(model.delayStop)}</span>
      </span>
    );
  }
  return (
    <span className={CAPTION}>
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-ink" />
      {copy.card.realtime}
    </span>
  );
}

function useBadgeText(model: TrainCardModel): string {
  const copy = useCopy();
  switch (model.badge) {
    case "named":
      return copy.categories[model.category].badge;
    case "bus":
    case "urban":
      return copy.train.badge[model.badge];
    default:
      return copy.card.train;
  }
}

function useSubtitleText(model: TrainCardModel): string | null {
  const train = useCopy().train;
  const { subtitle } = model;
  if (subtitle === null) return null;
  return subtitle.kind === "line" ? train.line(subtitle.value) : train.trainNumber(subtitle.value);
}

const CHIP = "h-[22px] rounded-md px-2 text-[12px]";

export function CategoryBadge({ model }: { model: TrainCardModel }) {
  const train = useCopy().train;
  const badge = useBadgeText(model);
  const subtitle = useSubtitleText(model);
  return (
    <span className="type-label flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ink-muted">
      <span className="inline-flex min-w-0 items-center gap-2">
        <CategoryMark category={model.category} size={12} />
        <span className="min-w-0 whitespace-nowrap">{badge}</span>
      </span>
      {subtitle ? (
        <Badge variant="default" data-slot="line-chip" className={cn(CHIP, "num")}>
          {subtitle}
        </Badge>
      ) : null}
      {model.added ? (
        <Badge variant="outline" className={cn(CHIP, "text-ink-muted")}>
          {train.added}
        </Badge>
      ) : null}
    </span>
  );
}

function TitleBlock({
  model,
  headingId,
}: {
  model: TrainCardModel;
  headingId: string | undefined;
}) {
  const copy = useCopy();
  const title = trainTitle(model, copy.train, copy.card.train);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useCardHeadingFocus(headingRef);
  return (
    <div className="col-start-1 flex min-w-0 flex-col self-start">
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className={cn("type-headline min-w-0 wrap-anywhere outline-none", titleSizeClass(title))}
      >
        {title}
      </h2>
    </div>
  );
}

/** The delay of a card head as a pill of its class; a train without realtime data keeps the neutral words. */
export function HeadDelay({ minutes, realtime }: { minutes: number | null; realtime: boolean }) {
  const copy = useCopy();
  return <DelayPill minutes={minutes} labels={copy.delay} muted={!realtime} />;
}

function DelaySlot({ model, row }: { model: TrainCardModel; row: string }) {
  const train = useCopy().train;
  if (model.cancelled) {
    return (
      <div className={cn("col-start-2 flex flex-col items-end self-start pt-1", row)}>
        <Badge variant="error" className="h-7 px-3">
          {train.cancelled}
        </Badge>
      </div>
    );
  }
  return (
    <div
      data-slot="head-delay"
      className={cn(
        "col-start-2 row-span-2 flex flex-col items-end gap-1.5 self-start pt-0.5 text-right",
        row,
      )}
    >
      <HeadDelay minutes={model.delayMinutes} realtime={model.realtime} />
      <DelayCaption model={model} />
    </div>
  );
}

export function ShortRunNote({ shortRun }: { shortRun: ShortRun }) {
  const train = useCopy().train;
  return (
    <p className="type-label flex items-baseline gap-2 text-ink">
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 translate-y-[-2px] rounded-full bg-error"
      />
      <span className="min-w-0 wrap-break-word">
        {shortRun.kind === "ends-early"
          ? train.endsEarly(shortRun.cancelled, shortRun.stop.name)
          : train.stopsCancelled(shortRun.cancelled)}
      </span>
    </p>
  );
}

export function CardHead({
  model,
  peek,
  closeSlot,
  showBadge = true,
  headingId,
}: {
  model: TrainCardModel;
  peek: boolean;
  closeSlot: ReactNode;
  showBadge?: boolean;
  headingId?: string;
}) {
  const copy = useCopy();
  const train = useCopy().train;
  return (
    <header className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 px-4">
      {showBadge ? (
        <div
          className={cn(
            "col-span-2 flex items-center justify-between gap-2",
            closeSlot ? "min-h-target" : "pb-1",
          )}
        >
          <CategoryBadge model={model} />
          {closeSlot}
        </div>
      ) : null}
      <TitleBlock model={model} headingId={headingId} />
      <DelaySlot model={model} row={showBadge ? "row-start-2" : "row-start-1"} />
      <p className="type-body-strong col-start-1 mt-1.5 wrap-break-word">
        {train.to(model.destination)}
        {model.destinationNote ? ` (${model.destinationNote})` : ""}
      </p>
      {model.shortRun ? (
        <div className="col-span-2 mt-1">
          <ShortRunNote shortRun={model.shortRun} />
        </div>
      ) : null}
      {peek ? null : (
        <p className="type-label col-span-2 mt-0.5 font-normal text-ink-muted">
          {model.operator ?? `${copy.card.operator}: ${copy.card.operatorMissing}`}
        </p>
      )}
    </header>
  );
}

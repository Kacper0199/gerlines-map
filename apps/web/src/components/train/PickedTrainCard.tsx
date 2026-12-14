import { useLinesCopy } from "@gerlines/i18n/lines";
import { usePlaybackCopy } from "@gerlines/i18n/playback";
import { useCopy, useFormatters } from "@gerlines/i18n/react";
import { BottomSheet, CategoryMark, IconButton } from "@gerlines/ui";
import { CloseIcon } from "@gerlines/ui/icons";
import type { ReactNode } from "react";
import { returnToMap } from "../../a11y/focus.ts";
import { wholeDelayMinutes } from "../../modes/delay.ts";
import type { CategoryKey } from "../../motion/categories.ts";
import { useAppStore } from "../../state/store.ts";
import { StandaloneOnly } from "../shell/panel/host.tsx";
import { apiTrainTitle } from "./bare-name.ts";
import { DelayPill } from "./card/DelayPill.tsx";
import type { PickedTrain } from "./picked-trains.ts";

const MARKS: Readonly<Record<string, CategoryKey>> = {
  hsr: "hsr",
  ld: "ld",
  night: "night",
  rfast: "rfast",
  reg: "reg",
  sbahn: "sbahn",
  urban: "sbahn",
};

function markOf(train: PickedTrain["entry"]["train"]): CategoryKey | null {
  return train.foreign ? "foreign" : (MARKS[train.category] ?? null);
}

function Frame({ phone, children }: { phone: boolean; children: (close: ReactNode) => ReactNode }) {
  const copy = useCopy();
  const select = useAppStore((state) => state.select);
  const close = (
    <IconButton
      label={copy.card.close}
      variant="secondary"
      onClick={() => {
        select(null);
        returnToMap();
      }}
    >
      <CloseIcon aria-hidden="true" />
    </IconButton>
  );
  if (phone) {
    return (
      <BottomSheet
        label={copy.card.label}
        expandLabel={copy.card.expand}
        collapseLabel={copy.card.collapse}
        expandable={false}
        trailing={close}
        className="pointer-events-auto z-20"
      >
        {children(null)}
      </BottomSheet>
    );
  }
  return (
    <article
      aria-label={copy.card.label}
      className="card-surface pointer-events-auto flex min-h-0 flex-col overflow-y-auto pt-2"
    >
      {children(
        <StandaloneOnly>
          <div className="-mr-3">{close}</div>
        </StandaloneOnly>,
      )}
    </article>
  );
}

/**
 * The card of a train picked from the list of running trains while a playback runs: the list's own row of that moment
 * (title, destination, next stop and delay), so the list and the card agree; the map's Follow and Route need the train
 * picked on the map. Without such a row it says so in one line.
 */
export function PickedTrainCard({ phone, picked }: { phone: boolean; picked: PickedTrain | null }) {
  const copy = useCopy();
  const lines = useLinesCopy();
  const { history } = usePlaybackCopy();
  const { clock } = useFormatters();
  if (picked === null) {
    return (
      <Frame phone={phone}>
        {(close) => (
          <div className="flex items-start justify-between gap-2 px-4 pb-4">
            <p className="type-body pt-2 text-ink" data-slot="picked-train-none">
              {history.cardNone}
            </p>
            {close}
          </div>
        )}
      </Frame>
    );
  }
  const { entry, atMs } = picked;
  const title = apiTrainTitle(entry.train, copy.train);
  const mark = markOf(entry.train);
  const minutes = entry.delaySeconds === null ? null : wholeDelayMinutes(entry.delaySeconds);
  return (
    <Frame phone={phone}>
      {(close) => (
        <div className="flex flex-col gap-3 px-4 pb-4" data-slot="picked-train">
          <div className="flex min-h-target items-center justify-between gap-2">
            <span className="type-label flex min-w-0 items-center gap-2 text-ink-muted">
              {mark === null ? null : (
                <>
                  <CategoryMark category={mark} size={12} />
                  <span>{copy.categories[mark].badge}</span>
                </>
              )}
            </span>
            {close}
          </div>
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col">
              <h2 className="type-headline m-0 min-w-0 wrap-anywhere text-[28px]">{title}</h2>
              <span className="type-label mt-1 font-normal text-ink-muted">
                {lines.towards(entry.destination.name)}
              </span>
            </div>
            <DelayPill minutes={minutes} labels={copy.delay} size="row" />
          </div>
          {entry.next ? (
            <p className="type-body m-0 text-ink">
              {lines.pickTrain.next(entry.next.name, clock(Date.parse(entry.next.arrival)))}
            </p>
          ) : null}
          <p className="type-caption m-0 border-t pt-3 text-ink-muted">
            {history.cardListed(clock(atMs))}
          </p>
        </div>
      )}
    </Frame>
  );
}

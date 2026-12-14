import { useCopy, useFormatters, useLocale } from "@gerlines/i18n/react";
import { InfoTip, Num } from "@gerlines/ui";
import { useEffect, useId, useState } from "react";
import { InViewButton } from "../../../inview/InViewEntry.tsx";
import { usePlaybackStore } from "../../../playback/store.ts";
import { useAppStore } from "../../../state/store.ts";
import { heldSinceMs, liveLabel } from "../live-label.ts";
import { barSegments, countsKnown } from "./legend-model.ts";
import { LegendBar, LegendGrid, useLegendEntries } from "./TrainLegend.tsx";
import { useCountUp } from "./use-count-up.ts";

/** How long the count of trains without a track must stand still before it is said: their tracks load in bursts. */
export const SETTLE_MS = 2500;

/**
 * True once `value` has stood still for `SETTLE_MS`, and from then on. While the tracks of the first frame load, the
 * count of trains without one falls from nearly all to the few that stay, and a figure that is still falling is not said.
 */
function useSettled(value: number, known: boolean): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!known || settled) return;
    const timer = window.setTimeout(() => setSettled(true), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [value, known, settled]);
  return settled;
}

/** What the count holds, behind the info button beside it; the figures only once they stand still. */
function Counted({ settled }: { settled: boolean }) {
  const { shell } = useCopy();
  const format = useFormatters();
  const trips = useAppStore((state) => state.status.trips);
  const untracked = useAppStore((state) => state.status.untracked);
  const realtime = useAppStore((state) => state.status.realtime);
  if (!settled) return <span data-slot="now-counted">{shell.home.counted}</span>;
  return (
    <span data-slot="now-counted">
      {untracked > 0
        ? shell.home.drawn(format.count(trips), format.count(untracked))
        : shell.home.knownDrawn}
      {realtime > 0 ? ` ${shell.home.realtime(format.count(realtime))}` : null}
      {` ${shell.home.counted}`}
    </span>
  );
}

/**
 * How many trains run now, how the drawn ones split by the colours of the map, and how many the map cannot draw. The
 * status counts the trains with a track (`trips`, the ones the legend splits) apart from those without one
 * (`untracked`), so the number is their sum. Until the first frame is applied the number and the counts are missing,
 * never zero; the number counts up once per visit.
 */
export function NowInGermany() {
  const copy = useCopy();
  const locale = useLocale();
  const titleId = useId();
  const status = useAppStore((state) => state.status);
  const known = countsKnown(status);
  const entries = useLegendEntries();
  const running = status.trips + status.untracked;
  const total = useCountUp(known ? running : null);
  const settled = useSettled(status.untracked, known);
  const format = useFormatters();
  const heldSince = heldSinceMs(status);
  const playback = usePlaybackStore((state) => state.state !== null);
  const title =
    playback && status.dataTimeMs !== undefined
      ? copy.shell.home.titleAt(format.clock(status.dataTimeMs))
      : copy.shell.home.title;
  return (
    <section aria-labelledby={titleId} data-slot="now-in-germany" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="type-title m-0">
            {title}
          </h2>
          <InViewButton className="-my-1" />
        </div>
        {total === null ? (
          <p className="type-label m-0 flex h-9 items-center text-ink-muted">
            {liveLabel(copy, status)}
          </p>
        ) : (
          <p data-slot="now-total" className="m-0 flex items-baseline gap-2.5">
            <Num
              value={total}
              locale={locale}
              className="font-semibold text-[32px] text-ink leading-9"
            />
            <span className="inline-flex items-center gap-2">
              <span className="type-label">
                {heldSince === null
                  ? copy.shell.home.running(running)
                  : copy.shell.home.asOf(format.clock(heldSince))}
              </span>
              <InfoTip label={copy.shell.home.info} align="start">
                <Counted settled={settled} />
              </InfoTip>
            </span>
          </p>
        )}
      </div>
      {total !== null && heldSince !== null ? (
        <p role="status" data-slot="now-held" className="type-label m-0 text-ink">
          {`${liveLabel(copy, status)}. ${copy.shell.home.lastKnown}`}
        </p>
      ) : null}
      <LegendBar segments={barSegments(entries)} />
      <LegendGrid entries={entries} label={copy.legend.label} />
    </section>
  );
}

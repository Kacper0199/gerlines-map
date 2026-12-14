import { useCopy, useFormatters } from "@gerlines/i18n/react";
import { Button, ClockText, cn } from "@gerlines/ui";
import { HistoryIcon } from "@gerlines/ui/icons";
import { lazy, type RefObject, Suspense, useEffect, useRef } from "react";
import { NARROW_PANEL_QUERY, PHONE_QUERY, useMediaQuery } from "../../../hooks/use-media-query.ts";
import { setGrownDock } from "../../../map/view-padding.ts";
import { usePlaybackStore } from "../../../playback/store.ts";
import { useAppStore } from "../../../state/store.ts";
import { StatusTrigger } from "../../../status/StatusTrigger.tsx";
import { liveLabel } from "../live-label.ts";

const loadBar = () => import("../../../playback/PlaybackBar.tsx");
const PlaybackBar = lazy(loadBar);

/** The bar and the figures of its day load one after the other; the map moves once for both where it can. */
const DOCK_SETTLE_MS = 160;

function preload(): void {
  void loadBar().catch(() => undefined);
}

/**
 * The state of the data as the button of the status popover, the time of the data and its day. Grown into the
 * playback bar the day stands in its own button, so the readout leaves it out. On a phone a failure's longer words
 * take the day's room, so the day is then only read out.
 */
function Readout({ withDay = true }: { withDay?: boolean }) {
  const copy = useCopy();
  const format = useFormatters();
  const narrow = useMediaQuery(NARROW_PANEL_QUERY);
  const phone = useMediaQuery(PHONE_QUERY);
  const status = useAppStore((state) => state.status);
  const healthy =
    (status.state === "live" || status.state === "recorded") && status.tracksReady !== false;
  return (
    <div
      data-slot="dock-readout"
      className={cn(
        "flex h-10 min-w-0 items-center whitespace-nowrap",
        !withDay && "@max-[340px]:[&_[data-slot=status-trigger]>span[aria-hidden=true]]:sr-only",
      )}
    >
      <StatusTrigger
        label={liveLabel(copy, status)}
        healthy={healthy}
        live={status.state === "live" && healthy}
      />
      {status.dataTimeMs === undefined ? null : (
        <>
          <ClockText
            text={format.clock(status.dataTimeMs)}
            className="num px-1 font-semibold text-[17px] text-ink"
          />
          {withDay ? (
            <span
              data-slot="dock-day"
              className={cn(
                "control-label truncate pr-3 pl-1.5 text-[13px] text-ink-muted max-[340px]:sr-only @max-[340px]/dock:sr-only",
                phone && (status.state === "error" || status.state === "stale") && "sr-only",
              )}
            >
              {narrow ? format.dayShort(status.dataTimeMs) : format.day(status.dataTimeMs)}
            </span>
          ) : (
            <span aria-hidden="true" className="w-2" />
          )}
        </>
      )}
    </div>
  );
}

/** Tells the map how tall the grown dock is, so the country is fitted above it. */
function useGrownHeight(dock: RefObject<HTMLDivElement | null>, grown: boolean): void {
  useEffect(() => {
    const element = dock.current;
    if (!grown || element === null || typeof ResizeObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => setGrownDock(element.offsetHeight), DOCK_SETTLE_MS);
    });
    observer.observe(element);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      setGrownDock(null);
    };
  }, [dock, grown]);
}

/**
 * The time dock (DESIGN.md, Glass controls): one glass pill with the state of the data, its time and day and the
 * History button. History grows the same pill into the playback bar, which loads on that first press; a playback keeps
 * it grown until Back to live. Nothing of the past is offered where no live map can play it. A slim dock keeps only its
 * head row and the ruler, for the phone while a train card is open under it.
 */
export function TimeDock({ className, slim = false }: { className?: string; slim?: boolean }) {
  const dock = useRef<HTMLDivElement>(null);
  const copy = useCopy();
  const available = usePlaybackStore((state) => state.send !== null);
  const playing = usePlaybackStore((state) => state.state !== null);
  const open = usePlaybackStore((state) => state.panelOpen);
  const openPanel = usePlaybackStore((state) => state.openPanel);
  const grown = open || playing;
  useGrownHeight(dock, grown);
  const readout = <Readout withDay={!grown} />;
  const wasGrown = useRef(grown);
  useEffect(() => {
    const shrunk = wasGrown.current && !grown;
    wasGrown.current = grown;
    if (!shrunk) return;
    const active = document.activeElement;
    if (active === null || active === document.body) {
      document.querySelector<HTMLElement>("[data-slot=history-button]")?.focus();
    }
  }, [grown]);
  return (
    <div
      ref={dock}
      data-slot="time-dock"
      data-grown={grown}
      data-slim={slim}
      className={cn(
        "glass-chrome pointer-events-auto flex max-w-full",
        grown ? "w-[min(860px,100%)] rounded-[26px] p-2" : "rounded-pill p-1.5",
        className,
      )}
    >
      {grown ? (
        <Suspense fallback={readout}>
          <PlaybackBar live={readout} slim={slim} />
        </Suspense>
      ) : (
        <div className="flex min-w-0 items-center">
          {readout}
          {available ? (
            <>
              <span aria-hidden="true" className="mr-1.5 h-6 w-px shrink-0 bg-ink/12" />
              <Button
                variant="quiet"
                data-slot="history-button"
                aria-expanded={false}
                onPointerEnter={preload}
                onFocus={preload}
                onClick={openPanel}
                aria-label={copy.playback.open}
                className="shrink-0 bg-ink/8 text-ink hover:bg-ink/12 max-[820px]:w-target max-[820px]:px-0 @max-[400px]/dock:w-target @max-[400px]/dock:px-0"
              >
                <HistoryIcon size={18} />
                <span
                  aria-hidden="true"
                  className="control-label max-[820px]:sr-only @max-[400px]/dock:sr-only"
                >
                  {copy.playback.open}
                </span>
              </Button>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}

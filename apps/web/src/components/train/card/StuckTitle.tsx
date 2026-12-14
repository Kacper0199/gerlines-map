import { useCopy } from "@gerlines/i18n/react";
import { cn, DelayValue } from "@gerlines/ui";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TrainCardModel } from "../model.ts";
import { trainTitle } from "./CardHead.tsx";

const BAR_HEIGHT_PX = 40;

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * True once the title inside `head` has slid under the bar at the top of its scroller, so the bar can take over the
 * moment the title is covered, not after it has left the scroller.
 */
export function useScrolledAway(head: HTMLElement | null): boolean {
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!head || typeof IntersectionObserver === "undefined") {
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const latest = entries[entries.length - 1];
        if (latest) {
          setAway(!latest.isIntersecting);
        }
      },
      { root: scrollerOf(head), rootMargin: `-${BAR_HEIGHT_PX}px 0px 0px 0px` },
    );
    observer.observe(head.querySelector("h2") ?? head);
    return () => {
      observer.disconnect();
      setAway(false);
    };
  }, [head]);
  return away;
}

/**
 * The title and the delay of the card, pinned at the top of its scroller while the card head is scrolled away
 * (`useScrolledAway`). It is the first child of the scroller, so it pins to the top even when the card is too short
 * to scroll the head out. Once shown it stays mounted and takes no room in the flow: it fades and settles in as an opaque strip of the surface (the
 * rows under it never read through, not even over the glass panel), and fades out to uncover the head's actions, so nothing pops in on a scroll. The phone sheet has its own head
 * with Close, so the bar is then hidden from assistive technology, which reads the real heading; on a desktop the bar
 * carries Close (`closeSlot`) and only its title and delay are hidden. A hidden bar is inert.
 */
export function StuckTitle({
  model,
  head,
  closeSlot,
  onLeaveWithFocus,
}: {
  model: TrainCardModel;
  /** The card head; the bar shows while its title is scrolled away. The bar alone renders on that change. */
  head: HTMLElement | null;
  closeSlot?: ReactNode;
  /** Called as the bar goes away while the focus is inside it, so the focus does not fall to the page. */
  onLeaveWithFocus?: () => void;
}) {
  const shown = useScrolledAway(head);
  const seen = useRef(false);
  seen.current ||= shown;
  const root = useRef<HTMLDivElement>(null);
  const leave = useRef(onLeaveWithFocus);
  leave.current = onLeaveWithFocus;
  const wasShown = useRef(shown);
  useLayoutEffect(() => {
    if (wasShown.current && !shown && root.current?.contains(document.activeElement)) {
      leave.current?.();
    }
    wasShown.current = shown;
  }, [shown]);
  useLayoutEffect(() => {
    const node = root.current;
    return () => {
      if (node?.contains(document.activeElement)) leave.current?.();
    };
  }, []);
  const copy = useCopy();
  const title = trainTitle(model, copy.train, copy.card.train);
  const hidden = closeSlot === undefined || !shown;
  const titleHidden = closeSlot === undefined ? undefined : "true";
  return (
    <div
      ref={root}
      data-slot="stuck-title"
      data-state={shown ? "shown" : "hidden"}
      aria-hidden={hidden || undefined}
      inert={!shown}
      className="pointer-events-none sticky top-0 z-30 -mb-3 h-0"
    >
      {seen.current ? (
        <div
          className={cn(
            "flex h-10 items-center justify-between gap-3 border-b border-hairline bg-surface px-4",
            "transition-[opacity,translate] duration-(--gl-duration-section) ease-out starting:-translate-y-1 starting:opacity-0",
            shown ? "pointer-events-auto opacity-100" : "-translate-y-1 opacity-0",
          )}
        >
          <span aria-hidden={titleHidden} className="type-body-strong min-w-0 truncate">
            {title}
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {model.cancelled ? (
              <span aria-hidden={titleHidden} className="type-label shrink-0 text-error">
                {copy.train.cancelled}
              </span>
            ) : (
              <span aria-hidden={titleHidden}>
                <DelayValue
                  minutes={model.delayMinutes}
                  labels={copy.delay}
                  size="inline"
                  className={model.realtime ? "shrink-0" : "shrink-0 text-ink-muted"}
                />
              </span>
            )}
            {closeSlot}
          </span>
        </div>
      ) : null}
    </div>
  );
}

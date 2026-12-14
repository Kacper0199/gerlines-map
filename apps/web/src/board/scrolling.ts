import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useBoardStore } from "./store.ts";

/** The element that scrolls the board: the panel on the desktop, the sheet on the phone. */
export function scrollerOf(element: HTMLElement | null): HTMLElement | null {
  for (let node = element?.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/** With fewer rows than this a board looks empty, so further hours load without scrolling. */
export const ROWS_WITHOUT_SCROLLING = 8;

/** Loads the next hour when the end of the list comes near: while the reader scrolls, or while there is little to see. */
export function useLoadOnApproach(
  mark: RefObject<HTMLElement | null>,
  ready: boolean,
  short: boolean,
  load: () => void,
): void {
  useEffect(() => {
    const element = mark.current;
    if (!ready || element === null || typeof IntersectionObserver === "undefined") return;
    const scroller = scrollerOf(element);
    const observer = new IntersectionObserver(
      (entries) => {
        const wanted = short || (scroller?.scrollTop ?? 0) > 0;
        if (wanted && entries.some((entry) => entry.isIntersecting)) load();
      },
      { root: scroller, rootMargin: "240px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [mark, ready, short, load]);
}

/**
 * Keeps the rows where they are on screen when an earlier hour is put above them: `hold` before asking for it, and the
 * scroller makes up for the difference once the earlier rows are there.
 */
export function useHoldPlace(root: RefObject<HTMLElement | null>, back: number): () => void {
  const held = useRef<{ key: string; top: number } | null>(null);
  useLayoutEffect(() => {
    const before = held.current;
    const scroller = scrollerOf(root.current);
    held.current = null;
    if (before === null || scroller === null) return;
    const row = root.current?.querySelector(`[data-row="${CSS.escape(before.key)}"]`);
    if (row) scroller.scrollTop += row.getBoundingClientRect().top - before.top;
  }, [root, back]);
  return useCallback(() => {
    const row = root.current?.querySelector<HTMLElement>("[data-row]");
    const key = row?.dataset.row;
    held.current = row && key ? { key, top: row.getBoundingClientRect().top } : null;
  }, [root]);
}

/** Gives back the scroll position and the focus a board had when a train was opened from it. */
export function useReturnPlace(root: RefObject<HTMLElement | null>, ready: boolean): void {
  const done = useRef(false);
  useLayoutEffect(() => {
    const scroller = scrollerOf(root.current);
    if (!ready || scroller === null || done.current) return;
    done.current = true;
    const { scrollTop, openedKey, remember } = useBoardStore.getState();
    scroller.scrollTop = scrollTop;
    if (openedKey === null) return;
    const opened = root.current?.querySelector<HTMLElement>(
      `[data-row="${CSS.escape(openedKey)}"] button`,
    );
    opened?.focus({ preventScroll: true });
    opened?.scrollIntoView({ block: "nearest" });
    remember({ openedKey: null });
  }, [root, ready]);
  useEffect(() => {
    const scroller = scrollerOf(root.current);
    if (scroller === null) return;
    const onScroll = () => {
      if (done.current) useBoardStore.getState().remember({ scrollTop: scroller.scrollTop });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [root]);
}

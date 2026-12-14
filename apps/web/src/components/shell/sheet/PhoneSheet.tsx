import { cn } from "@gerlines/ui";
import {
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { isLastStop, tabbables } from "../../../a11y/tabbable.ts";
import {
  type Detent,
  type DetentHeights,
  detentHeights,
  lowerForTabOut,
  nextOnPress,
  raiseForFocus,
  releaseVelocity,
  rubberBand,
  type Sample,
  settle,
  stepDetent,
} from "./detents.ts";

/** The sheet stops under the search pill: 12 px edge, the 48 px pill and 8 px of air. */
export const SHEET_TOP_INSET = 68;
const DRAG_START_PX = 8;
const GRAB = "[data-sheet-grab], [data-slot=panel-nav]";
const INTERACTIVE = "input, textarea, select, [contenteditable=true], [role=slider]";
/** A list that scrolls at the half too, such as the conversation, whose answer runs longer than the half sheet. */
const SCROLLS_AT_HALF = "[data-sheet-scroll]";

function scrollsAtHalf(target: Element): boolean {
  const list = target.closest(SCROLLS_AT_HALF);
  return list !== null && list.scrollHeight > list.clientHeight;
}

export interface SheetLabels {
  /** The handle's name at the peek, at the half and at the full height: what a press does next. */
  readonly expand: string;
  readonly full: string;
  readonly collapse: string;
}

interface Drag {
  readonly pointerId: number;
  readonly startY: number;
  readonly startX: number;
  readonly startHeight: number;
  active: boolean;
  readonly samples: Sample[];
}

function viewportHeight(): number {
  return window.visualViewport?.height ?? window.innerHeight;
}

function useHeights(peek: number, halfShare?: number): DetentHeights {
  const [height, setHeight] = useState(viewportHeight);
  useEffect(() => {
    const update = () => setHeight(viewportHeight());
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
    };
  }, []);
  return detentHeights(height, peek, SHEET_TOP_INSET, halfShare);
}

/**
 * The phone's one bottom sheet with three detents: a peek, a little over half the screen, and the full height under the
 * search pill. It follows the finger while it is dragged and settles on a detent by where and how fast it was let go,
 * in 260 ms with the design curve, a cut under reduced motion. Below the full height a drag anywhere on the sheet moves
 * it, so its content does not scroll there; at the full height the content scrolls and the handle and the navigation row
 * move the sheet; a list marked `data-sheet-scroll` scrolls at the half as well while it overflows. The handle is a button
 * that steps through the detents; the arrow keys step one detent. A control that takes the keyboard focus below the fold
 * raises a sheet at its peek to the half and no higher, and the content scrolls to it, so the focus is never hidden under
 * the edge of the screen and what floats above the sheet stays in reach; a press does not raise it, since a sheet that
 * moves under the pointer would take the press away from its control. Tab from the last control of a sheet at the full
 * height lowers it to the half and goes on to the first control of `next`, which the full height covers. Below the full
 * height a view may fold what stands before its first facts (`group-data-[detent=half]/phone-sheet`). The
 * visible height is published as `--gl-sheet-h` for what floats above the sheet and through `onHeight` for the map.
 */
export function PhoneSheet({
  label,
  labels,
  peek,
  halfShare,
  detent,
  onDetentChange,
  onHeight,
  header,
  next,
  children,
  className,
}: {
  label: string;
  labels: SheetLabels;
  /** The height of the peek in px, without the safe area at the bottom. */
  peek: number;
  /** The share of the screen the half takes, where a view leaves the map more room. */
  halfShare?: number | undefined;
  detent: Detent;
  onDetentChange: (detent: Detent) => void;
  /** The height the sheet rests at, in px, whenever it changes. */
  onHeight?: (height: number) => void;
  /** What stays at the top of the sheet under the handle, part of the grab area. */
  header?: ReactNode;
  /** What follows the sheet in page order, where Tab goes on from the sheet's last control. */
  next?: () => HTMLElement | null;
  children: ReactNode;
  className?: string;
}) {
  const sheet = useRef<HTMLElement>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [dragging, setDragging] = useState(false);
  const heights = useHeights(peek, halfShare);
  const resting = heights[detent];

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--gl-sheet-h", `${Math.min(resting, heights.half)}px`);
    onHeight?.(Math.min(resting, heights.half));
  }, [resting, heights.half, onHeight]);
  useEffect(
    () => () => {
      document.documentElement.style.removeProperty("--gl-sheet-h");
    },
    [],
  );

  const follow = (height: number) => {
    const element = sheet.current;
    if (!element) return;
    element.style.height = `${height}px`;
    document.documentElement.style.setProperty(
      "--gl-sheet-h",
      `${Math.min(height, heights.half)}px`,
    );
  };

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !(event.target instanceof Element) || drag.current) return;
    if (event.target.closest(INTERACTIVE)) return;
    if (detent === "full" && !event.target.closest(GRAB)) return;
    if (detent === "half" && scrollsAtHalf(event.target)) return;
    const current: Drag = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startX: event.clientX,
      startHeight: sheet.current?.getBoundingClientRect().height ?? resting,
      active: false,
      samples: [{ y: event.clientY, time: event.timeStamp }],
    };
    drag.current = current;

    const move = (moved: globalThis.PointerEvent) => {
      if (moved.pointerId !== current.pointerId) return;
      const dy = moved.clientY - current.startY;
      if (!current.active) {
        const dx = moved.clientX - current.startX;
        if (Math.abs(dy) < DRAG_START_PX || Math.abs(dy) < Math.abs(dx)) return;
        current.active = true;
        setDragging(true);
      }
      current.samples.push({ y: moved.clientY, time: moved.timeStamp });
      if (current.samples.length > 12) current.samples.shift();
      follow(rubberBand(current.startHeight - dy, heights));
    };
    const end = (ended: globalThis.PointerEvent) => {
      if (ended.pointerId !== current.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      drag.current = null;
      if (!current.active) return;
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
      setDragging(false);
      const height = current.startHeight - (ended.clientY - current.startY);
      const next =
        ended.type === "pointercancel"
          ? detent
          : settle(
              height,
              releaseVelocity(current.samples, { y: ended.clientY, time: ended.timeStamp }),
              heights,
              detent,
            );
      if (sheet.current) sheet.current.style.height = `${heights[next]}px`;
      document.documentElement.style.setProperty(
        "--gl-sheet-h",
        `${Math.min(heights[next], heights.half)}px`,
      );
      if (next !== detent) onDetentChange(next);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const onHandleKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    onDetentChange(stepDetent(detent, event.key === "ArrowUp"));
  };

  const onFocus = (event: FocusEvent<HTMLElement>) => {
    if (detent === "full" || dragging || !event.target.matches(":focus-visible")) return;
    const edge = sheet.current?.getBoundingClientRect();
    const target = event.target.getBoundingClientRect();
    if (!edge || target.height === 0) return;
    if (target.bottom <= edge.top + resting) return;
    const raised = raiseForFocus(detent);
    if (raised !== detent) onDetentChange(raised);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const lowered = lowerForTabOut(detent);
    const root = sheet.current;
    const after = next?.();
    if (lowered === detent || !root || !after || !(event.target instanceof Element)) return;
    if (!isLastStop(root, event.target)) return;
    flushSync(() => onDetentChange(lowered));
    const first = tabbables(after)[0];
    if (!first) return;
    event.preventDefault();
    first.focus();
  };

  return (
    <section
      ref={sheet}
      aria-label={label}
      data-slot="phone-sheet"
      data-detent={detent}
      data-dragging={dragging || undefined}
      style={{ height: resting }}
      onPointerDown={onPointerDown}
      onClickCapture={(event) => {
        if (!suppressClick.current) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      className={cn(
        "group/phone-sheet card-surface pointer-events-auto fixed inset-x-0 bottom-0 z-20 flex flex-col overflow-hidden rounded-t-xl rounded-b-none border-b-0 pb-[env(safe-area-inset-bottom,0px)]",
        "transition-[height] duration-(--gl-duration-sheet) ease-(--gl-ease-out) will-change-[height] motion-reduce:transition-none data-dragging:transition-none",
        className,
      )}
    >
      <div data-sheet-grab="" className="flex shrink-0 touch-none flex-col">
        <button
          type="button"
          data-slot="sheet-handle"
          aria-expanded={detent !== "peek"}
          aria-label={
            detent === "peek" ? labels.expand : detent === "half" ? labels.full : labels.collapse
          }
          onClick={() => onDetentChange(nextOnPress(detent))}
          onKeyDown={onHandleKey}
          className="focus-ring grid h-7 w-full shrink-0 place-items-center rounded-t-xl focus-visible:outline-offset-[-2px]!"
        >
          <span aria-hidden="true" className="h-1 w-10 rounded-pill bg-passed" />
        </button>
        {header}
      </div>
      <div data-slot="sheet-body" className="flex min-h-0 flex-1 flex-col">
        {children}
      </div>
    </section>
  );
}

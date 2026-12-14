import { type MouseEvent, useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn.ts";
import { controlLabel } from "../../lib/control-label.tsx";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface SegmentedProps<T extends string> {
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly options: readonly SegmentedOption<T>[];
  readonly label?: string;
  readonly labelledBy?: string;
  /** On the glass of the time dock the track is a tint of the ink, since the raised fill would read as a hole. */
  readonly onGlass?: boolean;
  /** Called when the pointer reaches an option or the keyboard focuses it, before it is chosen, so its view can load. */
  readonly onOptionIntent?: (value: T) => void;
  readonly className?: string;
}

interface Span {
  readonly left: number;
  readonly width: number;
}

const INSET = 3;

export function thumbPlacement(
  track: Span,
  option: Span,
  inset: number,
): { x: number; width: number } | null {
  if (option.width <= 0) return null;
  return { x: option.left - track.left + inset, width: option.width - 2 * inset };
}

const OPTION = cn(
  "group/option relative isolate flex h-full min-w-fit flex-1 items-center justify-center whitespace-nowrap rounded-pill px-3 font-semibold text-[13px] text-ink-muted transition-colors",
  "before:absolute before:inset-[3px] before:-z-10 before:rounded-pill before:transition-colors",
  "hover:text-ink hover:not-has-checked:before:bg-ink/6 active:not-has-checked:before:bg-ink/10 has-checked:text-ink",
  "in-data-[thumb=off]:has-checked:before:bg-switch-thumb in-data-[thumb=off]:has-checked:before:shadow-thumb",
  "forced-colors:has-checked:underline forced-colors:has-checked:decoration-2 forced-colors:has-checked:underline-offset-4",
  "has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-(--gl-focus) has-focus-visible:outline-solid",
);

/**
 * A press on an option focuses its radio without scrolling it into view: in a sheet at its peek the browser would
 * otherwise scroll the content to bring the hidden radio in, and the row would jump under the finger.
 */
function focusQuietly(event: MouseEvent<HTMLLabelElement>): void {
  const radio = event.currentTarget.querySelector("input");
  if (!radio) return;
  event.preventDefault();
  radio.focus({ preventScroll: true });
}

const THUMB = cn(
  "pointer-events-none absolute top-[3px] bottom-[3px] left-0 -z-10 rounded-pill bg-switch-thumb shadow-thumb",
  "dark:shadow-[var(--gl-shadow-thumb),inset_0_0_0_1px_var(--gl-control-ring)]",
  "in-data-[thumb=off]:opacity-0 forced-colors:hidden",
  "in-data-[motion=on]:transition-[translate,width] in-data-[motion=on]:duration-(--gl-duration-switch) motion-reduce:transition-none",
);

/**
 * A choice of one as a pill track (DESIGN.md, polish rules of 2026-12-07): one thumb slides under the chosen option in 240 ms on
 * the design curve, a cut under reduced motion. It is a radio group, not tabs: the options have no panels, and native
 * radios bring the arrow keys. In a panel the track carries the control ring; on glass it is a tint of the ink.
 */
export function Segmented<T extends string>({
  value,
  onValueChange,
  options,
  label,
  labelledBy,
  onGlass = false,
  onOptionIntent,
  className,
}: SegmentedProps<T>) {
  const name = useId();
  const track = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; width: number } | null>(null);
  const [motion, setMotion] = useState(false);

  const place = useCallback(() => {
    const root = track.current;
    const chosen = root?.querySelector<HTMLElement>("[data-checked]");
    if (!root || !chosen) return;
    const outer = root.getBoundingClientRect();
    const inner = chosen.getBoundingClientRect();
    const next = thumbPlacement(
      { left: outer.left, width: outer.width },
      { left: inner.left, width: inner.width },
      INSET,
    );
    setThumb((current) =>
      next && current && current.x === next.x && current.width === next.width ? current : next,
    );
  }, []);

  useLayoutEffect(() => {
    place();
  });

  useLayoutEffect(() => {
    const root = track.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => place());
    observer.observe(root);
    return () => observer.disconnect();
  }, [place]);

  useLayoutEffect(() => {
    if (!thumb || motion) return;
    const frame = requestAnimationFrame(() => setMotion(true));
    return () => cancelAnimationFrame(frame);
  }, [thumb, motion]);

  return (
    <div
      ref={track}
      role="radiogroup"
      aria-label={label}
      aria-labelledby={labelledBy}
      data-slot="segmented"
      data-thumb={thumb ? "on" : "off"}
      data-motion={motion ? "on" : "off"}
      className={cn(
        "relative isolate flex h-target items-stretch rounded-pill",
        onGlass ? "bg-ink/8" : "control-ring bg-raised",
        className,
      )}
    >
      <span
        aria-hidden="true"
        data-slot="segmented-thumb"
        className={THUMB}
        style={thumb ? { translate: `${thumb.x}px 0`, width: `${thumb.width}px` } : undefined}
      />
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <label
            key={option.value}
            className={OPTION}
            data-checked={checked ? "" : undefined}
            onMouseDown={focusQuietly}
            onPointerEnter={onOptionIntent ? () => onOptionIntent(option.value) : undefined}
            onFocus={onOptionIntent ? () => onOptionIntent(option.value) : undefined}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={checked}
              onChange={() => onValueChange(option.value)}
              className="sr-only"
            />
            {controlLabel(option.label)}
          </label>
        );
      })}
    </div>
  );
}

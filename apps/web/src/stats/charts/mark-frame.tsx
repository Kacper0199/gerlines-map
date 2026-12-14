import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import { TIP_WIDTH, type Tip, tipLeft, tipText, useWidth } from "./frame.tsx";

export interface MarkBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const TIP_GAP = 8;

/**
 * The hover and keyboard layer of charts whose marks lie on a plane (calendar, week grid): the pointer finds the mark
 * under it, the four arrows walk between marks, and the readout shows in a tooltip and in a live region.
 */
export function MarkFrame({
  label,
  hint,
  first,
  boxOf,
  indexAt,
  step,
  tipAt,
  onPick,
  children,
}: {
  label: string;
  hint: string;
  /** The mark the first arrow key reads. */
  first: number;
  boxOf: (width: number, index: number) => MarkBox;
  indexAt: (width: number, x: number, y: number) => number | null;
  /** The mark an arrow key leads to, null to stay. */
  step: (index: number, key: string) => number | null;
  tipAt: (index: number) => Tip | null;
  onPick?: ((index: number) => void) | undefined;
  children: (state: { width: number; cursor: number | null }) => ReactNode;
}) {
  const hintId = useId();
  const holder = useRef<HTMLDivElement>(null);
  const width = useWidth(holder);
  const [cursor, setCursor] = useState<number | null>(null);
  const [byKeyboard, setByKeyboard] = useState(false);
  const under = (event: PointerEvent<HTMLDivElement>) => {
    const box = holder.current?.getBoundingClientRect();
    return box === undefined
      ? null
      : indexAt(width, event.clientX - box.left, event.clientY - box.top);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" && cursor !== null && onPick !== undefined) {
      event.preventDefault();
      onPick(cursor);
      return;
    }
    if (!event.key.startsWith("Arrow")) return;
    event.preventDefault();
    setByKeyboard(true);
    setCursor((held) => (held === null ? first : (step(held, event.key) ?? held)));
  };
  const tip = cursor === null ? null : tipAt(cursor);
  const box = cursor === null ? null : boxOf(width, cursor);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset cannot take the arrow-key readout of the marks
    <div
      ref={holder}
      role="group"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is the one stop for the arrow keys that read each mark
      tabIndex={0}
      aria-label={label}
      aria-describedby={hintId}
      data-slot="chart"
      className="focus-ring relative rounded-md"
      onPointerMove={(event) => {
        setByKeyboard(false);
        setCursor(under(event));
      }}
      onPointerLeave={() => setCursor(null)}
      onClick={() => {
        if (cursor !== null && onPick !== undefined) onPick(cursor);
      }}
      onKeyDown={onKeyDown}
      onBlur={() => setCursor(null)}
    >
      <span id={hintId} className="sr-only">
        {hint}
      </span>
      {children({ width, cursor })}
      {tip !== null && box !== null ? (
        <div
          data-slot="chart-tip"
          className="popup-surface pointer-events-none absolute z-10 flex flex-col gap-0.5 px-2.5 py-1.5"
          style={{
            left: tipLeft(box.x + box.width / 2, width),
            top: box.y + box.height + TIP_GAP,
            width: TIP_WIDTH,
          }}
        >
          <span className="type-label">{tip.title}</span>
          {tip.rows.map((row) => (
            <span key={row.label} className="type-caption flex justify-between gap-3">
              <span className="text-ink-muted">{row.label}</span>
              <span className="num text-ink">{row.value}</span>
            </span>
          ))}
        </div>
      ) : null}
      <span className="sr-only" aria-live="polite">
        {byKeyboard && tip !== null ? tipText(tip) : ""}
      </span>
    </div>
  );
}

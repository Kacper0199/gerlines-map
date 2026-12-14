import { cn } from "../lib/cn.ts";
import { WORDMARK } from "./wordmark.generated.ts";

const BLEED = 3;
/** Below this height the edge of the G is drawn wider, so that it stays about 1.5 px. */
const SMALL = 32;

export interface WordmarkProps {
  /** Accessible name; leave it out where the product name already stands beside the mark. */
  readonly label?: string | undefined;
  /** Height of the capitals in px; the width follows. */
  readonly height?: number | undefined;
  /** The letters alone, for places too narrow for the train. */
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
}

/** The GerLines logo: the colours follow the theme, LINES and the train take the text colour. */
export function Wordmark({ label, height = 20, compact = false, className }: WordmarkProps) {
  const width = compact ? WORDMARK.lettersWidth : WORDMARK.width;
  const box = { width: width + 2 * BLEED, height: 100 + 2 * BLEED };
  const scale = height / 100;
  return (
    <svg
      data-slot="wordmark"
      role={label === undefined ? undefined : "img"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      viewBox={`${-BLEED} ${-BLEED} ${box.width} ${box.height}`}
      width={box.width * scale}
      height={box.height * scale}
      fill="currentColor"
      className={cn("brand h-auto max-w-full shrink-0", className)}
    >
      <path className="brand-g-edge" d={WORDMARK.g} />
      <path className="brand-g" d={height < SMALL ? WORDMARK.gInnerSmall : WORDMARK.gInner} />
      <path className="brand-e" d={WORDMARK.e} />
      <path className="brand-r" d={WORDMARK.r} />
      <path d={WORDMARK.lines} />
      {compact ? null : (
        <path d={WORDMARK.cab} fillRule="evenodd" transform={`translate(${WORDMARK.cabX} 0)`} />
      )}
    </svg>
  );
}

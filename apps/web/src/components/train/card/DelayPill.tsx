import { cn, type DelayLabels, delayParts } from "@gerlines/ui";
import {
  MAJOR_FROM_MINUTES,
  MINOR_FROM_MINUTES,
  SEVERE_FROM_MINUTES,
} from "../../../modes/delay.ts";

export type PillClass = "ok" | "minor" | "major" | "severe";

/** The delay class of whole minutes, by the thresholds of the map's delay colours. */
export function pillClassOf(minutes: number): PillClass {
  if (minutes >= SEVERE_FROM_MINUTES) return "severe";
  if (minutes >= MAJOR_FROM_MINUTES) return "major";
  if (minutes >= MINOR_FROM_MINUTES) return "minor";
  return "ok";
}

/**
 * The stop's delay says again what the pill of the card head says, at the stop the head names: the struck planned time
 * beside the expected one is enough there. A head without realtime, with stale data, cancelled, or naming the delay now
 * or at another stop leaves the stop its own pill.
 */
export function repeatsHeadDelay(
  head: {
    readonly realtime: boolean;
    readonly stale: boolean;
    readonly cancelled: boolean;
    readonly delayMinutes: number | null;
    readonly delayStop: string | null;
  },
  stop: { readonly name: string; readonly minutes: number },
): boolean {
  return (
    head.realtime &&
    !head.stale &&
    !head.cancelled &&
    head.delayStop === stop.name &&
    head.delayMinutes === stop.minutes
  );
}

const CLASS_STYLE: Readonly<Record<PillClass, string>> = {
  ok: "bg-delay-ok-fill text-delay-ok-text",
  minor: "bg-delay-minor-fill text-delay-minor-text",
  major: "bg-delay-major-fill text-delay-major-text",
  severe: "bg-delay-severe-fill text-on-delay-severe",
};

const SIZE_STYLE = {
  head: "h-8 gap-2 px-3 text-[15px]",
  row: "h-6 gap-1.5 px-2 text-[13px]",
} as const;

/**
 * A delay as a pill in the colour of its class, with a dot and the number, so the class never rests on colour alone.
 * A delay that is not known is no pill: the words No data, muted.
 */
export function DelayPill({
  minutes,
  labels,
  size = "head",
  muted = false,
  className,
}: {
  minutes: number | null;
  labels: DelayLabels;
  size?: keyof typeof SIZE_STYLE;
  /** A train without realtime keeps the neutral tone whatever the number. */
  muted?: boolean;
  className?: string;
}) {
  const { value, unit, numeric } = delayParts(minutes, labels);
  if (minutes === null || muted) {
    return (
      <span
        data-slot="delay-pill"
        data-class="none"
        className={cn(
          size === "row"
            ? "font-semibold text-[13px] text-ink-muted"
            : "type-body-strong text-ink-muted",
          className,
        )}
      >
        <span className={numeric ? "num" : undefined}>{value}</span>
        {unit ? ` ${unit}` : null}
      </span>
    );
  }
  const delayClass = pillClassOf(minutes);
  return (
    <span
      data-slot="delay-pill"
      data-class={delayClass}
      className={cn(
        "inline-flex shrink-0 items-center rounded-pill font-semibold whitespace-nowrap",
        SIZE_STYLE[size],
        CLASS_STYLE[delayClass],
        className,
      )}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      <span>
        <span className={numeric ? "num" : undefined}>{value}</span>
        {unit ? ` ${unit}` : null}
      </span>
    </span>
  );
}

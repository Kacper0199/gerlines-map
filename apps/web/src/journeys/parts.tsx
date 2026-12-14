import type { Locale } from "@gerlines/i18n";
import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { useLocale } from "@gerlines/i18n/react";
import type { Journey, TransitLeg } from "@gerlines/schema/journeys";
import { cn, delayChipText, TimePair } from "@gerlines/ui";
import { Fragment } from "react";
import { delayClassOf } from "../modes/delay.ts";
import { formatDay, formatShare, type JourneysCopy } from "./format.ts";
import { journeyReliability, type ReliabilityEntry } from "./journey-view.ts";
import { useLegTitles } from "./LegBar.tsx";
import { usePlannerStore } from "./planner-store.ts";

export type Clock = (ms: number) => string;

export function Time({
  time,
  scheduled,
  clock,
  label,
  className,
}: {
  time: string;
  scheduled: string | null;
  clock: Clock;
  label?: string;
  className?: string;
}) {
  return (
    <span className="flex">
      {label ? <span className="sr-only">{label}</span> : null}
      <TimePair
        predicted={clock(Date.parse(time))}
        scheduled={scheduled ? clock(Date.parse(scheduled)) : undefined}
        className={cn("items-start", className)}
      />
    </span>
  );
}

/** Numbers in the mono face, words in the text face (DESIGN.md delay slot rule). */
export function MixedText({ text, className }: { text: string; className?: string }) {
  return (
    <span className={className}>
      {text.split(/(\d+(?:[.,\u00a0\u202f]\d{3})*)/).map((part, index) =>
        /^\d/.test(part) ? (
          <span key={index} className="num">
            {part}
          </span>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </span>
  );
}

const DELAY_PILL = {
  ok: "bg-delay-ok-fill text-delay-ok-text",
  minor: "bg-delay-minor-fill text-delay-minor-text",
  major: "bg-delay-major-fill text-delay-major-text",
  severe: "bg-delay-severe-fill text-on-delay-severe",
} as const;

/** A delay in whole minutes as colour, dot and number (DESIGN.md, Colors); nothing within the minute. */
export function DelayPill({ minutes, label }: { minutes: number | null; label: string }) {
  const text = delayChipText(minutes);
  if (minutes === null || text === null) return null;
  const level = delayClassOf({ delay: minutes * 60, realtime: true, foreign: false });
  if (level === "none" || level === "foreign") return null;
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-pill px-2 font-semibold text-[13px] leading-none",
        DELAY_PILL[level],
      )}
    >
      <span className="sr-only">{label}</span>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      <span className="num">{text}</span>
    </span>
  );
}

/** The punctuality hint as lines: the rating or why there is none, then what it leaves out. */
function reliabilityLines(
  legs: Pick<Journey, "legs">,
  entries: ReadonlyMap<string, ReliabilityEntry>,
  copy: JourneysCopy,
  locale: Locale,
  nameOf: (leg: TransitLeg) => string,
): string[] {
  const hint = journeyReliability(legs, entries);
  if (hint.kind === "loading") return [copy.reliability.loading];
  if (hint.kind === "missing") return [copy.reliability.missing[hint.reason]];
  const partial = hint.missing > 0 ? [copy.reliability.partial(hint.missing)] : [];
  if (hint.kind === "thin") {
    const thin = copy.reliability.thin(hint.runs);
    return [hint.leg ? `${nameOf(hint.leg)}, ${thin}` : thin, ...partial];
  }
  const share = formatShare(locale, hint.share);
  const day = hint.firstDay === null ? null : formatDay(locale, hint.firstDay);
  const head = hint.weakest
    ? copy.reliability.train(nameOf(hint.weakest), share, day)
    : copy.reliability.share(share, day);
  const unrated = hint.unrated > 0 ? [copy.reliability.unrated(hint.unrated)] : [];
  return [`${head}, ${copy.reliability.runs(hint.runs)}`, ...unrated, ...partial];
}

/**
 * The punctuality of a journey's least punctual train, or of one train alone. `quiet` leaves out that there is none,
 * for a row whose details say it train by train.
 */
export function ReliabilityLine({
  legs,
  quiet = false,
}: {
  legs: Pick<Journey, "legs">;
  quiet?: boolean;
}) {
  const copy = useJourneysCopy();
  const locale = useLocale();
  const titles = useLegTitles();
  const entries = usePlannerStore((state) => state.reliability);
  const lines = reliabilityLines(legs, entries, copy.journeys, locale, (leg) => titles(leg).title);
  if (quiet && lines.length === 1 && journeyReliability(legs, entries).kind === "missing") {
    return null;
  }
  return (
    <span data-slot="journey-reliability" className="flex flex-col">
      {lines.map((line) => (
        <span key={line} className="type-caption wrap-break-word text-ink-muted">
          {line}
        </span>
      ))}
    </span>
  );
}

export function trackLabel(
  copy: ReturnType<typeof useJourneysCopy>,
  track: string | null,
  scheduledTrack: string | null,
): string | null {
  if (!track) return null;
  return track !== scheduledTrack && scheduledTrack
    ? copy.card.platformChanged(track, scheduledTrack)
    : copy.journeys.platform(track);
}

/** The platform as a chip; a changed one on the 3 to 5 tint with the planned one struck under it. */
export function PlatformChip({
  track,
  scheduledTrack,
}: {
  track: string | null;
  scheduledTrack: string | null;
}) {
  const copy = useJourneysCopy();
  const label = trackLabel(copy, track, scheduledTrack);
  if (label === null) return null;
  const changed = scheduledTrack !== null && track !== scheduledTrack;
  return (
    <span data-slot="platform" className="inline-flex shrink-0 flex-col items-end gap-0.5">
      <span className="sr-only">{label}</span>
      <span
        aria-hidden="true"
        className={cn(
          "num inline-flex h-6 items-center whitespace-nowrap rounded-md px-2 font-semibold text-[13px] leading-none",
          changed ? "bg-delay-minor-fill text-delay-minor-text" : "bg-raised text-ink",
        )}
      >
        {track}
      </span>
      {changed ? (
        <s aria-hidden="true" className="num text-[12px] text-ink-muted leading-none">
          {scheduledTrack}
        </s>
      ) : null}
    </span>
  );
}

export function walkMinutes(seconds: number): number {
  return Math.max(1, Math.round(seconds / 60));
}

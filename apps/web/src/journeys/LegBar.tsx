import { useJourneysCopy } from "@gerlines/i18n/journeys";
import type { Journey, JourneyLeg, TransitLeg } from "@gerlines/schema/journeys";
import { cn } from "@gerlines/ui";
import { useShownTime } from "../layers/shown-time.ts";
import { categoryKeyOf } from "../search/result-view.ts";
import { useAppStore } from "../state/store.ts";
import { type BarScale, barSegments } from "./bar-scale.ts";
import { legName } from "./journey-view.ts";
import { legPaint } from "./leg-colour.ts";
import { MixedText } from "./parts.tsx";

const MINUTE_MS = 60_000;
/** The width of a list bar in the narrowest panel, and of its label, to tell whether a name fits its segment. */
const LIST_BAR_PX = 300;
const LABEL_PADDING_PX = 10;
const LABEL_CHAR_PX = 7.6;

export function legKey(leg: JourneyLeg): string {
  return `${leg.kind}|${leg.departure}|${leg.from.stopId ?? leg.from.name}`;
}

export function useLegTitles(): (leg: TransitLeg) => { title: string; detail: string | null } {
  const copy = useJourneysCopy();
  return (leg) => legName(leg, copy.journeys, copy.categories[categoryKeyOf(leg.category)].badge);
}

/** What a bar or a badge says: the line as printed on boards (RE54, S1), else the whole title (ICE 1103). */
export function useShortNames(): (leg: TransitLeg) => string {
  const titles = useLegTitles();
  return (leg) => (leg.line && /\p{L}/u.test(leg.line) ? leg.line : titles(leg).title);
}

function fits(name: string, share: number): boolean {
  return share * LIST_BAR_PX >= name.length * LABEL_CHAR_PX + LABEL_PADDING_PX;
}

/** Whether every train of a journey can be named inside its segment of the list bar. */
export function useBarNamesAll(): (journey: Journey, scale: BarScale) => boolean {
  const short = useShortNames();
  return (journey, scale) =>
    barSegments(journey, scale).every(
      ({ leg, width }) => leg.kind === "walk" || fits(short(leg), width),
    );
}

const SEGMENT =
  "flex items-center justify-center overflow-hidden whitespace-nowrap rounded-[6px] border-2 font-semibold text-[12px] leading-none";

/** The line of a train in its category colour, as boards print it. */
export function LineBadge({ leg }: { leg: TransitLeg }) {
  const theme = useAppStore((state) => state.theme);
  const short = useShortNames();
  return (
    <span
      data-slot="line-badge"
      className={cn(SEGMENT, "h-6 shrink-0 px-1.5", leg.cancelled && "line-through opacity-60")}
      style={legPaint(leg.category, theme)}
    >
      <MixedText text={short(leg)} />
    </span>
  );
}

/**
 * The trains of a journey on the scale its list shares: each at its time and as long as it runs, the changes between
 * them dotted. The bar is a picture of what the row says in text, so it is hidden from screen readers.
 */
export function ListLegBar({ journey, scale }: { journey: Journey; scale: BarScale }) {
  const theme = useAppStore((state) => state.theme);
  const short = useShortNames();
  const shown = useShownTime(MINUTE_MS);
  const segments = barSegments(journey, scale);
  const start = segments[0]?.start ?? 0;
  const last = segments.at(-1);
  const end = last ? last.start + last.width : 0;
  const now = shown === null ? -1 : (shown - scale.startMs) / scale.spanMs;
  const percent = (share: number) => `${share * 100}%`;
  return (
    <span aria-hidden="true" data-slot="leg-bar" className="relative block h-6 w-full">
      {scale.ticks.map((tick) => (
        <span
          key={tick.ms}
          className="absolute inset-y-0.5 w-px bg-hairline"
          style={{ left: percent(tick.at) }}
        />
      ))}
      <span
        className="absolute top-1/2 h-0 border-ink-muted border-t-2 border-dotted"
        style={{ left: percent(start), width: percent(end - start) }}
      />
      {segments.map(({ leg, start: left, width }) =>
        leg.kind === "walk" ? null : (
          <span
            key={legKey(leg)}
            className={cn(
              SEGMENT,
              "absolute inset-y-0 min-w-1.5",
              leg.category === "night" && "bg-surface!",
              leg.cancelled && "opacity-50",
            )}
            style={{
              left: percent(left),
              width: percent(width),
              ...legPaint(leg.category, theme),
            }}
          >
            {fits(short(leg), width) ? <MixedText text={short(leg)} /> : null}
          </span>
        ),
      )}
      {scale.kind === "clock" && now > 0 && now < 1 ? (
        <span
          data-slot="bar-now"
          className="absolute -inset-y-1 w-0.5 rounded-full bg-live"
          style={{ left: percent(now) }}
        />
      ) : null}
    </span>
  );
}

/** The bar over the details: trains as wide as they run but never too narrow for their line, changes dotted between. */
export function DetailLegBar({ journey }: { journey: Journey }) {
  const theme = useAppStore((state) => state.theme);
  const short = useShortNames();
  const trains = journey.legs.filter((leg): leg is TransitLeg => leg.kind === "transit");
  return (
    <div aria-hidden="true" data-slot="detail-leg-bar" className="flex h-7 items-center">
      {trains.map((leg, index) => (
        <span
          key={legKey(leg)}
          className="flex h-full min-w-fit items-center"
          style={{ flexGrow: Math.max(1, Math.round(leg.durationS / 60)), flexBasis: 0 }}
        >
          {index > 0 ? (
            <span className="w-3 shrink-0 border-ink-muted border-t-2 border-dotted" />
          ) : null}
          <span
            className={cn(SEGMENT, "h-full flex-1 px-1", leg.cancelled && "opacity-50")}
            style={legPaint(leg.category, theme)}
          >
            <MixedText text={short(leg)} />
          </span>
        </span>
      ))}
    </div>
  );
}

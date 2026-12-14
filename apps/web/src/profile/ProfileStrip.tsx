import { useProfileCopy } from "@gerlines/i18n/profile";
import { useTrainCardCopy } from "@gerlines/i18n/train-card";
import { cn } from "@gerlines/ui";
import type { ThemeName } from "../theme/tokens.ts";
import { minutesText } from "./format.ts";
import type { ProfileLeg, Quantile } from "./model.ts";
import { MISSING_COLOUR, profileColour } from "./scale.ts";
import { allTrainsOnly, profileStrip, type StripBar } from "./strip.ts";

const MINUS = "\u2212";
const NEUTRAL = "var(--gl-ink-muted)";

function colours(bar: Extract<StripBar, { status: "known" }>, measure: Quantile, theme: ThemeName) {
  if (bar.basis === "all") return { up: NEUTRAL, down: NEUTRAL };
  if (measure === "shares") return { up: profileColour(2, theme), down: profileColour(-2, theme) };
  const tone = profileColour(bar.gain, theme);
  return { up: tone, down: tone };
}

function Bar({ bar, measure, theme }: { bar: StripBar; measure: Quantile; theme: ThemeName }) {
  if (bar.status === "missing") {
    return (
      <span
        data-bar="missing"
        className="absolute inset-x-px top-1/2 -translate-y-1/2 border-t-2 border-dashed"
        style={{ borderColor: MISSING_COLOUR[theme] }}
      />
    );
  }
  const tone = colours(bar, measure, theme);
  const opacity = bar.basis === "all" ? 0.55 : 1;
  const even = bar.up === 0 && bar.down === 0;
  return (
    <>
      {bar.up > 0 || even ? (
        <span
          data-bar="up"
          data-basis={bar.basis}
          className="absolute inset-x-px rounded-t-[2px]"
          style={{
            backgroundColor: tone.up,
            opacity,
            height: `max(2px, ${bar.up * 50}%)`,
            bottom: "50%",
          }}
        />
      ) : null}
      {bar.down > 0 ? (
        <span
          data-bar="down"
          data-basis={bar.basis}
          className="absolute inset-x-px rounded-b-[2px]"
          style={{ backgroundColor: tone.down, opacity, height: `${bar.down * 50}%`, top: "50%" }}
        />
      ) : null}
    </>
  );
}

/** One end of the axis named in its own lane over or under the plot, so it never covers a bar. */
function AxisEnd({ text }: { text: string }) {
  return (
    <span data-slot="profile-axis-end" className="type-caption col-start-2 truncate text-ink-muted">
      {text}
    </span>
  );
}

/**
 * Where this train typically loses time and where it makes time up, as one bar per section from the first stop to the
 * last: up is time lost, down is time made up, the colour is the difference to all trains (the legend below). The
 * section the train is on carries the selection mark, and the sections behind it are muted. The picture is for the
 * eye; the two sentences under it and the list of sections say the same in words.
 */
export function ProfileStrip({
  legs,
  quantile,
  theme,
  current,
  unit,
  locale,
}: {
  legs: readonly ProfileLeg[];
  quantile: Quantile;
  theme: ThemeName;
  /** The section the train is on or about to enter, null when it is not under way. */
  current: number | null;
  unit: string;
  locale: string;
}) {
  const card = useTrainCardCopy();
  const { profile } = useProfileCopy();
  const strip = profileStrip(legs, quantile);
  const title = allTrainsOnly(strip)
    ? { shares: card.depthAllShares, minutes: card.depthAllMinutes }[quantile]
    : { shares: profile.stripShares, minutes: card.stripTitle }[quantile];
  const full =
    quantile === "shares"
      ? new Intl.NumberFormat(locale, { style: "percent" }).format(strip.shareCeiling)
      : String(strip.scaleMinutes);
  const first = legs[0];
  const last = legs[legs.length - 1];
  if (!first || !last) return null;
  const ownBars = strip.bars.some((bar) => bar.status === "known" && bar.basis === "train");
  const legOf = (index: number) => legs.find((leg) => leg.index === index);
  const worst = strip.worst ? legOf(strip.worst.leg) : undefined;
  const best = strip.best ? legOf(strip.best.leg) : undefined;
  return (
    <figure data-slot="profile-strip" className="flex flex-col gap-1.5" aria-label={title}>
      <figcaption className="type-label">{title}</figcaption>
      <div aria-hidden="true" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        <AxisEnd text={profile.axis.up} />
        <div className="num type-data-small flex flex-col justify-between text-right text-ink-muted">
          <span>{quantile === "shares" ? full : `+${full}`}</span>
          <span>0</span>
          <span>{quantile === "shares" ? full : `${MINUS}${full}`}</span>
        </div>
        <div className="relative flex h-[76px]">
          <span className="absolute inset-x-0 top-1/2 h-px bg-hairline" />
          {strip.bars.map((bar) => (
            <span
              key={bar.leg}
              data-leg={bar.leg}
              data-current={bar.leg === current || undefined}
              className={cn(
                "relative min-w-0 flex-1",
                current !== null && bar.leg < current && "opacity-45",
              )}
            >
              <Bar bar={bar} measure={quantile} theme={theme} />
              {bar.leg === current ? (
                <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-selection-text" />
              ) : null}
            </span>
          ))}
        </div>
        <AxisEnd text={profile.axis.down} />
      </div>
      <div className="type-caption flex justify-between gap-3 pl-6 text-ink-muted">
        <span className="min-w-0 truncate">{first.from}</span>
        <span className="min-w-0 truncate text-right">{last.to}</span>
      </div>
      {worst && strip.worst ? (
        <p className="type-caption text-ink">
          {card.stripWorst(
            worst.from,
            worst.to,
            minutesText(strip.worst.minutes * 60, locale, unit),
          )}
        </p>
      ) : null}
      {best && strip.best ? (
        <p className="type-caption text-ink">
          {card.stripBest(best.from, best.to, minutesText(-strip.best.minutes * 60, locale, unit))}
        </p>
      ) : null}
      {worst || best || !ownBars ? null : (
        <p className="type-caption text-ink-muted">{card.stripEven}</p>
      )}
    </figure>
  );
}

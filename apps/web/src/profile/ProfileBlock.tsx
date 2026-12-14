import { LOCALE_TAGS } from "@gerlines/i18n";
import { useProfileCopy } from "@gerlines/i18n/profile";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { useTrainCardCopy } from "@gerlines/i18n/train-card";
import type { StatsTrainSegments } from "@gerlines/schema/stats";
import { STATS_SEGMENT_MIN_RUNS } from "@gerlines/schema/stats";
import { Button, InfoTip, Notice, ToggleGroup, ToggleGroupItem } from "@gerlines/ui";
import { ProfileIcon } from "@gerlines/ui/icons";
import { useAppStore } from "../state/store.ts";
import { useCooldown } from "../stats/use-cooldown.ts";
import type { ProfileLeg } from "./model.ts";
import { ProfileLegend } from "./ProfileLegend.tsx";
import { ProfileLegList } from "./ProfileLegList.tsx";
import { ProfileStrip } from "./ProfileStrip.tsx";
import { allTrainsOnly, profileStrip } from "./strip.ts";
import type { ProfileCardSubject } from "./subject.ts";
import { useProfileLegs } from "./use-profile-legs.ts";
import { useProfileRange } from "./use-profile-range.ts";

function Groups({ data }: { data: StatsTrainSegments }) {
  const { profile, categories } = useProfileCopy();
  const shown = data.groups.find((group) => group.shown);
  const others = data.groups.filter((group) => !group.shown).length;
  const badge = shown?.category
    ? ((categories as Record<string, { badge: string } | undefined>)[shown.category]?.badge ??
      shown.category)
    : "";
  return (
    <>
      {shown ? (
        <span>
          {profile
            .group(badge, shown.operator?.name ?? "", profile.runs(shown.runs))
            .replace(/ {2,}/g, " ")}
        </span>
      ) : null}
      {others > 0 ? <span>{profile.others(others)}</span> : null}
    </>
  );
}

/**
 * Where this train has too few runs, the strip shows all trains in neutral: one line says so. When no section has runs
 * enough, the line only counts them, as the strip's own label then says all trains are shown.
 */
function useFallbackText(legs: readonly ProfileLeg[]): string | null {
  const { profile } = useProfileCopy();
  const card = useTrainCardCopy();
  const quantile = useAppStore((state) => state.profileQuantile);
  const strip = profileStrip(legs, quantile);
  const { fallback } = strip;
  if (fallback === null) return null;
  const runs = profile.runs(fallback.trainRuns);
  const min = String(STATS_SEGMENT_MIN_RUNS);
  return allTrainsOnly(strip) ? card.depthTooFew(runs, min) : profile.fallback(runs, min);
}

/** Where the map shows the profile, its colour scale and the curtain sit behind the info tip of that line. */
function OnMap({ curtain }: { curtain: boolean }) {
  const copy = useProfileCopy();
  const card = useTrainCardCopy();
  const theme = useAppStore((state) => state.theme);
  return (
    <p data-slot="profile-on-map" className="type-caption flex items-center gap-1 text-ink-muted">
      {card.profileOnMap}
      <InfoTip label={card.depthMapInfo} align="start" className="-my-1">
        <ProfileLegend
          copy={copy.profile}
          theme={theme}
          unit={copy.delay.minutes}
          curtain={curtain}
        />
      </InfoTip>
    </p>
  );
}

/** One line over the strip, the period or why all trains are shown; the group, the ids and the method behind info. */
function ProfileHead({
  period,
  fallback,
  data,
  otherIds,
}: {
  period: string;
  fallback: string | null;
  data: StatsTrainSegments | null;
  otherIds: number;
}) {
  const { profile } = useProfileCopy();
  return (
    <div className="flex items-start gap-1">
      {fallback === null ? (
        <p className="type-caption pt-1 text-ink-muted">{period}</p>
      ) : (
        <p data-slot="profile-fallback" className="type-caption pt-1 text-ink">
          {fallback}
        </p>
      )}
      <InfoTip label={profile.infoLabel}>
        <span className="flex flex-col gap-1.5">
          {fallback === null ? null : <span>{period}</span>}
          {data === null ? null : <Groups data={data} />}
          {otherIds > 0 ? <span>{profile.idsDiffer(otherIds)}</span> : null}
          <span>{profile.note}</span>
        </span>
      </InfoTip>
    </div>
  );
}

/** The strip, where the map shows it, and the list of every leg. */
function Figures({
  legs,
  placed,
  current,
}: {
  legs: readonly ProfileLeg[];
  placed: boolean;
  current: number | null;
}) {
  const copy = useProfileCopy();
  const locale = LOCALE_TAGS[useLocale()];
  const theme = useAppStore((state) => state.theme);
  const quantile = useAppStore((state) => state.profileQuantile);
  return (
    <>
      {placed ? null : <p className="type-caption text-ink-muted">{copy.profile.notPlaced}</p>}
      <ProfileStrip
        legs={legs}
        quantile={quantile}
        theme={theme}
        current={current}
        unit={copy.delay.minutes}
        locale={locale}
      />
      {placed ? <OnMap curtain /> : null}
      <ProfileLegList
        legs={legs}
        copy={copy.profile}
        unit={copy.delay.minutes}
        locale={locale}
        theme={theme}
      />
    </>
  );
}

function Body({ subject, current }: { subject: ProfileCardSubject; current: number | null }) {
  const { profile } = useProfileCopy();
  const view = useAppStore((state) => state.profileView);
  const routeStops = useAppStore((state) => state.routeStops);
  const retry = useAppStore((state) => state.retryProfile);
  const range = useProfileRange();
  const { day } = useFormatters();
  const built = useProfileLegs(subject, view.state === "ready" ? view.data : null, routeStops);
  const fallback = useFallbackText(built?.legs ?? []);
  const waiting = useCooldown(view.state === "failed" ? view.retryAfterS : undefined, view);
  if (view.state === "idle" || view.state === "loading") {
    return (
      <p className="type-caption text-ink-muted" aria-live="polite">
        {profile.loading}
      </p>
    );
  }
  if (view.state === "failed") {
    return (
      <Notice
        tone="error"
        role="alert"
        action={
          <Button variant="quiet" disabled={waiting > 0} onClick={retry}>
            {waiting > 0 ? profile.retryIn(waiting) : profile.retry}
          </Button>
        }
      >
        {profile.error}
      </Notice>
    );
  }
  if (built === null) return null;
  const empty = view.data.segments.length === 0;
  const from = day(Date.parse(`${range.from}T12:00:00Z`));
  const to = day(Date.parse(`${range.to}T12:00:00Z`));
  const period = profile.period(from, to);
  return (
    <>
      <ProfileHead
        period={period}
        fallback={empty ? null : fallback}
        data={empty ? null : view.data}
        otherIds={built.sameNameOtherIds}
      />
      {empty ? <p className="type-body">{profile.empty}</p> : null}
      {empty ? null : <Figures legs={built.legs} placed={built.placed} current={current} />}
    </>
  );
}

/**
 * The segment profile of the card's train (R-09): a switch that draws its route in the colour of each leg's
 * delay gain against all trains and, in a tilted view, the curtain over it, with the legend and the figures
 * of every leg. The block shows what the profile controller fetched; nothing is asked of the API until the
 * switch is on.
 */
export default function ProfileBlock({ subject }: { subject: ProfileCardSubject }) {
  const { profile } = useProfileCopy();
  const on = useAppStore((state) => state.profileOn);
  const setOn = useAppStore((state) => state.setProfileOn);
  return (
    <section aria-label={profile.title} className="flex flex-col gap-2 border-t px-4 pt-3 pb-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="type-label text-ink-muted">{profile.title}</h3>
        <Button
          variant={on ? "selection" : "secondary"}
          aria-pressed={on}
          onClick={() => setOn(!on)}
        >
          <ProfileIcon aria-hidden="true" />
          {on ? profile.close : profile.open}
        </Button>
      </div>
      {on ? <ProfileContent subject={subject} /> : null}
    </section>
  );
}

/** The measure switch and the answer of the profile that is on: the period, the legend and every leg. */
export function ProfileContent({
  subject,
  current = null,
}: {
  subject: ProfileCardSubject;
  /** The section the train is on, as an index into the subject's stops; null when it is not under way. */
  current?: number | null;
}) {
  const { profile } = useProfileCopy();
  const quantile = useAppStore((state) => state.profileQuantile);
  const setQuantile = useAppStore((state) => state.setProfileQuantile);
  return (
    <>
      <ToggleGroup
        aria-label={profile.measure.label}
        value={[quantile]}
        onValueChange={(value) => {
          if (value[0] === "shares" || value[0] === "minutes") setQuantile(value[0]);
        }}
        className="w-full shadow-none"
      >
        <ToggleGroupItem value="shares" className="h-target flex-1">
          {profile.measure.shares}
        </ToggleGroupItem>
        <ToggleGroupItem value="minutes" className="h-target flex-1">
          {profile.measure.minutes}
        </ToggleGroupItem>
      </ToggleGroup>
      <Body subject={subject} current={current} />
    </>
  );
}

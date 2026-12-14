import { useCopy, useFormatters } from "@gerlines/i18n/react";
import { useTrainCardCopy } from "@gerlines/i18n/train-card";
import { type SectionFastest, sectionFastestUrl } from "@gerlines/schema/section-speed";
import { SpeedIcon } from "@gerlines/ui/icons";
import { SourceNote } from "../../../board/SourceNote.tsx";
import { useShownTime } from "../../../layers/shown-time.ts";
import { useTimedAnswer } from "../../../layers/use-timed-answer.ts";
import { liveKeyOf } from "../../../live/train-ids.ts";
import { useAppStore } from "../../../state/store.ts";
import { standsAtStation, type TrainCardModel } from "../model.ts";
import { shownSpeedKmh, speedBasis, stillText } from "../SpeedRow.tsx";
import { DepthRow } from "./Depth.tsx";
import { sectionMetres, sectionSpeed } from "./section-speed.ts";

/** The recorded speeds hold for a quarter hour of the shown clock, as long as the API keeps them. */
const SECTION_STEP_MS = 15 * 60_000;

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="type-body min-w-0 text-ink-muted">{label}</dt>
      <dd className="num type-data shrink-0">{value}</dd>
    </div>
  );
}

function useSection(model: TrainCardModel, section: number | null) {
  const atMs = useShownTime(SECTION_STEP_MS);
  const selection = useAppStore((state) => state.routeStops);
  const from = section === null ? undefined : model.profile?.stops[section];
  const to = section === null ? undefined : model.profile?.stops[section + 1];
  const metres =
    section === null || model.profile === null
      ? null
      : sectionMetres(model.profile, selection, section);
  const url =
    from && to && metres !== null && atMs !== null
      ? sectionFastestUrl(from.stopPlaceId, to.stopPlaceId, new Date(atMs).toISOString())
      : null;
  const { answer } = useTimedAnswer<SectionFastest>(url, ["from", "to", "days"]);
  const own = answer !== null && answer.from === from?.stopPlaceId && answer.to === to?.stopPlaceId;
  return own && from && to && metres !== null ? { answer, from, to, metres } : null;
}

/**
 * How fast the train runs now on the map's motion plan, and the fastest run recorded on the section it is on: an
 * average from stop to stop of the recorded days, said as observed and never as a limit.
 */
function Section({ model, section }: { model: TrainCardModel; section: number | null }) {
  const card = useTrainCardCopy();
  const { speed } = useFormatters();
  const found = useSection(model, section);
  if (found === null) return null;
  const { answer, from, to, metres } = found;
  const fastest = sectionSpeed(answer, metres);
  if (fastest.kind !== "known") {
    return (
      <p data-slot="section-speed" data-kind={fastest.kind} className="type-caption text-ink-muted">
        {fastest.kind === "few" ? card.speedFew : card.speedShort}
      </p>
    );
  }
  return (
    <div data-slot="section-speed" data-kind="known" className="flex flex-col gap-1.5">
      <dl className="m-0">
        <Figure label={card.speedFastest} value={card.speedAtLeast(speed(fastest.atLeastKmh))} />
      </dl>
      <p className="type-caption text-ink-muted">
        {card.speedObserved({
          from: from.name,
          to: to.name,
          times: answer.reachedBy,
          runs: answer.runs,
          days: answer.days.observed,
        })}
      </p>
      <SourceNote
        sources={(answer.sources ?? [])
          .filter(({ role }) => role === "observations")
          .map(({ id, attribution, link, licence }) => ({
            key: id,
            text: attribution,
            link,
            licence: licence.id,
          }))}
      />
    </div>
  );
}

export function SpeedDepthRow({
  model,
  section,
}: {
  model: TrainCardModel;
  section: number | null;
}) {
  const copy = useCopy();
  const card = useTrainCardCopy();
  const { speed } = useFormatters();
  const info = useAppStore((state) => state.liveSelection);
  const selectedKey = useAppStore((state) => liveKeyOf(state.selectedId));
  if (info === null || selectedKey === null || info.key !== selectedKey) return null;
  if (info.speedMps === null || !Number.isFinite(info.speedMps)) return null;
  const kmh = shownSpeedKmh(info.speedMps);
  const now = kmh === 0 ? stillText(copy.speed, standsAtStation(model.position)) : speed(kmh);
  return (
    <DepthRow
      id="speed"
      icon={SpeedIcon}
      title={card.speed}
      summary={kmh === 0 ? now : <span className="num text-ink">{now}</span>}
    >
      <div className="flex flex-col gap-2">
        <dl className="m-0">
          <Figure label={card.speedNow} value={now} />
        </dl>
        <p className="type-caption text-ink-muted">
          {copy.speed.label}. {speedBasis(copy.speed, info.realtime, false)}
        </p>
        <Section model={model} section={section} />
      </div>
    </DepthRow>
  );
}

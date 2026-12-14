import { useCopy, useLocale } from "@gerlines/i18n/react";
import { useTrainCardCopy } from "@gerlines/i18n/train-card";

import { ForecastIcon, ProfileIcon, TrainIcon } from "@gerlines/ui/icons";
import { lazy, Suspense, useMemo } from "react";
import type { ProfileCardSubject } from "../../../profile/subject.ts";
import { useAppStore } from "../../../state/store.ts";
import { ForecastBlock } from "../forecast/ForecastBlock.tsx";
import { forecastMinutesText } from "../forecast/forecast-minutes.ts";
import { NextStopForecast } from "../forecast/NextStopForecast.tsx";
import { nextStopForecast } from "../forecast/next-stop.ts";
import type { TrainCardModel } from "../model.ts";
import { DepthGroup, DepthRow } from "./Depth.tsx";
import { NoticesRow } from "./NoticesRow.tsx";
import { SpeedDepthRow } from "./SpeedDepthRow.tsx";
import { seriesLabel, VehicleBlock } from "./VehicleBlock.tsx";
import { vehicleFactParts } from "./vehicle-labels.ts";

const ProfileContent = lazy(() =>
  import("../../../profile/ProfileBlock.tsx").then((module) => ({
    default: module.ProfileContent,
  })),
);

const VehicleStage = lazy(() => import("../stage/VehicleStage.tsx"));

function VehicleRow({ model }: { model: TrainCardModel }) {
  const train = useCopy().train;
  const locale = useLocale();
  const { vehicle } = model;
  const named = vehicle !== null && vehicle.layer !== "L4";
  const summary = named
    ? [seriesLabel(vehicle, locale), ...vehicleFactParts(vehicle, locale)].join(", ")
    : vehicle === null
      ? model.vehiclePending
        ? train.vehicleLoading
        : train.vehicleMissing
      : undefined;
  return (
    <DepthRow id="vehicle" icon={TrainIcon} title={train.vehicle} summary={summary}>
      <VehicleBlock
        vehicle={vehicle}
        pending={model.vehiclePending}
        photo={model.photo}
        wide
        operator={model.stage?.typical === false ? model.operator : null}
        stage={
          model.stage !== null ? (
            <Suspense fallback={<div className="aspect-[9/4] rounded-xl bg-raised" />}>
              <VehicleStage vehicle={vehicle} subject={model.stage} />
            </Suspense>
          ) : null
        }
      />
    </DepthRow>
  );
}

/**
 * The forecast of a train under way with realtime data: the next stop first (its range, or that it has none, and the
 * chances in the state collecting), then the stops after it where the forecast covers them. The summary is the
 * typical delay at the next stop, or that there is no range yet.
 */
function ForecastRow({ model }: { model: TrainCardModel }) {
  const copy = useCopy();
  const card = useTrainCardCopy();
  const next = useMemo(() => nextStopForecast(model), [model]);
  const { forecast } = model;
  if (next === null) return null;
  const summary =
    next.kind === "range"
      ? card.forecastAbout(forecastMinutesText(next.typicalMinutes, copy.delay))
      : card.forecastNoRangeShort;
  return (
    <DepthRow id="forecast" icon={ForecastIcon} title={card.forecast} summary={summary}>
      <div className="flex flex-col gap-3">
        <NextStopForecast forecast={next} />
        {forecast ? (
          <div className="border-t pt-2 [&>section]:border-t-0 [&>section]:px-0 [&>section]:pt-0 [&>section]:pb-0">
            <ForecastBlock forecast={forecast} />
          </div>
        ) : null}
      </div>
    </DepthRow>
  );
}

/**
 * The section of the stop list the train is on or about to enter: the place of the stop it left (or stands at)
 * among the stops, null for a train that is cancelled or has arrived.
 */
export function currentSection(model: TrainCardModel): number | null {
  const { position, stops } = model;
  const from =
    position.kind === "between"
      ? position.from
      : position.kind === "at" || position.kind === "before"
        ? position.stop
        : null;
  if (from === null) return null;
  const place = stops.findIndex((stop) => stop.index === from.index);
  return place >= 0 && place < stops.length - 1 ? place : null;
}

/** Opening the row turns the profile on, on the map as well; closing it takes it off the map. */
function ProfileRow({ subject, current }: { subject: ProfileCardSubject; current: number | null }) {
  const card = useTrainCardCopy();
  const on = useAppStore((state) => state.profileOn);
  const setOn = useAppStore((state) => state.setProfileOn);
  const drawn = useAppStore((state) => state.profile !== null);
  return (
    <DepthRow
      id="profile"
      icon={ProfileIcon}
      title={card.profile}
      summary={on && drawn ? card.profileOnMap : undefined}
      open={on}
      onOpenChange={setOn}
    >
      <Suspense fallback={null}>
        <div className="flex flex-col gap-2">
          <ProfileContent subject={subject} current={current} />
        </div>
      </Suspense>
    </DepthRow>
  );
}

/** The card's deeper rows: the reported causes, the vehicle, the forecast, the profile along the line, the speed. */
export function DepthSections({ model }: { model: TrainCardModel }) {
  const card = useTrainCardCopy();
  const section = currentSection(model);
  return (
    <DepthGroup label={card.sections}>
      <NoticesRow trainId={model.id} />
      <VehicleRow model={model} />
      <ForecastRow model={model} />
      {model.profile ? <ProfileRow subject={model.profile} current={section} /> : null}
      <SpeedDepthRow model={model} section={section} />
    </DepthGroup>
  );
}

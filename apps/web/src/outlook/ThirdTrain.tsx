import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import type { DisruptionDuration } from "@gerlines/schema/outlooks";
import { InfoTip, TextWithInfo, textWithInfoLabel } from "@gerlines/ui";
import { useId } from "react";
import { percentOf } from "../stats/model.ts";
import { type DurationClass, timeText } from "./duration-model.ts";
import { Method } from "./Method.tsx";

/** The reading at the third train, for the stations it was judged at and worded as looking back. */
export function ThirdTrain({
  entry,
  where,
}: {
  entry: DurationClass;
  where: DisruptionDuration["thirdTrain"];
}) {
  const { outlook, stats } = useOutlookCopy();
  const locale = useLocale();
  const titleId = useId();
  const reading = entry.afterThirdTrain;
  if (reading === null || where === null || !where.applies) return null;
  const { duration, time } = outlook;
  return (
    <div data-slot="third-train" className="flex flex-col gap-1 rounded-xl bg-platter p-3">
      <h5 className="type-label" aria-labelledby={textWithInfoLabel(titleId)}>
        <TextWithInfo id={titleId} text={duration.thirdTitle}>
          <InfoTip
            label={stats.ui.about(duration.thirdTitle)}
            align="start"
            className="font-normal"
          >
            {duration.thirdRead(
              percentOf(reading.within60, locale) ?? "",
              timeText(reading.remaining.p50, time),
              timeText(reading.remaining.p90, time),
            )}
          </InfoTip>
        </TextWithInfo>
      </h5>
      <p className="type-body">{stats.ui.thirdShort(percentOf(reading.within60, locale) ?? "")}</p>
      <p className="type-caption text-ink-muted">{duration.thirdShort}</p>
      <Method section="duration">
        <p>{duration.thirdWhere(String(where.evas), String(where.minArrivalsPerDay))}</p>
        <p>{duration.thirdLimit}</p>
      </Method>
    </div>
  );
}

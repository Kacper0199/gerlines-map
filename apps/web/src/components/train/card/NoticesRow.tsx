import { causeLabel } from "@gerlines/i18n/causes";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { useTrainCardCopy } from "@gerlines/i18n/train-card";
import type { TrainNotices } from "@gerlines/schema/signals";
import { CausesIcon } from "@gerlines/ui/icons";
import { useState } from "react";
import { useShownTime } from "../../../layers/shown-time.ts";
import { useTimedAnswer } from "../../../layers/use-timed-answer.ts";
import { Answered, Muted, SignalSources } from "../../station/Section.tsx";
import { DepthRow } from "./Depth.tsx";
import { noticesRecorded, type TrainCause, trainCauses } from "./train-notices.ts";

const NOTICES_STEP_MS = 60_000;

function noticesUrl(trainId: string, atMs: number): string {
  const at = encodeURIComponent(new Date(atMs).toISOString());
  return `/api/v1/trains/${encodeURIComponent(trainId)}/notices?at=${at}`;
}

function CauseLine({ cause }: { cause: TrainCause }) {
  const card = useTrainCardCopy();
  const locale = useLocale();
  const { clock } = useFormatters();
  const { knownMs, endedMs } = cause;
  return (
    <li className="flex items-baseline justify-between gap-3">
      <span className="type-body min-w-0">{causeLabel(cause.code, locale)}</span>
      {knownMs === null ? null : (
        <span className="type-caption shrink-0 text-ink-muted">
          {endedMs === null
            ? card.noticesKnown(clock(knownMs))
            : card.noticesSpan(clock(knownMs), clock(endedMs))}
        </span>
      )}
    </li>
  );
}

/**
 * Why this train is late or cancelled, as its operator reported it by the shown time: one line per cause class with
 * the time it was known. Causes that may involve persons have their one neutral wording and no time. A train the
 * notices do not know (404, a run only the timetable holds) has no row and is not asked again.
 */
export function NoticesRow({ trainId }: { trainId: string }) {
  const card = useTrainCardCopy();
  const locale = useLocale();
  const atMs = useShownTime(NOTICES_STEP_MS);
  const [unknownTrain, setUnknownTrain] = useState<string | null>(null);
  const asked = atMs === null || unknownTrain === trainId ? null : noticesUrl(trainId, atMs);
  const last = useTimedAnswer<TrainNotices>(asked, ["train", "notices", "sources", "coverage"], {
    missing: () => setUnknownTrain(trainId),
  });
  if (last.phase === "idle") return null;
  const answer = last.answer?.train?.id === trainId ? last.answer : null;
  const causes = answer === null ? [] : trainCauses(answer.notices);
  const shown = causes.filter(({ code }) => causeLabel(code, locale) !== null);
  const recorded = answer !== null && (shown.length > 0 || noticesRecorded(answer));
  const [first] = shown;
  const summary =
    first !== undefined
      ? causeLabel(first.code, locale)
      : recorded
        ? card.noticesNoneShort
        : undefined;
  return (
    <DepthRow id="notices" icon={CausesIcon} title={card.notices} summary={summary}>
      <div className="flex flex-col gap-2">
        <Answered held={{ phase: last.phase, answer }}>
          {({ sources }) =>
            shown.length > 0 ? (
              <>
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {shown.map((cause) => (
                    <CauseLine key={cause.code} cause={cause} />
                  ))}
                </ul>
                <SignalSources sources={sources} />
              </>
            ) : (
              <>
                <Muted>{recorded ? card.noticesNone : card.noticesGap}</Muted>
                {recorded ? <SignalSources sources={sources} /> : null}
              </>
            )
          }
        </Answered>
      </div>
    </DepthRow>
  );
}

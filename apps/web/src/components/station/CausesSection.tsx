import { causeLabel } from "@gerlines/i18n/causes";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { useStationCardCopy } from "@gerlines/i18n/station-card";
import type { StationNotices } from "@gerlines/schema/signals";
import { CausesIcon } from "@gerlines/ui/icons";
import type { TimedAnswer } from "../../layers/use-timed-answer.ts";
import { Answered, Muted, Section, SignalSources } from "./Section.tsx";
import { causeCounts, recordedAt, trainsWithCause } from "./signals-model.ts";

const SHOWN = 8;

function CauseBars({ answer }: { answer: StationNotices }) {
  const locale = useLocale();
  const { count } = useFormatters();
  const causes = causeCounts(answer.notices).flatMap(({ code, trains }) => {
    const label = causeLabel(code, locale);
    return label === null ? [] : [{ code, trains, label }];
  });
  const most = Math.max(1, ...causes.map(({ trains }) => trains));
  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
      {causes.slice(0, SHOWN).map(({ code, trains, label }) => (
        <li key={code} className="flex flex-col gap-1.5">
          <span className="flex items-baseline justify-between gap-3">
            <span className="font-semibold text-[14px] leading-[1.25]">{label}</span>
            <span className="num font-semibold text-[14px]">{count(trains)}</span>
          </span>
          <span
            aria-hidden="true"
            className="h-[3px] rounded-pill bg-ink-muted"
            style={{ width: `${Math.max(2, (trains / most) * 100)}%` }}
          />
        </li>
      ))}
    </ul>
  );
}

/** Why trains at this station are late or cancelled in the hours around the shown time, as DB reports it. */
export function CausesSection({ held }: { held: TimedAnswer<StationNotices> }) {
  const copy = useStationCardCopy();
  const { clock } = useFormatters();
  const { answer } = held;
  const recorded = answer !== null && recordedAt(answer.coverage, answer.at);
  const trains = answer === null ? 0 : trainsWithCause(answer.notices);
  return (
    <Section
      icon={CausesIcon}
      title={copy.causes}
      summary={answer === null ? undefined : recorded ? copy.causesCount(trains) : copy.noData}
    >
      <Answered held={held}>
        {(notices) =>
          recorded ? (
            <>
              {trains === 0 ? <Muted>{copy.causesNone}</Muted> : <CauseBars answer={notices} />}
              <Muted>
                {copy.causesWindow(
                  clock(Date.parse(notices.window.from)),
                  clock(Date.parse(notices.window.to)),
                )}
              </Muted>
              <SignalSources sources={notices.sources} />
            </>
          ) : (
            <Muted>{copy.causesGap}</Muted>
          )
        }
      </Answered>
    </Section>
  );
}

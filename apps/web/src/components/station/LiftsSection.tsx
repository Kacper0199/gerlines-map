import { useFormatters } from "@gerlines/i18n/react";
import { useStationCardCopy } from "@gerlines/i18n/station-card";
import type { FacilityState, StationFacilities } from "@gerlines/schema/signals";
import { cn } from "@gerlines/ui";
import { EscalatorIcon, LiftIcon } from "@gerlines/ui/icons";
import type { TimedAnswer } from "../../layers/use-timed-answer.ts";
import { Answered, Muted, Section, SignalSources } from "./Section.tsx";
import { type FacilityCount, facilityCount } from "./signals-model.ts";

function Tile({ count: { all, working }, label }: { count: FacilityCount; label: string }) {
  const copy = useStationCardCopy();
  const { count } = useFormatters();
  const whole = working === all;
  return (
    <div
      className={cn(
        "flex flex-1 flex-col gap-1 rounded-xl px-3 py-2.5",
        whole ? "bg-delay-ok-fill text-delay-ok-text" : "bg-delay-major-fill text-delay-major-text",
      )}
    >
      <span className="flex items-baseline gap-1.5">
        <span className="num font-semibold text-[22px] leading-none">{count(working)}</span>
        <span className="text-[13px]">{copy.liftsOf(count(all))}</span>
      </span>
      <span className="text-[13px]">{label}</span>
    </div>
  );
}

function Broken({ facility }: { facility: FacilityState }) {
  const copy = useStationCardCopy();
  const { clock, day } = useFormatters();
  const since = Date.parse(facility.since);
  const time = `${day(since)}, ${clock(since)}`;
  const IconOf = facility.type === "ELEVATOR" ? LiftIcon : EscalatorIcon;
  return (
    <li className="flex gap-3 border-hairline border-t py-2.5 first:border-t-0 first:pt-0 last:pb-0">
      <IconOf size={20} className="shrink-0 text-ink-muted" />
      <div className="flex min-w-0 flex-col gap-0.5 text-[12px] text-ink-muted leading-[1.4]">
        <span className="font-semibold text-[14px] text-ink" lang="de">
          {facility.description ??
            (facility.type === "ELEVATOR" ? copy.liftsLift : copy.liftsEscalator)}
        </span>
        <span>
          {facility.state === "INACTIVE" ? copy.liftsBroken(time) : copy.liftsUnknown(time)}
        </span>
        {facility.explanation === null ? null : <span lang="de">{facility.explanation}</span>}
        {facility.resumeOn === null ? null : (
          <span>{copy.liftsResume(day(Date.parse(`${facility.resumeOn}T12:00:00Z`)))}</span>
        )}
      </div>
    </li>
  );
}

/** How many lifts and escalators work, and which do not, in the words of the station's operator. */
export function LiftsSection({ held }: { held: TimedAnswer<StationFacilities> }) {
  const copy = useStationCardCopy();
  const { count } = useFormatters();
  const facilities = held.answer?.facilities ?? [];
  const { all, working } = facilityCount(facilities, null);
  return (
    <Section
      icon={LiftIcon}
      title={copy.lifts}
      tone={all === 0 ? "muted" : working === all ? "ok" : "alert"}
      summary={
        held.answer === null
          ? undefined
          : all === 0
            ? copy.noData
            : copy.liftsWorking(count(working), count(all))
      }
    >
      <Answered held={held}>
        {(answer) =>
          all === 0 ? (
            <Muted>{copy.liftsNone}</Muted>
          ) : (
            <>
              <div className="flex gap-2">
                {facilityCount(facilities, "ELEVATOR").all === 0 ? null : (
                  <Tile count={facilityCount(facilities, "ELEVATOR")} label={copy.liftsLift} />
                )}
                {facilityCount(facilities, "ESCALATOR").all === 0 ? null : (
                  <Tile
                    count={facilityCount(facilities, "ESCALATOR")}
                    label={copy.liftsEscalator}
                  />
                )}
              </div>
              {working === all ? null : (
                <ul className="m-0 list-none p-0">
                  {facilities
                    .filter(({ state }) => state !== "ACTIVE")
                    .map((facility) => (
                      <Broken key={facility.equipment} facility={facility} />
                    ))}
                </ul>
              )}
              <SignalSources sources={answer.sources} />
            </>
          )
        }
      </Answered>
    </Section>
  );
}

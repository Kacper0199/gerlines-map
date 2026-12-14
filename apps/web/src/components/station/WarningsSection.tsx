import { useMapLayersCopy } from "@gerlines/i18n/map-layers";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { useStationCardCopy } from "@gerlines/i18n/station-card";
import type { StationWarning, StationWarnings } from "@gerlines/schema/signals";
import { AlertIcon } from "@gerlines/ui/icons";
import type { TimedAnswer } from "../../layers/use-timed-answer.ts";
import { WARNING_COLOURS } from "../../map/signals/layer-colours.ts";
import { useAppStore } from "../../state/store.ts";
import { Answered, Muted, Section, SignalSources } from "./Section.tsx";
import { recordedAt, warningLevel, warningTextOf } from "./signals-model.ts";

function WarningItem({ warning }: { warning: StationWarning }) {
  const copy = useStationCardCopy();
  const { warning: words, warnings: levels } = useMapLayersCopy();
  const locale = useLocale();
  const theme = useAppStore((state) => state.theme);
  const { clock, day } = useFormatters();
  const text = warningTextOf(warning, locale);
  const level = warningLevel(warning);
  const moment = (iso: string) => `${day(Date.parse(iso))}, ${clock(Date.parse(iso))}`;
  const colour = level === null ? "var(--gl-hairline-strong)" : WARNING_COLOURS[theme][level - 1];
  const from = warning.validFrom === null ? null : moment(warning.validFrom);
  return (
    <li className="flex gap-3 border-hairline border-t py-2.5 first:border-t-0 first:pt-0 last:pb-0">
      <span
        aria-hidden="true"
        className="num grid size-6 shrink-0 place-items-center rounded-md border-[1.5px] font-semibold text-[13px]"
        style={{
          borderColor: colour,
          background: `color-mix(in srgb, ${colour} 25%, transparent)`,
        }}
      >
        {level ?? ""}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="font-semibold text-[14px] leading-[1.3]" lang={text?.language}>
          {text?.headline ?? text?.event ?? warning.eventCode ?? warning.feed}
        </span>
        <span className="text-[12px] text-ink-muted leading-[1.4]">
          {level === null
            ? null
            : `${words.level(levels.levels[level - 1] ?? "", String(level))}. `}
          {from === null
            ? null
            : warning.validTo === null
              ? words.from(from)
              : words.until(from, moment(warning.validTo))}
        </span>
        {text?.description ? (
          <details className="text-[12px] leading-[1.45]">
            <summary className="focus-ring w-fit cursor-pointer rounded-sm font-semibold text-ink-muted hover:text-ink">
              {copy.warningMore}
            </summary>
            <p className="m-0 mt-1.5 whitespace-pre-line" lang={text.language}>
              {text.description}
            </p>
            {text.instruction ? (
              <p className="m-0 mt-1.5 whitespace-pre-line" lang={text.language}>
                {text.instruction}
              </p>
            ) : null}
            <p className="m-0 mt-1.5 text-ink-muted" lang={text.language}>
              {text.sourceLine}
            </p>
          </details>
        ) : null}
      </div>
    </li>
  );
}

/** The official warnings in force at the station, the highest level first, each in its issuer's own words. */
export function WarningsSection({ held }: { held: TimedAnswer<StationWarnings> }) {
  const copy = useStationCardCopy();
  const { count } = useFormatters();
  const { answer } = held;
  const found = answer?.warnings.length ?? 0;
  const recorded = answer !== null && recordedAt(answer.coverage, answer.at);
  return (
    <Section
      key={found > 0 ? "some" : "none"}
      icon={AlertIcon}
      title={copy.warnings}
      tone={found > 0 ? "alert" : "muted"}
      summary={
        answer === null ? undefined : found > 0 ? (
          <span className="num font-semibold">{count(found)}</span>
        ) : recorded ? (
          copy.warningsNone
        ) : (
          copy.noData
        )
      }
      defaultOpen={found > 0}
    >
      <Answered held={held}>
        {({ warnings, sources }) => (
          <>
            {warnings.length === 0 ? (
              <Muted>{recorded ? copy.warningsNoneBody : copy.warningsGap}</Muted>
            ) : (
              <ul className="m-0 list-none p-0">
                {[...warnings]
                  .sort((a, b) => (warningLevel(b) ?? 0) - (warningLevel(a) ?? 0))
                  .map((warning) => (
                    <WarningItem key={warning.id} warning={warning} />
                  ))}
              </ul>
            )}
            <SignalSources sources={sources} />
          </>
        )}
      </Answered>
    </Section>
  );
}

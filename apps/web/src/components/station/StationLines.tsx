import { useCopy } from "@gerlines/i18n/react";
import { useStationCardCopy } from "@gerlines/i18n/station-card";
import { CategoryMark } from "@gerlines/ui";
import { MixedText } from "../../journeys/parts.tsx";
import { stationChipsOf } from "../../search/result-view.ts";
import type { StationSelection } from "../../state/place-store.ts";
import { lineGroupsOf } from "./line-groups.ts";

/**
 * Every line that calls at the station today, one row per kind with the map's mark of that kind (named for screen
 * readers and on hover), words in the text face and numbers in the numbers face, and in words how many more the source
 * counts without naming them.
 */
export function StationLines({ station }: { station: StationSelection }) {
  const copy = useCopy();
  const card = useStationCardCopy();
  const { shown, more } = stationChipsOf(station);
  if (shown.length === 0) return null;
  const groups = lineGroupsOf(shown);
  return (
    <section className="flex flex-col gap-2 px-3" aria-label={copy.search.stationLines}>
      <h3 className="type-label m-0 text-ink-muted">{copy.search.stationLines}</h3>
      <ul data-slot="station-lines" className="m-0 flex list-none flex-col gap-1.5 p-0">
        {groups.map(({ kind, lines }) => {
          const name = kind === "other" ? card.linesOther : copy.categories[kind].legend;
          return (
            <li key={kind} title={name} className="flex items-start gap-2.5">
              <span aria-hidden="true" className="flex h-5 w-2.5 shrink-0 items-center">
                {kind === "other" ? null : <CategoryMark category={kind} size={9} />}
              </span>
              <span className="sr-only">{`${name}: `}</span>
              <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 font-semibold text-[13px] text-ink leading-5">
                {lines.map((line) => (
                  <MixedText key={line} text={line} className="whitespace-nowrap" />
                ))}
              </span>
            </li>
          );
        })}
        {more > 0 ? (
          <li className="pl-5 text-[13px] text-ink-muted leading-5">
            <MixedText text={card.linesMore(more)} />
          </li>
        ) : null}
      </ul>
    </section>
  );
}

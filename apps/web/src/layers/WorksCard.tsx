import { useMapLayersCopy } from "@gerlines/i18n/map-layers";
import { useFormatters } from "@gerlines/i18n/react";
import type { MapWork, MapWorks } from "@gerlines/schema/map-data";
import { type GroundAnchor, GroundCard } from "./WarningCard.tsx";

export interface WorksPick {
  readonly notices: readonly MapWork[];
  readonly lng: number;
  readonly lat: number;
}

/** The one daily time span of a notice, or null when it holds all day or on several spans. */
export function dailySpan(work: Pick<MapWork, "windows">): { from: string; to: string } | null {
  const spans = new Set(work.windows.map(({ fromTime, toTime }) => `${fromTime} ${toTime}`));
  const [only] = work.windows;
  if (spans.size !== 1 || !only) return null;
  const allDay =
    only.fromTime === only.toTime || (only.fromTime === "00:00" && only.toTime === "23:59");
  return allDay ? null : { from: only.fromTime, to: only.toTime };
}

function useMoment() {
  const { clock, day } = useFormatters();
  return (iso: string) => `${day(Date.parse(iso))}, ${clock(Date.parse(iso))}`;
}

function SourceLine({ source }: { source: MapWorks["sources"][number] }) {
  const { works: copy } = useMapLayersCopy();
  const moment = useMoment();
  const line = copy.source(source.attribution);
  return (
    <p className="type-caption text-ink-muted">
      {source.link ? (
        <a href={source.link} target="_blank" rel="noreferrer" className="underline">
          {line}
        </a>
      ) : (
        line
      )}
      {source.newestKnownAt ? <>. {copy.recorded(moment(source.newestKnownAt))}</> : null}
    </p>
  );
}

/** When a notice holds, at which hours, and on which lines. */
function useFacts(work: MapWork): string[] {
  const { works: copy, warning } = useMapLayersCopy();
  const moment = useMoment();
  const facts: string[] = [];
  if (work.startsAt !== null) {
    const from = moment(work.startsAt);
    facts.push(
      work.endsAt === null ? copy.openEnd(from) : warning.until(from, moment(work.endsAt)),
    );
  }
  const span = dailySpan(work);
  if (span) facts.push(copy.hours(span.from, span.to));
  if (work.lines.length > 0) facts.push(copy.lines(work.lines.join(", ")));
  return facts;
}

function usePlace({ from, to }: MapWork): string | null {
  const { works: copy } = useMapLayersCopy();
  return from && to && from !== to ? copy.section(from, to) : (from ?? to);
}

function WorkItem({ work, answer }: { work: MapWork; answer: MapWorks }) {
  const { works: copy } = useMapLayersCopy();
  const facts = useFacts(work);
  const place = usePlace(work);
  const source = answer.sources.find(({ id }) => id === work.sourceId);
  return (
    <li className="space-y-1.5 py-3 first:pt-0 last:pb-0">
      <h3 className="type-label text-ink">
        {work.kind === "works" ? copy.kinds.works : copy.categories[work.category]}
      </h3>
      {place ? <p className="type-caption text-ink">{place}</p> : null}
      {work.term ? (
        <p className="type-caption text-ink" lang="de">
          {work.term}
        </p>
      ) : null}
      <p className="type-caption text-ink">
        {work.effects.map((effect) => copy.effects[effect]).join(", ")}
      </p>
      {facts.map((fact) => (
        <p key={fact} className="type-caption text-ink-muted">
          {fact}
        </p>
      ))}
      {source ? <SourceLine source={source} /> : null}
    </li>
  );
}

/** The works and disruptions at the pressed place, each with its period, effects and source. */
export function WorksCard({
  pick,
  answer,
  anchor,
  onClose,
  onAway,
}: {
  pick: WorksPick;
  answer: MapWorks;
  anchor: GroundAnchor;
  onClose: () => void;
  onAway: () => void;
}) {
  const { works: copy, warning } = useMapLayersCopy();
  return (
    <GroundCard
      anchor={anchor}
      slot="works-card"
      heading={copy.heading}
      closeLabel={copy.close}
      closeShort={warning.closeShort}
      onClose={onClose}
      onAway={onAway}
    >
      {pick.notices.map((work) => (
        <WorkItem key={work.id} work={work} answer={answer} />
      ))}
    </GroundCard>
  );
}

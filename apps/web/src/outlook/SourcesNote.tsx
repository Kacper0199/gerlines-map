import { useOutlookCopy } from "@gerlines/i18n/outlook";
import type { ForecastSource } from "@gerlines/schema/forecasts";
import { InfoTip } from "@gerlines/ui";
import { Fragment } from "react";
import { InMethods, type MethodSection, useMethodSlot } from "./methods.tsx";

function SourceList({ sources }: { sources: readonly ForecastSource[] }) {
  return sources.map((source, index) => (
    <Fragment key={source.id}>
      {index === 0 ? null : ", "}
      {source.link === null ? (
        (source.attribution ?? source.name)
      ) : (
        <a
          href={source.link}
          target="_blank"
          rel="noreferrer"
          className="focus-ring rounded-sm underline underline-offset-2 hover:text-ink"
        >
          {source.attribution ?? source.name}
        </a>
      )}
      {source.licence === null ? null : ` (${source.licence.id})`}
    </Fragment>
  ));
}

/**
 * The named sources with their licences, each a link where the registry gives one: behind an info button under a
 * section, written out inside a report that is already folded away (`open`).
 */
export function SourcesNote({
  sources,
  open = false,
  section,
}: {
  sources: readonly ForecastSource[];
  open?: boolean;
  /** In the Outlook tab the sources join the method of this section at the end of the tab. */
  section?: MethodSection;
}) {
  const { outlook, stats } = useOutlookCopy();
  const slot = useMethodSlot(section ?? "network");
  if (section !== undefined && slot !== null) {
    return (
      <InMethods section={section}>
        <SourcesNote sources={sources} open />
      </InMethods>
    );
  }
  if (open) {
    return (
      <p className="type-caption wrap-break-word text-ink-muted" data-slot="forecast-sources">
        {`${outlook.sources}: `}
        <SourceList sources={sources} />
      </p>
    );
  }
  return (
    <div
      className="type-caption flex items-center gap-1 text-ink-muted"
      data-slot="forecast-sources"
    >
      <span>{outlook.sources}</span>
      <InfoTip label={stats.ui.sourcesLabel} title={stats.ui.sourcesLabel} align="start">
        <span className="wrap-break-word">
          <SourceList sources={sources} />
        </span>
      </InfoTip>
    </div>
  );
}

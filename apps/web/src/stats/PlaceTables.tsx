import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import {
  STATS_PATHS,
  STATS_RHYTHM_MAX_DAYS,
  type StatsNetwork,
  StatsStations,
} from "@gerlines/schema/stats";
import { useShownTime } from "../layers/shown-time.ts";
import { RankTable } from "./RankTable.tsx";
import { ResourceFailed, ResourceLoading } from "./ResourceState.tsx";
import { Section } from "./Section.tsx";
import { instantFor, type StatsData } from "./stats-client.ts";
import { useStatsStore } from "./store.ts";
import { useLaender } from "./use-laender.ts";
import { useResource } from "./use-resource.ts";
import { STATS_STEP_MS } from "./use-stats.ts";

export function LandTable({ rows }: { rows: StatsNetwork["byLand"] }) {
  const { outlook } = useOutlookCopy();
  const locale = useLocale();
  const laender = useLaender();
  const setArea = useStatsStore((state) => state.setArea);
  if (rows.length === 0) return null;
  return (
    <Section title={outlook.tables.lands} info={outlook.tables.landsNote}>
      <RankTable
        caption={outlook.tables.lands}
        nameHead={outlook.tables.land}
        rows={rows.map((row) => ({
          id: row.landCode,
          name: laender.find((land) => land.code === row.landCode)?.names[locale] ?? row.name,
          summary: row.summary,
        }))}
        onOpen={(picked) => {
          const row = rows.find((entry) => entry.landCode === picked.id);
          if (row !== undefined) setArea({ kind: "land", code: row.landCode });
        }}
      />
    </Section>
  );
}

export function StationTable({ data }: { data: Extract<StatsData, { kind: "network" | "land" }> }) {
  const { outlook } = useOutlookCopy();
  const setArea = useStatsStore((state) => state.setArea);
  const at = instantFor(data.period, useShownTime(STATS_STEP_MS));
  const query = new URLSearchParams({ from: data.period.from, to: data.period.to, ...at });
  if (data.kind === "land") query.set("land", data.land.code);
  const tooLong = data.period.days > STATS_RHYTHM_MAX_DAYS;
  const { view, retry } = useResource(
    tooLong ? null : `${STATS_PATHS.stations}?${query}`,
    StatsStations,
  );
  return (
    <Section
      title={outlook.tables.stations}
      note={tooLong ? outlook.tables.stationsLong : undefined}
      info={outlook.tables.stationsNote}
    >
      {view.state === "loading" ? <ResourceLoading className="h-64" /> : null}
      {view.state === "failed" ? <ResourceFailed failure={view.failure} retry={retry} /> : null}
      {view.state === "ready" ? (
        <RankTable
          caption={outlook.tables.stations}
          nameHead={outlook.tables.station}
          nameLang="de"
          rows={view.data.stations}
          onOpen={(row) => setArea({ kind: "station", id: row.id, name: row.name })}
        />
      ) : null}
    </Section>
  );
}

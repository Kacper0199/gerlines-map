import type { SignalSource } from "@gerlines/schema/signals";

/** Display classes of docs/signals.md section 3: `model_only` rows are never serialised by the API. */
export type Display = "show" | "facts_link" | "model_only";

interface SourceEntry {
  readonly name: string;
  readonly licence: { readonly id: string; readonly url: string | null };
  readonly attribution: string;
  readonly link: string | null;
  readonly display: Display;
}

const CC_BY = { id: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/" } as const;
const DWD_LINE = "Quelle: Deutscher Wetterdienst";
const NINA_LINE =
  "Quelle: Warn-App NINA, Bundesamt für Bevölkerungsschutz und Katastrophenhilfe (BBK)";
const NINA_LICENCE = { id: "LicenseRef-amtliche-Warnmeldung-UrhG-5-2", url: null } as const;
const DB_LINK = "https://developers.deutschebahn.com/db-api-marketplace/apis/";

/**
 * Every source a signal or weather answer may read, with its display class, licence and the exact line that stands
 * beside its data (docs/data-sources.md, the L1 terms reading). A source missing here is `model_only`: deny by default.
 */
export const SIGNAL_SOURCES: Readonly<Record<string, SourceEntry>> = {
  "dwd-cap-warnings": {
    name: "DWD CAP warnings for municipality cells",
    licence: CC_BY,
    attribution: DWD_LINE,
    link: "https://opendata.dwd.de/weather/alerts/cap/",
    display: "show",
  },
  "dwd-cap-warnings-de": {
    name: "DWD CAP warnings for municipality cells, German",
    licence: CC_BY,
    attribution: DWD_LINE,
    link: "https://opendata.dwd.de/weather/alerts/cap/",
    display: "show",
  },
  "dwd-cap-warnings-en": {
    name: "DWD CAP warnings for municipality cells, English",
    licence: CC_BY,
    attribution: "Source: Deutscher Wetterdienst",
    link: "https://opendata.dwd.de/weather/alerts/cap/",
    display: "show",
  },
  "nina-mowas-map": {
    name: "NINA MoWaS warnings of the BBK",
    licence: NINA_LICENCE,
    attribution: NINA_LINE,
    link: "https://warnung.bund.de/",
    display: "show",
  },
  "nina-police-map": {
    name: "NINA police warnings",
    licence: NINA_LICENCE,
    attribution: NINA_LINE,
    link: "https://warnung.bund.de/",
    display: "facts_link",
  },
  "lhp-flood-alerts": {
    name: "Länderübergreifendes Hochwasserportal, flood warnings",
    licence: CC_BY,
    attribution: "Datenquelle: www.hochwasserzentralen.de",
    link: "https://www.hochwasserzentralen.de/",
    display: "show",
  },
  "db-iris": {
    name: "DB Timetables (IRIS)",
    licence: CC_BY,
    attribution: "Deutsche Bahn AG",
    link: DB_LINK,
    display: "show",
  },
  "db-fasta-facilities": {
    name: "DB FaSta lifts and escalators",
    licence: CC_BY,
    attribution: "Deutsche Bahn AG",
    link: DB_LINK,
    display: "show",
  },
  "dwd-cdc-observations": {
    name: "DWD Climate Data Center station observations",
    licence: CC_BY,
    attribution: DWD_LINE,
    link: "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/",
    display: "show",
  },
  "dwd-mosmix-l": {
    name: "DWD MOSMIX_L point forecasts",
    licence: CC_BY,
    attribution: DWD_LINE,
    link: "https://opendata.dwd.de/weather/local_forecasts/mos/MOSMIX_L/",
    display: "show",
  },
  "strecken-info-works": {
    name: "strecken.info construction works",
    licence: { id: "LicenseRef-strecken-info-permission", url: null },
    attribution: "strecken.info (DB InfraGO)",
    link: "https://strecken-info.de/",
    display: "show",
  },
  "strecken-info-disruptions": {
    name: "strecken.info current disruptions",
    licence: { id: "LicenseRef-strecken-info-permission", url: null },
    attribution: "strecken.info (DB InfraGO)",
    link: "https://strecken-info.de/",
    display: "show",
  },
  "vrr-efa-notices": {
    name: "VRR EFA Openservice, additional information",
    licence: { id: "LicenseRef-vrr-efa-permission", url: null },
    attribution: "Verkehrsverbund Rhein-Ruhr (VRR)",
    link: "https://www.vrr.de/",
    display: "show",
  },
};

/** The sources whose rows may be served at all; a query that counts or cuts rows filters on them first. */
export const SERVABLE_SOURCE_IDS: readonly string[] = Object.entries(SIGNAL_SOURCES)
  .filter(([, entry]) => entry.display !== "model_only")
  .map(([id]) => id);

const RANK: Readonly<Record<Display, number>> = { show: 0, facts_link: 1, model_only: 2 };

function known(value: string | null | undefined): Display | null {
  return value === "show" || value === "facts_link" || value === "model_only" ? value : null;
}

/**
 * The display class a row may be served under: the stricter of the source's class here and the class stored on the
 * row, `model_only` for a source this table does not name or an unknown stored class. Every serialiser asks this.
 */
export function displayOf(sourceId: string, stored?: string | null): Display {
  const entry = SIGNAL_SOURCES[sourceId];
  if (!entry) return "model_only";
  if (stored === undefined || stored === null) return entry.display;
  const row = known(stored);
  if (row === null) return "model_only";
  return RANK[row] > RANK[entry.display] ? row : entry.display;
}

/** The rows that may be serialised, each with its display class; `model_only` rows are dropped here, whatever the query. */
export function servable<T>(
  rows: readonly T[],
  sourceOf: (row: T) => string,
  storedOf: (row: T) => string | null | undefined = () => undefined,
): { row: T; display: "show" | "facts_link" }[] {
  const out: { row: T; display: "show" | "facts_link" }[] = [];
  for (const row of rows) {
    const display = displayOf(sourceOf(row), storedOf(row));
    if (display !== "model_only") out.push({ row, display });
  }
  return out;
}

/** The sources block entry of a shown source, or null for a source that may not be shown. */
export function sourceBlock(sourceId: string, newestKnownAt: string | null): SignalSource | null {
  const entry = SIGNAL_SOURCES[sourceId];
  if (!entry || entry.display === "model_only") return null;
  return {
    id: sourceId,
    name: entry.name,
    licence: { id: entry.licence.id, url: entry.licence.url },
    attribution: entry.attribution,
    link: entry.link,
    display: entry.display,
    newestKnownAt,
  };
}

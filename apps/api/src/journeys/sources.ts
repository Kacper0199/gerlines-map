import type { JourneysResponse } from "@gerlines/schema/journeys";
import { localDate } from "@gerlines/schema/service-day";
import type { AnswerSource } from "@gerlines/schema/sources";
import { displayNameUses, productUses, type SearchSourceData } from "../search/sources.ts";
import { type SourceUse, sourcesBlock } from "../stats/source-catalog.ts";

/** The timetable every router dataset is imported from (services/router/config/gtfs.yml and rail.yml). */
export const ROUTER_TIMETABLE_SOURCE = "delfi-gtfs";

/** MOTIS names a GTFS trip `<service date>_<first departure>_<tag>_<trip id>`. */
const TRIP_DAY = /^(\d{4})(\d{2})(\d{2})_/u;

/**
 * What an answer named from the search index: whether any station, the stop places of those it knows, and the
 * sources of the products its legs took from it.
 */
export interface NamedFromIndex {
  readonly any: boolean;
  readonly stopPlaceIds: ReadonlySet<string>;
  readonly productSources?: ReadonlySet<string>;
}

/** What the search index of the moment was built from, with its service day. */
export interface IndexSources {
  readonly data: SearchSourceData;
  readonly serviceDate: string;
}

type TransitLeg = Extract<
  JourneysResponse["journeys"][number]["legs"][number],
  { kind: "transit" }
>;

/** The service day of a leg: the day its trip id names, else the Berlin day of its planned departure. */
export function legServiceDay(leg: Pick<TransitLeg, "tripId" | "scheduledDeparture">): string {
  const match = leg.tripId === null ? null : TRIP_DAY.exec(leg.tripId);
  return match
    ? `${match[1]}-${match[2]}-${match[3]}`
    : localDate(Date.parse(leg.scheduledDeparture));
}

function span(days: readonly string[]): { from: string | null; to: string | null } {
  const sorted = [...days].sort();
  return { from: sorted[0] ?? null, to: sorted.at(-1) ?? null };
}

/**
 * The sources block of a journeys answer: the router's dataset (the DELFI timetable it was imported from, its tag as
 * the version) over the service days of the legs, the search index's timetable version only when a station name, a
 * run or a product of a leg was taken from it, over the days of those runs, the timetable that named a leg's product
 * when it is not the index's own (gtfs.de's long-distance timetable, role `timetable`), and the source of each
 * display name taken from it that is not the timetable's own (station data or VG250 names, role `names`). A product
 * read from the line's name is the router's. The router's other inputs (an OSM
 * extract for walks in its rail variant, a realtime feed) are not known to the API and are not named. Undefined
 * when a source cannot be named with its licence.
 */
export function journeySources(
  datasetTag: string,
  index: IndexSources | null,
  answer: Pick<JourneysResponse, "journeys">,
  named: NamedFromIndex,
): AnswerSource[] | undefined {
  const legs = answer.journeys.flatMap((journey) =>
    journey.legs.filter((leg): leg is TransitLeg => leg.kind === "transit"),
  );
  const uses: SourceUse[] = [
    {
      id: ROUTER_TIMETABLE_SOURCE,
      role: "router",
      version: datasetTag,
      ...span(legs.map(legServiceDay)),
    },
  ];
  const withRuns = legs.filter((leg) => leg.run !== null && leg.run !== undefined);
  const timetable = index?.data.timetable;
  const products = named.productSources ?? new Set<string>();
  const days = span(withRuns.map(legServiceDay));
  if (timetable && (named.any || withRuns.length > 0 || products.size > 0)) {
    uses.push({ id: timetable.sourceId, role: "timetable", version: timetable.version, ...days });
  }
  if (index) {
    uses.push(
      ...productUses(products, index.data, days.from, days.to),
      ...displayNameUses(named.stopPlaceIds, index.data),
    );
  }
  try {
    return sourcesBlock(uses, index?.data.rows ?? new Map());
  } catch {
    return undefined;
  }
}

import type { SearchLocale, SearchResult } from "@gerlines/schema/search";
import type { AnswerSource } from "@gerlines/schema/sources";
import {
  PLACES_EDITIONS,
  type SourceRow,
  type SourceUse,
  sourcesBlock,
} from "../stats/source-catalog.ts";
import type { PlaceRecord } from "./records.ts";

/**
 * The places file's inputs (`apps/api/scripts/build_places.py`): every place is BKG VG250's; English and Polish town
 * names come from Natural Earth populated places, the Länder's from Natural Earth admin 1.
 */
export const PLACES_SOURCE = "bkg-vg250";
export const TOWN_NAMES_SOURCE = "natural-earth-populated-places";
export const LAND_NAMES_SOURCE = "natural-earth-admin-1";

/**
 * What an index was built from, read with it: the `source` table, the timetable version's source and version, the
 * source of each station's display name, and the sources of the kept aliases with their release day.
 */
export interface SearchSourceData {
  readonly rows: ReadonlyMap<string, SourceRow>;
  readonly timetable: { readonly sourceId: string; readonly version: string } | null;
  readonly nameSources: ReadonlyMap<string, string>;
  readonly aliasSources: readonly { readonly id: string; readonly version: string | null }[];
}

export interface SearchSourceContext {
  readonly serviceDate: string;
  readonly locale: SearchLocale;
  readonly place: (id: string) => PlaceRecord | null;
  /** The sources of the products a station's line chips name; none when left out. */
  readonly lineSources?: (stationId: string) => readonly string[];
}

/**
 * The sources a search answer read: the timetable version of the day (its stations, trains and lines), the source of
 * each display name shown that is not the timetable's own, the timetable that named the product of a station's line
 * chip when it is not the day's own (gtfs.de's long-distance timetable for ICE 41 on DELFI's route 41), BKG VG250 for
 * every place and Natural Earth for a place whose name or Land in the asked language is not its German one, and the
 * aliases' sources when a result was found through one.
 */
export function searchSourceUses(
  results: readonly SearchResult[],
  data: SearchSourceData,
  { serviceDate, locale, place, lineSources }: SearchSourceContext,
): SourceUse[] {
  const uses: SourceUse[] = [];
  const timetable = data.timetable;
  if (timetable) {
    uses.push({
      id: timetable.sourceId,
      role: "timetable",
      version: timetable.version,
      from: serviceDate,
      to: serviceDate,
    });
  }
  for (const result of results) {
    uses.push(...namesOf(result, data), ...placesOf(result, place(result.id), locale));
    if (result.kind === "station" && lineSources) {
      uses.push(...productUses(lineSources(result.id), data, serviceDate, serviceDate));
    }
    if ((result.kind === "place" || result.kind === "station") && result.foundAs !== undefined) {
      uses.push(
        ...data.aliasSources.map((alias) => ({
          id: alias.id,
          role: "aliases" as const,
          version: alias.version,
        })),
      );
    }
  }
  return uses;
}

/** The display name sources of a station result, or of a train's first and last stop, unless the timetable's own. */
function namesOf(result: SearchResult, data: SearchSourceData): SourceUse[] {
  const places =
    result.kind === "station"
      ? [result.id]
      : result.kind === "train"
        ? [result.origin.stopPlaceId, result.destination.stopPlaceId]
        : [];
  return displayNameUses(places, data);
}

/**
 * The timetables that named a product shown (ICE of ICE 41, or of a journey leg's ICE 1103) other than the index's
 * own, which every such answer names already: gtfs.de's long-distance timetable, which keeps no version per product.
 */
export function productUses(
  sourceIds: Iterable<string>,
  data: SearchSourceData,
  from: string | null,
  to: string | null,
): SourceUse[] {
  return [...new Set(sourceIds)].flatMap((id) =>
    id === data.timetable?.sourceId
      ? []
      : [{ id, role: "timetable" as const, version: null, from, to }],
  );
}

/** The source of each station's display name the index holds, unless it is the timetable's own. */
export function displayNameUses(
  stopPlaceIds: Iterable<string>,
  data: SearchSourceData,
): SourceUse[] {
  return [...stopPlaceIds].flatMap((stopPlaceId) => {
    const source = data.nameSources.get(stopPlaceId);
    return source && source !== data.timetable?.sourceId
      ? [{ id: source, role: "names" as const }]
      : [];
  });
}

const placeUse = (id: keyof typeof PLACES_EDITIONS): SourceUse => ({
  id,
  role: "places",
  version: PLACES_EDITIONS[id],
});

/**
 * BKG VG250 for a place; Natural Earth populated places when a town's name in the asked language is not its German
 * one, Natural Earth admin 1 when a Land's name, or the Land shown beside a town, is not.
 */
function placesOf(
  result: SearchResult,
  record: PlaceRecord | null,
  locale: SearchLocale,
): SourceUse[] {
  if (result.kind !== "place") return [];
  if (record === null || locale === "de") return [placeUse(PLACES_SOURCE)];
  const renamed = record.names[locale] !== record.names.de;
  const landRenamed =
    record.type === "land"
      ? renamed
      : record.region !== null && record.region[locale] !== record.region.de;
  return [
    placeUse(PLACES_SOURCE),
    ...(record.type === "town" && renamed ? [placeUse(TOWN_NAMES_SOURCE)] : []),
    ...(landRenamed ? [placeUse(LAND_NAMES_SOURCE)] : []),
  ];
}

/** The sources block of a search or station answer, or undefined while the index has none. */
export function searchSources(
  results: readonly SearchResult[],
  data: SearchSourceData | null,
  context: SearchSourceContext,
): AnswerSource[] | undefined {
  if (!data) return undefined;
  return sourcesBlock(searchSourceUses(results, data, context), data.rows);
}

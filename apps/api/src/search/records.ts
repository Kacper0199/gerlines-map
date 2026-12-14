import type { LegRun } from "@gerlines/schema/journeys";
import type { SearchLocale, SearchTrain } from "@gerlines/schema/search";

type LocalNames = Readonly<Record<SearchLocale, string>>;

/** A stop place of the active timetable: DELFI parent station, display name with its town. */
export interface StationRecord {
  readonly id: string;
  readonly name: string;
  /**
   * Names the station is found by but not shown with: the timetable name where the display
   * name differs ("Ostbahnhof" of München Ost), DB's and the EVA copy's names.
   */
  readonly otherNames?: readonly string[];
  readonly lon: number;
  readonly lat: number;
  readonly eva: number | null;
  /** DHID of the station. */
  readonly dhid: string | null;
  /**
   * The DELFI feed stop id journeys take: the DHID, else the station's own id in the feed,
   * which for most stations abroad fails the DHID form (`pl:unknown:EVANR-5100057`).
   */
  readonly stopId?: string | null;
  readonly lines: readonly string[];
  /** How many of its lines the cap of `lines` leaves out; absent where the record was not built from the timetable. */
  readonly linesOmitted?: number;
  /**
   * The sources of the products its line chips name (ICE 41 for DELFI's route 41), the timetable's own among them;
   * absent when no chip names one. Read by the sources block, not part of the answer.
   */
  readonly lineSources?: readonly string[];
  readonly trainsToday: number;
}

export type TrainRecord = Omit<SearchTrain, "kind">;

/** One line of one operator on the service day, with the box of its stops. */
export interface LineRecord {
  readonly id: string;
  readonly line: string;
  readonly productName: string | null;
  readonly category: SearchTrain["category"];
  readonly operator: string | null;
  readonly trainsToday: number;
  readonly bbox: readonly [number, number, number, number];
}

/** A Land (16) or a municipality (BKG VG250), with its names in the three languages. */
export interface PlaceRecord {
  readonly id: string;
  readonly type: "land" | "town";
  readonly names: LocalNames;
  readonly region: LocalNames | null;
  readonly landCode: string | null;
  readonly lon: number;
  readonly lat: number;
  readonly bbox: readonly [number, number, number, number] | null;
  /** 0 to 3: municipality, town, district-free city, Land. */
  readonly rank: number;
}

/** A DELFI GTFS stop id (from `id_map`) and the stop place it belongs to, for naming router stops. */
export interface StopIdRecord {
  readonly stopId: string;
  readonly stationId: string;
  /** The id is a `stop_point` key, so a row of the feed's stops.txt the router holds. */
  readonly stopPoint?: boolean;
  /** When a load last saw the id in `id_map` (epoch ms). */
  readonly seenMs?: number | null;
  /** Trip patterns that stop at the stop point (`trip_pattern_stop` rows) in the search's version. */
  readonly patterns?: number;
}

/** The product a timetable trip runs as (ICE) and the source that named it (`trip_product`, or the route's name). */
export interface TripProduct {
  readonly name: string;
  readonly sourceId: string;
}

/**
 * The product of a timetable trip the index holds, with the train number and the first departure (seconds after the
 * start of its service day) to confirm it by, as a run is confirmed.
 */
export interface TripProductMatch {
  readonly product: TripProduct;
  readonly trainNumber: string | null;
  readonly firstDepartureS: number;
}

/** The product of one long-distance trip of the timetable version, whatever days it runs on. */
export interface TripProductRecord extends TripProductMatch {
  readonly tripKey: string;
}

/**
 * A timetable trip's run as the search index holds it, with the train number to confirm it by and the trip's
 * product; a match without `product` names none.
 */
export type TripRunMatch = LegRun & {
  readonly trainNumber: string | null;
  readonly product?: TripProduct | null;
};

/** One timetable trip of a service day, the train record of its run and the trip's product. */
export interface TripRunRecord {
  readonly serviceDate: string;
  readonly tripKey: string;
  readonly trainId: string;
  readonly product?: TripProduct | null;
  /** The trip's first departure in seconds after the start of its service day. */
  readonly firstDepartureS?: number;
}

export interface TimetableSearchData {
  readonly serviceDate: string;
  readonly timetableVersion: string;
  readonly stations: readonly StationRecord[];
  /** Stop places another station record stands for (`foldStationMembers`), by id. */
  readonly sameStations?: ReadonlyMap<string, string>;
  readonly stopIds?: readonly StopIdRecord[];
  readonly trains: readonly TrainRecord[];
  readonly tripRuns?: readonly TripRunRecord[];
  /** The products of the version's long-distance trips, for journey legs of days the index does not hold. */
  readonly tripProducts?: readonly TripProductRecord[];
  readonly lines: readonly LineRecord[];
}

export type AliasLanguage = "de" | "en" | "pl" | "mul";

/**
 * A name of a town, Land or region in another language or spelling (`place_alias`, Wikidata CC0,
 * WP-13.5), pointing to the place by its id in the places, `town:<municipality key>` or
 * `land:<ISO code>`, or to a region, `region:<Wikidata item>`, which has no place of its own and
 * leads to its stations; a region's German name is one of its aliases.
 */
export interface AliasRecord {
  readonly name: string;
  readonly language: AliasLanguage;
  readonly placeId: string;
  /**
   * The label of a town abroad in that language (`abroad:<Wikidata item>`), its name there
   * rather than an alias: found as a name typed, not scaled down.
   */
  readonly asName?: boolean;
}

/**
 * The places a station lies in, its town by the municipality key of its warn cell (`area_place`
 * inside or nearest) and the regions holding that town, with its zoom tier (`station_tier`, 1 to
 * 4, null without a tier row), both of the search's timetable version; `nearPlaceIds` are the
 * towns of the cells within 250 m of it (`area_place` near), whose stations it joins after their own.
 */
export interface StationPlaceRecord {
  readonly stationId: string;
  readonly placeIds: readonly string[];
  readonly nearPlaceIds?: readonly string[];
  readonly tier: number | null;
}

/** What the alias tables add to search: the aliases and each station's places. */
export interface AliasSearchData {
  readonly aliases: readonly AliasRecord[];
  readonly stationPlaces: readonly StationPlaceRecord[];
}

export interface SearchData extends TimetableSearchData {
  readonly places: readonly PlaceRecord[];
  readonly aliases?: readonly AliasRecord[];
  readonly stationPlaces?: readonly StationPlaceRecord[];
}

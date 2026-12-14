import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import type { SearchTrain } from "@gerlines/schema/search";
import type {
  AliasLanguage,
  AliasSearchData,
  LineRecord,
  PlaceRecord,
  SearchData,
  StationRecord,
  TrainRecord,
} from "./records.ts";
import { trainTitle } from "./timetable-source.ts";

type Category = SearchTrain["category"];

/** Name, the other names search finds it by, EVA number, trains a day. */
type StationRow = readonly [string, readonly string[], number | null, number];
/** Product, train number, line, category, operator (index), foreign, departure and duration in minutes. */
type TrainRow = readonly [
  string | null,
  string | null,
  string | null,
  Category,
  number,
  0 | 1,
  number,
  number,
];
/** Id, name, product, category, operator (index), trains a day. */
type LineRow = readonly [string, string, string | null, Category, number, number];
/** Id, type, German name, English and Polish name when they differ (else null), rank. */
type PlaceRow = readonly [
  string,
  PlaceRecord["type"],
  string,
  string | null,
  string | null,
  number,
];

/**
 * What the ranking of search reads from one national day, in a compact form for a committed
 * fixture: names, numbers, products, operators and volumes. Positions, boxes, routes and ids are
 * left out, so the records it gives back carry made up ids and positions.
 */
export interface GoldenCorpusFile {
  readonly about: string;
  readonly serviceDate: string;
  readonly timetableVersion: string;
  readonly operators: readonly string[];
  readonly stations: readonly StationRow[];
  readonly trains: readonly TrainRow[];
  readonly lines: readonly LineRow[];
  readonly places: readonly PlaceRow[];
}

const MINUTE_MS = 60_000;
const NOWHERE = { stopPlaceId: "00000000-0000-5000-8000-000000000000", name: "unknown" };

export function corpusId(kind: number, n: number): string {
  return `00000000-0000-5000-8${kind.toString(16).padStart(3, "0")}-${n.toString(16).padStart(12, "0")}`;
}

function differs(name: string, german: string): string | null {
  return name === german ? null : name;
}

export function encodeCorpus(data: SearchData, about: string): GoldenCorpusFile {
  const operators: string[] = [];
  const operatorAt = new Map<string, number>();
  const operator = (name: string | null): number => {
    const key = name ?? "";
    let at = operatorAt.get(key);
    if (at === undefined) {
      at = operators.push(key) - 1;
      operatorAt.set(key, at);
    }
    return at;
  };
  const dayStart = Date.parse(`${data.serviceDate}T00:00:00Z`);
  return {
    about,
    serviceDate: data.serviceDate,
    timetableVersion: data.timetableVersion,
    operators,
    stations: data.stations.map((s) => [s.name, s.otherNames ?? [], s.eva, s.trainsToday]),
    trains: data.trains.map((t) => {
      const departure = Date.parse(t.departure);
      return [
        t.productName,
        t.trainNumber,
        t.line,
        t.category,
        operator(t.operator),
        t.foreign ? 1 : 0,
        Math.round((departure - dayStart) / MINUTE_MS),
        Math.round((Date.parse(t.arrival) - departure) / MINUTE_MS),
      ];
    }),
    lines: data.lines.map((l) => [
      l.id,
      l.line,
      l.productName,
      l.category,
      operator(l.operator),
      l.trainsToday,
    ]),
    places: data.places.map((p) => [
      p.id,
      p.type,
      p.names.de,
      differs(p.names.en, p.names.de),
      differs(p.names.pl, p.names.de),
      p.rank,
    ]),
  };
}

export function decodeCorpus(file: GoldenCorpusFile): SearchData {
  const operator = (at: number): string | null => file.operators[at] || null;
  const dayStart = Date.parse(`${file.serviceDate}T00:00:00Z`);
  const stations: StationRecord[] = file.stations.map(([name, otherNames, eva, trains], n) => ({
    id: corpusId(1, n),
    name,
    otherNames,
    lon: 10,
    lat: 51,
    eva,
    dhid: null,
    lines: [],
    trainsToday: trains,
  }));
  const trains: TrainRecord[] = file.trains.map((row, n) => {
    const [productName, trainNumber, line, category, by, foreign, departure, duration] = row;
    const departureMs = dayStart + departure * MINUTE_MS;
    return {
      id: corpusId(2, n),
      title: trainTitle({ productName, trainNumber, line, category }) ?? "unknown",
      productName,
      trainNumber,
      line,
      category,
      foreign: foreign === 1,
      operator: operator(by),
      origin: NOWHERE,
      destination: NOWHERE,
      departure: new Date(departureMs).toISOString(),
      arrival: new Date(departureMs + duration * MINUTE_MS).toISOString(),
      serviceDate: file.serviceDate,
    };
  });
  const lines: LineRecord[] = file.lines.map(([id, line, productName, category, by, trains]) => ({
    id,
    line,
    productName,
    category,
    operator: operator(by),
    trainsToday: trains,
    bbox: [10, 51, 10, 51],
  }));
  const places: PlaceRecord[] = file.places.map(([id, type, de, en, pl, rank]) => ({
    id,
    type,
    names: { en: en ?? de, de, pl: pl ?? de },
    region: null,
    landCode: null,
    lon: 10,
    lat: 51,
    bbox: null,
    rank,
  }));
  return {
    serviceDate: file.serviceDate,
    timetableVersion: file.timetableVersion,
    stations,
    trains,
    lines,
    places,
  };
}

export function writeCorpus(file: GoldenCorpusFile | AliasCorpusFile): Buffer {
  return gzipSync(`${JSON.stringify(file)}\n`, { level: 9 });
}

/** The corpus with the alias file of the same day added when one is given (WP-13.5). */
export function readCorpus(path: string, aliasesPath?: string): SearchData {
  const data = decodeCorpus(JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")));
  if (aliasesPath === undefined) return data;
  const aliases: AliasCorpusFile = JSON.parse(
    gunzipSync(readFileSync(aliasesPath)).toString("utf8"),
  );
  return withAliasCorpus(data, aliases);
}

/** Name, language, place id. */
type AliasRow = readonly [string, AliasLanguage, string];
/** Station number in the corpus, place ids, tier (0 for none), place ids of the near band. */
type StationPlaceRow = readonly [number, readonly string[], number, readonly string[]];

/**
 * What the alias tables add to the corpus: the kept aliases, a region's German name among them,
 * and for each corpus station by its number, its town, regions and tier in the same timetable version.
 */
export interface AliasCorpusFile {
  readonly about: string;
  readonly aliases: readonly AliasRow[];
  readonly stationPlaces: readonly StationPlaceRow[];
}

export function encodeAliasCorpus(
  data: AliasSearchData,
  stationNumber: ReadonlyMap<string, number>,
  about: string,
): AliasCorpusFile {
  return {
    about,
    aliases: data.aliases.map((a) => [a.name, a.language, a.placeId]),
    stationPlaces: data.stationPlaces.flatMap((s) => {
      const n = stationNumber.get(s.stationId);
      return n === undefined ? [] : [[n, s.placeIds, s.tier ?? 0, s.nearPlaceIds ?? []] as const];
    }),
  };
}

/** The alias file added to the day it was built for: station numbers are places in its station list. */
export function withAliasCorpus(data: SearchData, file: AliasCorpusFile): SearchData {
  return {
    ...data,
    aliases: file.aliases.map(([name, language, placeId]) => ({ name, language, placeId })),
    stationPlaces: file.stationPlaces.flatMap(([n, placeIds, tier, nearPlaceIds]) => {
      const station = data.stations[n];
      if (station === undefined) return [];
      const near = nearPlaceIds.length > 0 ? { nearPlaceIds } : {};
      return [{ stationId: station.id, placeIds, ...near, tier: tier === 0 ? null : tier }];
    }),
  };
}

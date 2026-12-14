import { wordsOf } from "./fold.ts";
import table from "./foreign-places.json" with { type: "json" };
import type { AliasRecord, StationPlaceRecord, StationRecord } from "./records.ts";

/** The label languages asked of Wikidata: the three of the app and those of the stations abroad. */
export const FOREIGN_LABEL_LANGUAGES = [
  "de",
  "en",
  "pl",
  "cs",
  "da",
  "fr",
  "hr",
  "hu",
  "it",
  "lb",
  "nb",
  "nl",
  "sk",
  "sl",
  "sv",
  "mul",
] as const;

const APP_LANGUAGES = ["de", "en", "pl"] as const;
type AppLanguage = (typeof APP_LANGUAGES)[number];

/**
 * A town abroad with a station in the timetable (Wikidata, CC0): the names its stations begin
 * with, in its own language or the German one the timetable uses (Praha, Strasbourg, Kopenhagen),
 * and its labels in German, English and Polish where they differ from those (Prag, Prague, Praga).
 */
export interface ForeignPlace {
  readonly item: string;
  readonly local: readonly string[];
  readonly names: Readonly<Partial<Record<AppLanguage, string>>>;
}

/** The committed table of `foreign-places-build.ts`. */
export const FOREIGN_PLACES: readonly ForeignPlace[] = table.places;

export interface ForeignPlaceLinks {
  readonly aliases: readonly AliasRecord[];
  readonly stationPlaces: readonly StationPlaceRecord[];
}

const GERMAN_EVA = "80";

/** An EVA number of a station outside Germany: its first two digits are the UIC code of another country. */
export function abroadByEva(eva: number | null): boolean {
  return eva !== null && !String(eva).startsWith(GERMAN_EVA);
}

/**
 * Whether a station lies abroad: by its EVA number, else by a DHID outside Germany, else, with
 * neither, when no town in Germany holds it.
 */
function abroad(station: StationRecord, placed: ReadonlySet<string>): boolean {
  if (station.eva !== null) return abroadByEva(station.eva);
  if (station.dhid !== null) return !station.dhid.startsWith("de:");
  return !placed.has(station.id);
}

export function foreignPlaceId(item: string): string {
  return `abroad:${item}`;
}

function startsWithWords(words: readonly string[], start: readonly string[]): boolean {
  return (
    start.length > 0 &&
    start.length <= words.length &&
    start.every((word, at) => words[at] === word)
  );
}

function holdsRun(words: readonly string[], run: readonly string[]): boolean {
  return words.some((_, at) => startsWithWords(words.slice(at), run));
}

/** Words of an administrative unit's label (Gemeinde Lund, Kanton Zürich): not a name of the town. */
const ADMIN_WORDS = new Set(
  (
    "gmina gemeinde stadtgemeinde kommune kommun municipality kanton canton bezirk district powiat " +
    "okreg arrondissement voivodeship region county lan province provinz kreis landkreis"
  ).split(" "),
);
/** A trailing disambiguation part: (Szwajcaria), , Silesian Voivodeship, / Königgrätz, [Bunzlau]. */
const DISAMBIGUATION = /\s*(?:\([^)]*\)|\[[^\]]*\]|,.*|\s\/\s.*)$/u;

/**
 * A label in German, English or Polish kept as a name of the town: without its disambiguation part,
 * not the name of an administrative unit, and neither one of the names its stations begin with nor
 * a longer form holding one (Klagenfurt am Wörthersee, Brig-Glis).
 */
export function keptLabel(label: string, localNames: readonly string[]): string | null {
  const name = label.replace(DISAMBIGUATION, "").trim();
  const words = wordsOf(name);
  if (words.length === 0 || isUnitLabel(name)) return null;
  const compact = words.join("");
  for (const localName of localNames) {
    const own = wordsOf(localName);
    if (own.join("") === compact || holdsRun(words, own)) return null;
  }
  return name;
}

/** Whether a German or English label names an administrative unit (Kanton Zürich, Gemeinde Lund). */
export function isUnitLabel(label: string): boolean {
  return wordsOf(label.replace(DISAMBIGUATION, "")).some((word) => ADMIN_WORDS.has(word));
}

/**
 * The town of a station abroad among its administrative areas (Wikidata P131, nearest level
 * first): the nearest area that is no administrative unit (`unitOf`, by its German or English
 * label) with a label, in any language asked, that the station's name begins with as whole words
 * (Prague for Praha hlavni nadrazi, whose own area is Prague 2), the longest label within a level;
 * with the labels the station's names begin with, null when none does.
 */
export function townOf(
  stationNames: readonly string[],
  levels: readonly (readonly string[])[],
  labelsOf: (item: string) => readonly string[],
  unitOf: (item: string) => boolean = () => false,
): { item: string; local: string[] } | null {
  const names = stationNames.map(wordsOf);
  const begins = (label: string) => names.some((name) => startsWithWords(name, wordsOf(label)));
  const longestBegun = (item: string) =>
    Math.max(0, ...labelsOf(item).map((label) => (begins(label) ? wordsOf(label).length : 0)));
  for (const level of levels) {
    let chosen: { item: string; length: number } | undefined;
    for (const item of level.filter((area) => !unitOf(area))) {
      const length = longestBegun(item);
      if (length > (chosen?.length ?? 0)) chosen = { item, length };
    }
    if (chosen !== undefined) {
      return { item: chosen.item, local: labelsOf(chosen.item).filter(begins) };
    }
  }
  return null;
}

/**
 * The stations abroad each foreign place holds, by a name of the station that begins with one of
 * the place's own names as whole words (Praha hlavni nadrazi, not Wiener Neustadt for Wien), the
 * longest such name deciding between two places; and the place's labels, found as names.
 */
interface LocalName {
  readonly words: readonly string[];
  readonly placeId: string;
}

function localNamesByFirstWord(places: readonly ForeignPlace[]): Map<string, LocalName[]> {
  const byFirstWord = new Map<string, LocalName[]>();
  for (const place of places) {
    for (const name of place.local) {
      const words = wordsOf(name);
      const first = words[0];
      if (first === undefined) continue;
      const held = byFirstWord.get(first) ?? [];
      held.push({ words, placeId: foreignPlaceId(place.item) });
      byFirstWord.set(first, held);
    }
  }
  return byFirstWord;
}

/** The longest own name of a place that a name of the station begins with. */
function longestLocalName(
  station: StationRecord,
  byFirstWord: ReadonlyMap<string, readonly LocalName[]>,
): LocalName | undefined {
  let found: LocalName | undefined;
  for (const name of [station.name, ...(station.otherNames ?? [])]) {
    const words = wordsOf(name);
    for (const local of byFirstWord.get(words[0] ?? "") ?? []) {
      const longer = local.words.length > (found?.words.length ?? 0);
      if (longer && startsWithWords(words, local.words)) found = local;
    }
  }
  return found;
}

export function foreignPlaceLinks(
  places: readonly ForeignPlace[],
  stations: readonly StationRecord[],
  stationPlaces: readonly StationPlaceRecord[],
): ForeignPlaceLinks {
  const byFirstWord = localNamesByFirstWord(places);
  if (byFirstWord.size === 0) return { aliases: [], stationPlaces: [] };
  const placed = new Set(
    stationPlaces.filter((link) => link.placeIds.length > 0).map((link) => link.stationId),
  );
  const links: StationPlaceRecord[] = [];
  const linked = new Set<string>();
  for (const station of stations) {
    const found = abroad(station, placed) ? longestLocalName(station, byFirstWord) : undefined;
    if (found === undefined) continue;
    links.push({ stationId: station.id, placeIds: [found.placeId], tier: null });
    linked.add(found.placeId);
  }
  const aliases = places.flatMap((place) => {
    const placeId = foreignPlaceId(place.item);
    if (!linked.has(placeId)) return [];
    return APP_LANGUAGES.flatMap((language) => {
      const name = place.names[language];
      return name === undefined ? [] : [{ name, language, placeId, asName: true } as const];
    });
  });
  return { aliases, stationPlaces: links };
}

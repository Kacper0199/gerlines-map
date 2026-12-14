import {
  SEARCH_LIMIT_MAX,
  type SearchKind,
  type SearchLocale,
  type SearchResult,
  type SearchStation,
} from "@gerlines/schema/search";
import { monotonicNow } from "../monotonic.ts";
import { allowedEdits, editDistance } from "./edits.ts";
import { compactOf, foldText, withOtherForms, wordsOf } from "./fold.ts";
import {
  abroadByEva,
  FOREIGN_PLACES,
  type ForeignPlace,
  foreignPlaceLinks,
} from "./foreign-places.ts";
import type {
  AliasRecord,
  LineRecord,
  PlaceRecord,
  SearchData,
  StationPlaceRecord,
  StationRecord,
  StopIdRecord,
  TrainRecord,
  TripProductMatch,
  TripRunMatch,
} from "./records.ts";
import {
  mapSliced,
  nextTurn,
  type Pause,
  runNow,
  runSliced,
  SLICE_SIZE,
  type SlicedJob,
} from "./slices.ts";
import { hasKind, type KindQuery, kindQuery, nameKinds } from "./station-kinds.ts";
import { TermIndex } from "./term-index.ts";

interface Text {
  readonly full: string;
  readonly tokens: readonly string[];
  readonly compact: string;
  /** The words of the name, without the other forms of its abbreviations. */
  readonly words: number;
}

interface Query {
  readonly full: string;
  readonly tokens: readonly string[];
  readonly compact: string;
  readonly digits: boolean;
  /** Short words left out because they matched nothing (Hfb), still a hint when one typo away. */
  readonly hints?: readonly string[];
  /** The most typos a match may hold in all; without it, only each word's own limit applies. */
  readonly typos?: number;
  /** The query as typed, in lower case with its diacritics (Wiedeń), when it was typed. */
  readonly spelled?: string;
}

export interface SearchOptions {
  readonly limit: number;
  readonly locale: SearchLocale;
  readonly nowMs?: number;
  readonly kinds?: readonly SearchKind[];
}

const MATCH = {
  exact: 100,
  partialPrefix: 80,
  wholeWords: 75,
  otherName: 72,
  compactPrefix: 70,
  words: 60,
  inside: 30,
} as const;
/**
 * A name found through typos scores the match it would be without them (the whole name, whole
 * words, or words begun) scaled by 0.55, 8 less for each typo: at most 47, below the whole name,
 * its start and whole words (75 and up), so among those the order its corrected words would have.
 * It is not a separate band: with the importance bonuses a busy station found through a typo can
 * pass a quiet one whose words were only begun (60), and it passes a word found inside a longer
 * one (30).
 */
const FUZZY = { scale: 0.55, edit: 8 } as const;
/** The highest match, before bonuses, a name found through typos can reach (47 times 10). */
const FUZZY_CEILING = (MATCH.exact * FUZZY.scale - FUZZY.edit) * 10;
/**
 * A record that also holds a word one typo from a left-out short word gains the gap between an
 * exact and a whole-word match, so "Köln Hfb" answers Köln Hbf before the town.
 */
const HINT_BONUS = (MATCH.exact - MATCH.wholeWords) * 10;
/**
 * A district-free city or a Land (rank 2 and 3, 121 places) whose name is typed out but for a few
 * letters ranks as if typed in full, 2 less per letter, so the list stays put while it is typed.
 */
const COMPLETION_STEP = 2;
/**
 * A place found through an alias (WP-13.5) scores 0.7 of the match its alias earns, 700 for an
 * alias typed in full: below a name or whole words of a name typed as written (750 and up) and
 * above every name found through typos (at most 470 before bonuses, 610 with them). The stations of
 * the alias's town or region follow it when the alias is typed in full, 50 lower, then 10 less per
 * tier step (no tier counts as 5),
 * with the main-station bonus a station gets when its town is typed (München Hbf before München
 * Ost) and the busier first within a tier; the stations of the near band (a cell within 250 m)
 * come after the town's own. Words typed beside an alias pick among those stations (Monachium Hbf).
 */
const ALIAS = { scale: 0.7, below: 50, tierStep: 10, noTier: 5, volume: 2 } as const;
/** The stations of a place an alias adds at most, as many as an answer can hold. */
const ALIAS_STATIONS = SEARCH_LIMIT_MAX;
const COMPLETION_RANK = 2;
const PER_KIND_CAP: Readonly<Record<SearchKind, number>> = {
  station: 5,
  train: 5,
  line: 3,
  place: 3,
};
const LINE_WEIGHT = 6;
const NUMBER_EXACT = 950;
const NUMBER_PREFIX = 500;
const EVA_EXACT = 900;
const MIN_INSIDE_LENGTH = 3;
const SOON_MS = 2 * 3_600_000;
const RUNNING_BONUS = 40;
const SOON_BONUS = 25;
const LATER_BONUS = 10;
const PLACE_RANK_BONUS = 15;
const STATION_VOLUME = 30;
const MAIN_STATION_BONUS = 40;
const MIN_LETTERS = 2;
const CACHE_TTL_MS = 60_000;
const CACHE_SIZE = 500;
/** A word this rare is selective enough to collect the candidates from without looking further. */
const RARE_ENOUGH = 256;
const LETTERS = /^\p{L}+$/u;
const DIGITS = /^\d+$/;
/**
 * Folded words that give a town's status before its name, and any word ending in stadt or gemeinde
 * (Lutherstadt, Einheitsgemeinde): a query that finds nothing is asked again without those it
 * starts with (Hansestadt Stralsund, Free and Hanseatic City of Hamburg), as the alias table drops
 * such forms (place_aliases.py, TITLE_WORDS).
 */
const TITLE_WORDS = new Set(
  (
    "stadt stadtkreis hanse universitats markt gemeinde amt kreisfreie grosse freistaat freie und " +
    "land flecken deutschland germany city town municipality university hanseatic imperial " +
    "federal free mixed state and of"
  ).split(" "),
);
const TITLE_ENDINGS = ["stadt", "gemeinde"];

type Texts = (value: string) => Text;

/**
 * The tokens of a one-word name, holding the folded name itself rather than an equal copy, so the
 * 60,000 names of a day keep one string each (memory, not behaviour).
 */
function sharingFull(tokens: string[], full: string): string[] {
  return tokens.length === 1 && tokens[0] === full ? [full] : tokens;
}

function textOf(value: string): Text {
  const words = wordsOf(value);
  const full = foldText(value);
  return {
    full,
    tokens: sharingFull(withOtherForms(words), full),
    compact: full.includes(" ") ? full.replaceAll(" ", "") : full,
    words: words.length,
  };
}

/** Text of a name, the same object for the same name within one build (trains share titles and lines). */
function sharedTexts(): Texts {
  const held = new Map<string, Text>();
  return (value) => {
    let text = held.get(value);
    if (text === undefined) {
      text = textOf(value);
      held.set(value, text);
    }
    return text;
  };
}

function queryOfWords(tokens: readonly string[]): Query | null {
  const full = tokens.join(" ");
  const compact = tokens.join("");
  if (compact === "" || (!/\d/.test(compact) && compact.length < MIN_LETTERS)) return null;
  return { full, tokens, compact, digits: DIGITS.test(compact) };
}

function queryOf(value: string): Query | null {
  const query = queryOfWords(wordsOf(value));
  if (query === null) return null;
  const full = foldText(value);
  return { ...query, full, compact: full.replaceAll(" ", ""), spelled: spelledOf(value) };
}

/** A name in lower case with its diacritics kept, its spaces made single. */
function spelledOf(value: string): string {
  return value.normalize("NFC").toLowerCase().trim().split(/\s+/u).join(" ");
}

function titleWord(word: string): boolean {
  return (
    TITLE_WORDS.has(word) ||
    TITLE_ENDINGS.some((ending) => word.endsWith(ending) && word.length > ending.length)
  );
}

/** The query without the title words it starts with, null when it starts with none or is all. */
function withoutLeadingTitle(query: Query): Query | null {
  let first = 0;
  while (first < query.tokens.length - 1 && titleWord(query.tokens[first] as string)) first += 1;
  return first === 0 ? null : queryOfWords(query.tokens.slice(first));
}

function everyWordStarts(query: readonly string[], words: readonly string[]): boolean {
  const used = new Set<number>();
  for (const part of query) {
    const at = words.findIndex((word, i) => !used.has(i) && word.startsWith(part));
    if (at < 0) return false;
    used.add(at);
  }
  return true;
}

function wholeWords(query: readonly string[], words: readonly string[]): boolean {
  return query.every((part) => words.includes(part));
}

interface WordMatch {
  readonly at: number;
  readonly edits: number;
  /** The typed word is the start of the name's word. */
  readonly begun: boolean;
}

function typos(part: string, word: string, allowed: number): number {
  if (word === part || word.startsWith(part)) return 0;
  return allowed === 0 ? 1 : editDistance(part, word, allowed);
}

/** The free word of the name closest to a typed word, null when none is within its typos. */
function closestWord(part: string, text: Text, used: ReadonlySet<number>): WordMatch | null {
  const allowed = allowedEdits(part);
  let found: WordMatch | null = null;
  for (let at = 0; at < text.tokens.length && found?.edits !== 0; at += 1) {
    const word = text.tokens[at] as string;
    if (used.has(at)) continue;
    const edits = typos(part, word, allowed);
    if (edits <= allowed && (found === null || edits < found.edits)) {
      found = { at, edits, begun: word !== part && word.startsWith(part) };
    }
  }
  return found;
}

/**
 * Every typed word meets a word of its own in the name: equal, as its start, or within the typos
 * its length allows (a swap of two letters is one). Scored as FUZZY describes.
 */
function fuzzyScore(query: Query, text: Text): number {
  if (query.typos === 0) return 0;
  const used = new Set<number>();
  let edits = 0;
  let begun = false;
  for (const part of query.tokens) {
    const match = closestWord(part, text, used);
    if (match === null) return 0;
    used.add(match.at);
    edits += match.edits;
    begun ||= match.begun;
  }
  if (edits === 0 || edits > (query.typos ?? edits)) return 0;
  const corrected = begun
    ? MATCH.words
    : query.tokens.length >= text.words
      ? MATCH.exact
      : MATCH.wholeWords;
  return Math.max(1, corrected * FUZZY.scale - FUZZY.edit * edits);
}

/** Whether every hint is one typo or less from a word of the names. */
function hinted(query: Query, texts: readonly (Text | null)[]): number {
  const hints = query.hints;
  if (hints === undefined || hints.length === 0) return 0;
  const near = (hint: string) =>
    texts.some((text) => text?.tokens.some((word) => editDistance(hint, word, 1) <= 1));
  return hints.every(near) ? HINT_BONUS : 0;
}

/**
 * How well one name answers the query, 0 when it does not. A typed whole word scores the same at
 * the start of a name as anywhere in it, so busy stations that name their town later still lead.
 */
function textScore(query: Query, text: Text): number {
  if (text.full === query.full || text.compact === query.compact) return MATCH.exact;
  if (wholeWords(query.tokens, text.tokens)) return MATCH.wholeWords;
  if (text.full.startsWith(query.full)) return MATCH.partialPrefix;
  if (text.compact.startsWith(query.compact)) return MATCH.compactPrefix;
  if (everyWordStarts(query.tokens, text.tokens)) return MATCH.words;
  if (query.full.length >= MIN_INSIDE_LENGTH && text.full.includes(query.full)) {
    return MATCH.inside;
  }
  return fuzzyScore(query, text);
}

function best(query: Query, texts: readonly Text[]): number {
  let score = 0;
  for (const text of texts) score = Math.max(score, textScore(query, text));
  return score;
}

/**
 * A station matches by its shown name, or by a name it is not shown with (its timetable name, DB's
 * name) scored below a whole word of the shown name, so "Ostbahnhof" leads to Berlin Ostbahnhof
 * before München Ost and "Hauptbahnhof" pins no single town.
 */
function stationMatch(query: Query, station: IndexedStation): number {
  return Math.max(
    best(query, station.texts),
    Math.min(best(query, station.otherTexts), MATCH.otherName),
  );
}

/** A city's name typed out but for a few letters (Münch) scores close to the full name. */
function placeMatch(query: Query, place: Indexed<PlaceRecord>): number {
  const completes = place.record.rank >= COMPLETION_RANK;
  let score = 0;
  for (const text of place.texts) {
    let match = textScore(query, text);
    if (completes && match === MATCH.partialPrefix) {
      const missing = text.full.length - query.full.length;
      match = Math.max(match, MATCH.exact - COMPLETION_STEP * missing);
    }
    score = Math.max(score, match);
  }
  return score;
}

/**
 * A line named in full with words of its operator (S5 Hannover for the S5 of S-Bahn Hannover), so
 * one of the lines that share a name can be asked for.
 */
function operatorMatch(query: Query, line: IndexedLine): number {
  if (line.operator === null) return 0;
  const rest = [...query.tokens];
  for (const word of line.name.tokens) {
    const at = rest.indexOf(word);
    if (at < 0) return 0;
    rest.splice(at, 1);
  }
  if (rest.length === 0) return 0;
  const left = queryOfWords(rest);
  if (left === null) return 0;
  return everyWordStarts(left.tokens, line.operator.tokens) || fuzzyScore(left, line.operator) > 0
    ? MATCH.words
    : 0;
}

function volumeBonus(count: number, weight: number): number {
  return Math.log10(count + 1) * weight;
}

interface Indexed<T> {
  readonly record: T;
  readonly texts: readonly Text[];
}

interface IndexedStation extends Indexed<StationRecord> {
  readonly otherTexts: readonly Text[];
  readonly eva: string | null;
  readonly main: number;
  /** The kinds its name words mark (station-kinds.ts): main station, airport. */
  readonly kinds: number;
}

/** Kept small: about 45,000 a day. */
interface IndexedTrain {
  readonly record: TrainRecord;
  /** Null when the title is the line. */
  readonly title: Text | null;
  readonly product: Text | null;
  /** Product and number run together (re73724). */
  readonly service: string | null;
  readonly number: string | null;
  readonly line: Text | null;
}

interface IndexedLine extends Indexed<LineRecord> {
  readonly order: string;
  readonly name: Text;
  readonly operator: Text | null;
}

interface Scored {
  /** The match before the importance bonuses. */
  readonly match: number;
  /** The alias the record was found through, shown with it. */
  readonly foundAs?: string;
  readonly score: number;
  readonly order: string;
  /** The record's id, the last tie break, so twins (two Berlin Hbf) keep one order. */
  readonly id: string;
  readonly kind: SearchKind;
  readonly at: number;
}

function text(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function ranked(a: Scored, b: Scored): number {
  return b.score - a.score || text(a.order, b.order) || text(a.id, b.id);
}

/** Both lists, each record once at the better of its scores. */
function withBetter(scored: readonly Scored[], more: readonly Scored[]): Scored[] {
  const merged = [...scored];
  const at = new Map(scored.map((entry, n) => [`${entry.kind} ${entry.at}`, n]));
  for (const entry of more) {
    const held = at.get(`${entry.kind} ${entry.at}`);
    if (held === undefined) merged.push(entry);
    else if ((merged[held] as Scored).score < entry.score) merged[held] = entry;
  }
  return merged;
}

export interface SearchIndexOptions {
  readonly cacheNow?: () => number;
  /** The towns abroad whose labels lead to their stations; the committed table when not given. */
  readonly foreignPlaces?: readonly ForeignPlace[];
}

export interface SearchIndexBuildOptions extends SearchIndexOptions {
  readonly pause?: Pause;
  readonly sliceSize?: number;
}

interface IndexedAlias {
  readonly record: AliasRecord;
  readonly text: Text;
  /** The words of the alias as typed, without the other forms of abbreviations. */
  readonly words: readonly string[];
  /** The place it names, its number among the places; undefined for a region, which has none. */
  readonly place: number | undefined;
  /**
   * For the label of a town abroad that folds like a name of a place or station in Germany
   * (Karlsbad, Reichenberg, Rom, Wiedeń like Wieden): the label as spelled when no such name is
   * spelled the same (wiedeń), else null; undefined when it folds like none.
   */
  readonly collides?: string | null;
}

/**
 * What an alias's match is scaled by: ALIAS.scale, or 1 for the label of a town abroad in the
 * language asked in (Prague in English, Wiedeń in Polish), which is the town's name there. In
 * another language it ranks as an alias, so the Polish Strasburg stays below the town Strasburg
 * (Uckermark) for a German query; and a label that folds like a name in Germany ranks as an alias
 * too (Karlsbad keeps the town Karlsbad's stations before Karlovy Vary), unless it is typed as
 * spelled and no name in Germany is spelled so (Wiedeń, but not Wieden).
 */
function aliasScale(alias: IndexedAlias, locale: SearchLocale, query: Query): number {
  if (alias.record.asName !== true || alias.record.language !== locale) return ALIAS.scale;
  if (alias.collides === undefined) return 1;
  return alias.collides !== null && alias.collides === query.spelled ? 1 : ALIAS.scale;
}

/**
 * The labels of towns abroad marked where they fold like a name of a place or station in Germany
 * (`IndexedAlias.collides`).
 */
function withCollisions(
  aliases: readonly IndexedAlias[],
  stations: readonly IndexedStation[],
  places: readonly Indexed<PlaceRecord>[],
): IndexedAlias[] {
  const labels = new Set(
    aliases.filter((alias) => alias.record.asName === true).map((alias) => alias.text.full),
  );
  if (labels.size === 0) return [...aliases];
  const spelledAs = new Map<string, Set<string>>();
  const note = (text: Text | undefined, name: string) => {
    if (text === undefined || !labels.has(text.full)) return;
    const held = spelledAs.get(text.full) ?? new Set<string>();
    held.add(spelledOf(name));
    spelledAs.set(text.full, held);
  };
  for (const { record, texts } of places) {
    for (const [at, name] of [...new Set(Object.values(record.names))].entries()) {
      note(texts[at], name);
    }
  }
  for (const { record, texts, otherTexts } of stations) {
    note(texts[0], record.name);
    for (const [at, name] of (record.otherNames ?? []).entries()) note(otherTexts[at], name);
  }
  return aliases.map((alias) => {
    const spelled = alias.record.asName === true ? spelledAs.get(alias.text.full) : undefined;
    if (spelled === undefined) return alias;
    const own = spelledOf(alias.record.name);
    return { ...alias, collides: spelled.has(own) ? null : own };
  });
}

/**
 * The stations of each town or region by its id, its own first and those of its near band after
 * them, each part by tier, then the busiest, then by name.
 */
interface PlaceStations {
  readonly stationsOf: ReadonlyMap<string, readonly number[]>;
  /** Where the near band starts in each place's list. */
  readonly nearFrom: ReadonlyMap<string, number>;
  /** Tier of each station by station number, 0 when it has none. */
  readonly tiers: Uint8Array;
}

/** The prepared names of one day's records and their terms, made once when the index is built. */
interface PreparedRecords {
  readonly stations: readonly IndexedStation[];
  readonly trains: readonly IndexedTrain[];
  readonly lines: readonly IndexedLine[];
  readonly places: readonly Indexed<PlaceRecord>[];
  readonly terms: TermIndex;
  readonly aliases: readonly IndexedAlias[];
  readonly aliasTerms: TermIndex;
  readonly placeStations: PlaceStations;
}

function numberMatch(query: Query, number: string | null): number {
  if (!query.digits || number === null) return 0;
  if (number === query.compact) return NUMBER_EXACT;
  return query.compact.length >= 3 && number.startsWith(query.compact) ? NUMBER_PREFIX : 0;
}

function trainMatch(query: Query, train: IndexedTrain): number {
  return Math.max(
    train.title === null ? 0 : textScore(query, train.title) * 10,
    train.service === query.compact ? MATCH.exact * 10 : 0,
    numberMatch(query, train.number),
    train.line === null ? 0 : textScore(query, train.line) * LINE_WEIGHT,
  );
}

function timeBonus(train: IndexedTrain, nowMs: number | undefined): number {
  if (nowMs === undefined) return 0;
  const departureMs = Date.parse(train.record.departure);
  if (departureMs <= nowMs && nowMs <= Date.parse(train.record.arrival)) return RUNNING_BONUS;
  if (departureMs > nowMs) {
    return departureMs - nowMs <= SOON_MS ? SOON_BONUS : LATER_BONUS;
  }
  return 0;
}

function rowOrder(a: StopIdRecord, b: StopIdRecord): number {
  const seen = (b.seenMs ?? Number.NEGATIVE_INFINITY) - (a.seenMs ?? Number.NEGATIVE_INFINITY);
  if (seen !== 0) return seen;
  const patterns = (b.patterns ?? 0) - (a.patterns ?? 0);
  if (patterns !== 0) return patterns;
  return a.stopId < b.stopId ? -1 : a.stopId > b.stopId ? 1 : 0;
}

/** Each station's stop point id the router most likely holds: seen latest, then in the most trip patterns. */
function rowsByStation(stopIds: readonly StopIdRecord[]): Map<string, string> {
  const best = new Map<string, StopIdRecord>();
  for (const record of stopIds) {
    if (record.stopPoint !== true) continue;
    const held = best.get(record.stationId);
    if (held === undefined || rowOrder(record, held) < 0) best.set(record.stationId, record);
  }
  return new Map([...best].map(([stationId, record]) => [stationId, record.stopId]));
}

const DHID_BASE = /^([a-z]{2}:[0-9]{5}:[0-9A-Za-z_]+?)(?:_G)*(?::|$)/;

/** The station DHID of a DELFI stop id: `de:09162:100:22:22` and `de:09162:100_G` give `de:09162:100`. */
function dhidBase(stopId: string): string {
  return DHID_BASE.exec(stopId)?.[1] ?? stopId;
}

function stationAnswer({
  otherNames: _searchedOnly,
  lineSources: _blockOnly,
  stopId,
  ...record
}: StationRecord): SearchStation {
  return { kind: "station", ...record, stopId: stopId ?? record.dhid, lines: [...record.lines] };
}

function indexedStation(record: StationRecord): IndexedStation {
  const texts = [textOf(record.name)];
  const otherTexts = (record.otherNames ?? []).map(textOf);
  return {
    record,
    texts,
    otherTexts,
    eva: record.eva === null ? null : String(record.eva),
    main: texts[0]?.tokens.includes("hauptbahnhof") ? MAIN_STATION_BONUS : 0,
    kinds: nameKinds(
      [...texts, ...otherTexts].map((text) => text.tokens),
      abroadByEva(record.eva),
    ),
  };
}

function indexedTrain(record: TrainRecord, texts: Texts): IndexedTrain {
  const line = record.line === null ? null : texts(record.line);
  const title = texts(record.title);
  const product = record.productName === null ? null : texts(record.productName);
  const number = record.trainNumber === null ? null : compactOf(record.trainNumber);
  return {
    record,
    title: line !== null && title.compact === line.compact ? null : title,
    product,
    service: product !== null && number !== null ? product.compact + number : null,
    number,
    line,
  };
}

/** A DB long-distance line is a bare number (ICE 11 is `11`), also found with its product. */
function indexedLine(record: LineRecord, texts: Texts): IndexedLine {
  const name = texts(record.line);
  const withProduct =
    record.productName !== null && DIGITS.test(record.line)
      ? [texts(`${record.productName} ${record.line}`)]
      : [];
  return {
    record,
    name,
    texts: [name, ...withProduct],
    operator: record.operator === null ? null : texts(record.operator),
    order: `${record.line} ${record.operator ?? ""}`,
  };
}

function indexedPlace(record: PlaceRecord): Indexed<PlaceRecord> {
  return { record, texts: [...new Set(Object.values(record.names))].map(textOf) };
}

/** The terms a record is found by: the words of its names and each name of several words run together. */
function* termsOf(texts: readonly (Text | null)[]): Generator<string> {
  for (const text of texts) {
    if (text === null) continue;
    yield* text.tokens;
    if (text.words > 1) yield text.compact;
  }
}

function* stationTerms(station: IndexedStation): Generator<string> {
  yield* termsOf([...station.texts, ...station.otherTexts]);
  if (station.eva !== null) yield station.eva;
}

/**
 * A train's service (RE 73724) is found through its number, so only titles and lines, which many
 * trains share, add their words run together.
 */
function* trainTerms(train: IndexedTrain): Generator<string> {
  yield* termsOf([train.title, train.line]);
  if (train.product !== null) yield* train.product.tokens;
  if (train.number !== null) yield train.number;
}

function* lineTerms(line: IndexedLine): Generator<string> {
  yield* termsOf(line.texts);
  if (line.operator !== null) yield* line.operator.tokens;
}

function* indexing<T>(
  terms: TermIndex,
  items: readonly T[],
  first: number,
  termsOfItem: (item: T) => Iterable<string>,
  size: number,
): SlicedJob<void> {
  for (let at = 0; at < items.length; at += 1) {
    terms.add(first + at, termsOfItem(items[at] as T));
    if ((at + 1) % size === 0 && at + 1 < items.length) yield;
  }
}

function addTo(held: Map<string, number[]>, placeIds: readonly string[], at: number): void {
  for (const placeId of placeIds) {
    const list = held.get(placeId);
    if (list === undefined) held.set(placeId, [at]);
    else list.push(at);
  }
}

function* placeStations(
  stations: readonly IndexedStation[],
  links: readonly StationPlaceRecord[],
  size: number,
): SlicedJob<PlaceStations> {
  const stationAt = new Map(stations.map((station, at) => [station.record.id, at]));
  const tiers = new Uint8Array(stations.length);
  const own = new Map<string, number[]>();
  const near = new Map<string, number[]>();
  let seen = 0;
  for (const { stationId, placeIds, nearPlaceIds, tier } of links) {
    seen += 1;
    if (seen % size === 0) yield;
    const at = stationAt.get(stationId);
    if (at === undefined) continue;
    tiers[at] = tier ?? 0;
    addTo(own, placeIds, at);
    addTo(near, nearPlaceIds ?? [], at);
  }
  yield* sortingByTier(stations, own, tiers, size);
  yield* sortingByTier(stations, near, tiers, size);
  const stationsOf = new Map<string, number[]>();
  const nearFrom = new Map<string, number>();
  for (const placeId of new Set([...own.keys(), ...near.keys()])) {
    const first = own.get(placeId) ?? [];
    stationsOf.set(placeId, [...first, ...(near.get(placeId) ?? [])]);
    nearFrom.set(placeId, first.length);
  }
  return { stationsOf, nearFrom, tiers };
}

/** Each place's stations in tier order, then the busiest, then by name and id. */
function* sortingByTier(
  stations: readonly IndexedStation[],
  stationsOf: ReadonlyMap<string, number[]>,
  tiers: Uint8Array,
  size: number,
): SlicedJob<void> {
  const tierOf = (at: number) => tiers[at] || ALIAS.noTier;
  const order = (a: number, b: number) => {
    const one = (stations[a] as IndexedStation).record;
    const two = (stations[b] as IndexedStation).record;
    return (
      tierOf(a) - tierOf(b) ||
      two.trainsToday - one.trainsToday ||
      text(one.name, two.name) ||
      text(one.id, two.id)
    );
  };
  let sorted = 0;
  for (const held of stationsOf.values()) {
    held.sort(order);
    sorted += held.length;
    if (sorted >= size) {
      sorted = 0;
      yield;
    }
  }
}

/**
 * The aliases search uses: those of a place in the places (a town without a station of the day
 * leads to the place alone) and those of a region that holds a station of the day, each name once
 * per place. An alias that leads to neither is left out.
 */
function* indexedAliases(
  records: readonly AliasRecord[],
  placeAt: ReadonlyMap<string, number>,
  { stationsOf }: PlaceStations,
  size: number,
): SlicedJob<IndexedAlias[]> {
  const held = new Map<string, IndexedAlias>();
  let seen = 0;
  for (const record of records) {
    seen += 1;
    if (seen % size === 0) yield;
    const place = placeAt.get(record.placeId);
    if (record.name.trim() === "" || (place === undefined && !stationsOf.has(record.placeId))) {
      continue;
    }
    const alias = textOf(record.name);
    const key = `${record.placeId} ${alias.full}`;
    if (alias.full === "" || held.has(key)) continue;
    held.set(key, { record, text: alias, words: wordsOf(record.name), place });
  }
  return [...held.values()];
}

function* preparing(
  data: SearchData,
  foreignPlaces: readonly ForeignPlace[],
  size = SLICE_SIZE,
): SlicedJob<PreparedRecords> {
  const texts = sharedTexts();
  const stations = yield* mapSliced(data.stations, indexedStation, size);
  const trains = yield* mapSliced(data.trains, (record) => indexedTrain(record, texts), size);
  const lines = yield* mapSliced(data.lines, (record) => indexedLine(record, texts), size);
  const places = yield* mapSliced(data.places, indexedPlace, size);
  const terms = new TermIndex();
  let first = 0;
  yield* indexing(terms, stations, first, stationTerms, size);
  first += stations.length;
  yield* indexing(terms, trains, first, trainTerms, size);
  first += trains.length;
  yield* indexing(terms, lines, first, lineTerms, size);
  first += lines.length;
  yield* indexing(terms, places, first, (place) => termsOf(place.texts), size);
  const placeAt = new Map(places.map((place, at) => [place.record.id, at]));
  const abroad = foreignPlaceLinks(foreignPlaces, data.stations, data.stationPlaces ?? []);
  const linked = yield* placeStations(
    stations,
    [...abroad.stationPlaces, ...(data.stationPlaces ?? [])],
    size,
  );
  const indexed = yield* indexedAliases(
    [...(data.aliases ?? []), ...abroad.aliases],
    placeAt,
    linked,
    size,
  );
  const aliases = withCollisions(indexed, stations, places);
  const aliasTerms = new TermIndex();
  yield* indexing(aliasTerms, aliases, 0, (alias) => termsOf([alias.text]), size);
  return { stations, trains, lines, places, terms, aliases, aliasTerms, placeStations: linked };
}

/**
 * How well a query names an alias: the alias typed in full, from its start or run together, or
 * all its words in another order, or within typos when every word of it is typed. A word typed that
 * is only one word of a longer alias (Pommern in Anklam/Pommern) does not count, so a name typed as
 * written does not bring up a town whose alias merely holds it.
 */
function aliasMatch(query: Query, alias: IndexedAlias): number {
  const { text } = alias;
  if (text.full === query.full || text.compact === query.compact) return MATCH.exact;
  if (text.full.startsWith(query.full)) return MATCH.partialPrefix;
  if (text.compact.startsWith(query.compact)) return MATCH.compactPrefix;
  if (query.tokens.length < alias.words.length) return 0;
  const match = textScore(query, text);
  return match === MATCH.inside ? 0 : match;
}

/** The query without the words of an alias, when the alias's words were all typed whole and more. */
function restOf(query: Query, alias: IndexedAlias): Query | null {
  const rest = [...query.tokens];
  for (const word of alias.words) {
    const at = rest.indexOf(word);
    if (at < 0) return null;
    rest.splice(at, 1);
  }
  return rest.length === 0 ? null : queryOfWords(rest);
}

function tripRunKey(serviceDate: string, tripKey: string): string {
  return `${serviceDate}|${tripKey}`;
}

function runsByTrip(data: SearchData): {
  runs: Map<string, TripRunMatch>;
  products: Map<string, TripProductMatch>;
} {
  const trains = new Map(data.trains.map((train) => [train.id, train]));
  const runs = new Map<string, TripRunMatch>();
  const products = new Map<string, TripProductMatch>();
  for (const { serviceDate, tripKey, trainId, product = null, firstDepartureS } of data.tripRuns ??
    []) {
    const train = trains.get(trainId);
    if (!train) continue;
    runs.set(tripRunKey(serviceDate, tripKey), {
      tripInstanceId: train.id,
      departure: train.departure,
      arrival: train.arrival,
      trainNumber: train.trainNumber,
      product,
    });
    if (product !== null && firstDepartureS !== undefined) {
      products.set(tripKey, { product, trainNumber: train.trainNumber, firstDepartureS });
    }
  }
  for (const { tripKey, trainNumber, product, firstDepartureS } of data.tripProducts ?? []) {
    if (!products.has(tripKey)) products.set(tripKey, { product, trainNumber, firstDepartureS });
  }
  return { runs, products };
}

interface Lookup {
  readonly word: string;
  readonly prefix: boolean;
  readonly fuzzy: boolean;
  /** Counts only when its records are rare enough, else it is left out of its group. */
  readonly rareOnly?: boolean;
}

/** A train number long enough to look up by its start without collecting thousands of trains. */
const NUMBER_LOOKUP_DIGITS = 3;
/** The word of a word and a number looked up on its own when rare (Gleis 1), from this length. */
const RARE_WORD_LETTERS = 3;

/**
 * The words to collect candidates by, each a list of lookups whose records together may answer.
 * A designation of letters and a number (RE 1, ICE 800, S41) is looked up run together, as titles
 * and lines are indexed, and through its number for a train's service (RE 73724), since each part
 * alone matches thousands of trains; its word counts on its own only when rare, for a name that
 * holds the pair later (Mansfeld Gleis 1). A single letter is too common to look up while longer words
 * are typed with it. Words typed apart are also looked up run together, for a one-word name typed
 * as two (Mönchen gladbach).
 */
function lookupsOf(query: Query): Lookup[][] {
  const [first, second] = query.tokens;
  if (
    query.tokens.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    LETTERS.test(first) &&
    DIGITS.test(second)
  ) {
    const together = { word: first + second, prefix: true, fuzzy: false };
    const number = { word: second, prefix: true, fuzzy: false };
    const word = { word: first, prefix: true, fuzzy: false, rareOnly: true };
    return [
      [
        together,
        ...(second.length >= NUMBER_LOOKUP_DIGITS ? [number] : []),
        ...(first.length >= RARE_WORD_LETTERS ? [word] : []),
      ],
    ];
  }
  const together: Lookup[] =
    query.tokens.length > 1 ? [{ word: query.compact, prefix: true, fuzzy: false }] : [];
  const longer = query.tokens.filter((word) => word.length > 1);
  if (longer.length > 0) {
    return [...longer]
      .sort((a, b) => b.length - a.length)
      .map((word) => [{ word, prefix: true, fuzzy: true }, ...together]);
  }
  return query.tokens.map((word) => [{ word, prefix: false, fuzzy: false }, ...together]);
}

/**
 * The in-memory search over one service day: stations, trains and lines of the active timetable
 * and the places of the geo base. The words of every name are held in MiniSearch's radix tree
 * (`TermIndex`); a query collects its candidates through its rarest word, matched exactly, by its
 * start or within the typos its length allows, and ranks only those. Only the results shown are
 * built, and a repeated query is answered from a small cache for a minute.
 */
export class SearchIndex {
  readonly serviceDate: string;
  readonly timetableVersion: string;
  private readonly stations: readonly IndexedStation[];
  private readonly stationsById: ReadonlyMap<string, StationRecord>;
  private readonly stationIdsByStopId: ReadonlyMap<string, string>;
  private readonly rowsByStation: ReadonlyMap<string, string>;
  private readonly trains: readonly IndexedTrain[];
  private readonly runsByTrip: ReadonlyMap<string, TripRunMatch>;
  private readonly productsByTrip: ReadonlyMap<string, TripProductMatch>;
  private readonly lines: readonly IndexedLine[];
  private readonly places: readonly Indexed<PlaceRecord>[];
  private placesById: Map<string, PlaceRecord> | undefined;
  private readonly terms: TermIndex;
  private readonly aliases: readonly IndexedAlias[];
  private readonly aliasTerms: TermIndex;
  private readonly placeStations: PlaceStations;
  /** Where each kind's record numbers start, the last kind first. */
  private readonly kindsFrom: readonly (readonly [SearchKind, number])[];
  private readonly seen: Uint32Array;
  private visit = 0;
  private readonly cacheNow: () => number;
  private readonly cache = new Map<string, { at: number; results: SearchResult[] }>();

  private constructor(
    data: SearchData,
    { cacheNow = monotonicNow }: SearchIndexOptions,
    prepared: PreparedRecords,
  ) {
    this.cacheNow = cacheNow;
    this.serviceDate = data.serviceDate;
    this.timetableVersion = data.timetableVersion;
    this.stations = prepared.stations;
    const records = new Map(data.stations.map((record) => [record.id, record]));
    this.stationsById = new Map([
      ...records,
      ...[...(data.sameStations ?? [])].flatMap(([id, stationId]) => {
        const record = records.get(stationId);
        return record === undefined ? [] : [[id, record] as const];
      }),
    ]);
    this.stationIdsByStopId = new Map([
      ...data.stations.flatMap((record) =>
        record.dhid === null ? [] : [[record.dhid, record.id] as const],
      ),
      ...(data.stopIds ?? []).map(({ stopId, stationId }) => [stopId, stationId] as const),
    ]);
    this.rowsByStation = rowsByStation(data.stopIds ?? []);
    this.trains = prepared.trains;
    const trips = runsByTrip(data);
    this.runsByTrip = trips.runs;
    this.productsByTrip = trips.products;
    this.lines = prepared.lines;
    this.places = prepared.places;
    this.terms = prepared.terms;
    this.aliases = prepared.aliases;
    this.aliasTerms = prepared.aliasTerms;
    this.placeStations = prepared.placeStations;
    const trainsFrom = this.stations.length;
    const linesFrom = trainsFrom + this.trains.length;
    this.kindsFrom = [
      ["place", linesFrom + this.lines.length],
      ["line", linesFrom],
      ["train", trainsFrom],
      ["station", 0],
    ];
    this.seen = new Uint32Array(this.size);
  }

  /** The index built at once. */
  static of(data: SearchData, options: SearchIndexOptions = {}): SearchIndex {
    return new SearchIndex(
      data,
      options,
      runNow(preparing(data, options.foreignPlaces ?? FOREIGN_PLACES)),
    );
  }

  /**
   * The index built in slices with a pause after each, so the event loop keeps answering requests
   * while a new day or timetable version is prepared.
   */
  static async build(
    data: SearchData,
    { pause = nextTurn, sliceSize = SLICE_SIZE, ...options }: SearchIndexBuildOptions = {},
  ): Promise<SearchIndex> {
    const prepared = await runSliced(
      preparing(data, options.foreignPlaces ?? FOREIGN_PLACES, sliceSize),
      pause,
    );
    await pause();
    return new SearchIndex(data, options, prepared);
  }

  /** One place of the index by its id, with its names in every language. */
  place(id: string): PlaceRecord | null {
    this.placesById ??= new Map(this.places.map((place) => [place.record.id, place.record]));
    return this.placesById.get(id) ?? null;
  }

  /** One station of the index by its stop place id, for a link that names it. */
  station(id: string): SearchStation | null {
    const found = this.stationsById.get(id);
    return found ? stationAnswer(found) : null;
  }

  /** The sources of the products a station's line chips name; none for a station the index does not hold. */
  lineSourcesOf(id: string): readonly string[] {
    return this.stationsById.get(id)?.lineSources ?? [];
  }

  /**
   * The display name of the station a DELFI stop id belongs to (a platform such as
   * `de:11000:900003200:2:53` of Berlin Hbf), through `id_map` or the DHID of the station; null when
   * the stop is not a station of this index.
   */
  stationNameOfStop(stopId: string): string | null {
    const id = this.stationIdsByStopId.get(stopId) ?? this.stationIdsByStopId.get(dhidBase(stopId));
    return (id === undefined ? undefined : this.stationsById.get(id)?.name) ?? null;
  }

  /**
   * The id of the station a DELFI stop id belongs to, found as `stationNameOfStop` finds its name;
   * null when the stop is not a station of this index. Two stops are one station when it is equal.
   */
  stationIdOfStop(stopId: string): string | null {
    const id = this.stationIdsByStopId.get(stopId) ?? this.stationIdsByStopId.get(dhidBase(stopId));
    return (id === undefined ? undefined : this.stationsById.get(id)?.id) ?? null;
  }

  /**
   * A stops.txt row of the station a stop id belongs to, for a router that does not hold the id:
   * the importer builds a station from platform ids alone when stops.txt has no row for
   * it, and MOTIS knows only the rows. Null when the station has no other row.
   */
  routableStopOf(stopId: string): string | null {
    const id = this.stationIdsByStopId.get(stopId) ?? this.stationIdsByStopId.get(dhidBase(stopId));
    const row = id === undefined ? undefined : this.rowsByStation.get(id);
    return row === undefined || row === stopId ? null : row;
  }

  /** The run of the train a timetable trip of a service day belongs to, for a journey leg. */
  runOfTrip(serviceDate: string, tripKey: string): TripRunMatch | null {
    return this.runsByTrip.get(tripRunKey(serviceDate, tripKey)) ?? null;
  }

  /**
   * The product of a timetable trip for a leg of a day the index does not hold: a trip runs as one product on every
   * day of its calendar, so a trip of a day it holds, or any long-distance trip of its version, gives it. The train
   * number confirms it, since the router may route on another timetable version, where the same trip key can name
   * another train.
   */
  productOfTrip(tripKey: string): TripProductMatch | null {
    return this.productsByTrip.get(tripKey) ?? null;
  }

  get size(): number {
    return this.stations.length + this.trains.length + this.lines.length + this.places.length;
  }

  search(text: string, options: SearchOptions): SearchResult[] {
    const key = [
      options.locale,
      options.limit,
      options.kinds ? [...options.kinds].sort().join(",") : "",
      options.nowMs === undefined ? "" : Math.floor(options.nowMs / CACHE_TTL_MS),
      text,
    ].join("\u0000");
    const at = this.cacheNow();
    const held = this.cache.get(key);
    this.cache.delete(key);
    if (held && at - held.at < CACHE_TTL_MS) {
      this.cache.set(key, held);
      return held.results;
    }
    const results = this.rank(text, options);
    this.cache.set(key, { at, results });
    if (this.cache.size > CACHE_SIZE) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    return results;
  }

  private rank(text: string, options: SearchOptions): SearchResult[] {
    const query = queryOf(text);
    if (query === null) return [];
    const kinds = new Set<SearchKind>(options.kinds ?? ["station", "train", "line", "place"]);
    const scoring = (asked: Query) =>
      this.withAliases(asked, kinds, options.locale, this.score(asked, kinds, options));
    let scored = scoring(query);
    let asked = query;
    if (scored.length === 0) ({ asked, scored } = this.askedAgain(query, scoring));
    scored = [...this.withoutFarTypos(asked, scored)];
    const kind = kindQuery(query.tokens);
    const asWritten = kind?.native === true && kind.kind !== "any";
    const foundAsTyped = scored.some((entry) => entry.match > FUZZY_CEILING);
    if (kind !== null && kinds.has("station") && (!asWritten || !foundAsTyped)) {
      scored = withBetter(scored, this.stationsOfKind(kind, options));
    }
    scored.sort(ranked);
    const capped = kinds.size > 1;
    const taken = new Map<SearchKind, number>();
    const results: SearchResult[] = [];
    for (const entry of scored) {
      if (results.length >= options.limit) break;
      const count = taken.get(entry.kind) ?? 0;
      if (capped && count >= PER_KIND_CAP[entry.kind]) continue;
      taken.set(entry.kind, count + 1);
      results.push(this.result(entry, options.locale));
    }
    return results;
  }

  /**
   * The stations a query with a station-type word asks for (Cologne Central Station, Frankfurt
   * Airport, Kolonia dworzec główny): the words beside it asked for stations alone, through aliases
   * and through names holding them as whole words (no typos: Hamburg Main Station is no Homburg),
   * and when they name a town in full, also by its German name (Munich Airport finds Flughafen
   * München, which lies outside the town); kept are those whose name marks the kind. For a main
   * station, all of them when none does, as a town's only station is its main one. A German
   * main-station or airport word is a word of the names, so it is asked this way only when the query
   * found nothing as typed (Breslau Hauptbahnhof).
   */
  private stationsOfKind(kind: KindQuery, options: SearchOptions): Scored[] {
    const rest = queryOfWords(kind.rest);
    if (rest === null) return [];
    const only = new Set<SearchKind>(["station"]);
    const holdsWhole = (asked: Query, at: number) => {
      const { texts, otherTexts } = this.stations[at] as IndexedStation;
      return [...texts, ...otherTexts].some((text) => wholeWords(asked.tokens, text.tokens));
    };
    const stationsOf = (asked: Query) =>
      this.withAliases(asked, only, options.locale, this.score(asked, only, options)).filter(
        (entry) =>
          entry.kind === "station" && (entry.foundAs !== undefined || holdsWhole(asked, entry.at)),
      );
    const found = stationsOf(rest);
    const held = new Set(found.map((entry) => entry.at));
    for (const german of this.germanNamesOf(rest, options)) {
      for (const entry of stationsOf(german)) {
        if (held.has(entry.at)) continue;
        held.add(entry.at);
        found.push(entry);
      }
    }
    const fitting = found.filter((entry) =>
      hasKind((this.stations[entry.at] as IndexedStation).kinds, kind.kind),
    );
    return fitting.length > 0 || kind.kind !== "main" ? fitting : found;
  }

  /** The German names of the towns a query names in full, by a name or an alias, where they differ from it. */
  private germanNamesOf(query: Query, options: SearchOptions): Query[] {
    const only = new Set<SearchKind>(["place"]);
    const named = this.withAliases(query, only, options.locale, this.score(query, only, options));
    const names = new Map<string, Query>();
    for (const entry of named) {
      if (entry.kind !== "place" || entry.match !== MATCH.exact * 10) continue;
      const german = queryOf((this.places[entry.at] as Indexed<PlaceRecord>).record.names.de);
      if (german !== null && german.full !== query.full) names.set(german.full, german);
    }
    return [...names.values()];
  }

  /**
   * A query that found nothing asked again: without its short words that match nothing, else
   * without the title words it starts with. Answers found as typed are never changed by it.
   */
  private askedAgain(
    query: Query,
    scoring: (asked: Query) => Scored[],
  ): { asked: Query; scored: Scored[] } {
    for (const shorter of [this.withoutUnknownShortWords(query), withoutLeadingTitle(query)]) {
      if (shorter === null) continue;
      const scored = scoring(shorter);
      if (scored.length > 0) return { asked: shorter, scored };
    }
    return { asked: query, scored: [] };
  }

  /**
   * The query without its words of fewer than four letters that match no term at all (Hfb, SSB):
   * they allow no typo, so one slip would otherwise empty the answer. Null when none is left out
   * or nothing would remain.
   */
  private withoutUnknownShortWords(query: Query): Query | null {
    const unknown = (word: string) =>
      LETTERS.test(word) &&
      allowedEdits(word) === 0 &&
      this.terms.expand(word, { prefix: true }).size === 0;
    const kept = query.tokens.filter((word) => !unknown(word));
    if (kept.length === 0 || kept.length === query.tokens.length) return null;
    const shorter = queryOfWords(kept);
    return shorter === null ? null : { ...shorter, hints: query.tokens.filter(unknown) };
  }

  /** The records that may answer the query: those holding its rarest word, each once. */
  private candidates(query: Query): number[] {
    return this.unique(this.rarest(query));
  }

  /** The postings of the query's rarest word, or of the first word rare enough. */
  private rarest(query: Query): readonly (readonly number[])[] {
    let fewest: readonly (readonly number[])[] = [];
    let fewestSize = Number.POSITIVE_INFINITY;
    for (const lookups of lookupsOf(query)) {
      const found = lookups
        .map((lookup) => ({ lookup, ...this.terms.expand(lookup.word, lookup) }))
        .filter(({ lookup, size }) => !lookup.rareOnly || size <= RARE_ENOUGH);
      const size = found.reduce((sum, { size }) => sum + size, 0);
      if (size < fewestSize) {
        fewest = found.flatMap(({ postings }) => postings);
        fewestSize = size;
      }
      if (fewestSize <= RARE_ENOUGH) break;
    }
    return fewest;
  }

  /** Each record once, marked in a table reused by every query. */
  private unique(postings: readonly (readonly number[])[]): number[] {
    this.visit = this.visit === 0xffffffff ? 1 : this.visit + 1;
    if (this.visit === 1) this.seen.fill(0);
    const records: number[] = [];
    for (const list of postings) {
      for (const record of list) {
        if (this.seen[record] === this.visit) continue;
        this.seen[record] = this.visit;
        records.push(record);
      }
    }
    return records;
  }

  /** The kind of a record number and its place among the records of that kind. */
  private locate(record: number): readonly [SearchKind, number] {
    for (const [kind, from] of this.kindsFrom) {
      if (record >= from) return [kind, record - from];
    }
    return ["station", record];
  }

  private score(query: Query, kinds: ReadonlySet<SearchKind>, options: SearchOptions): Scored[] {
    const scored: Scored[] = [];
    const scorers: Readonly<Record<SearchKind, (at: number) => void>> = {
      station: (at) => this.scoreStation(query, at, scored),
      train: (at) => this.scoreTrain(query, at, options.nowMs, scored),
      line: (at) => this.scoreLine(query, at, scored),
      place: (at) => this.scorePlace(query, at, options.locale, scored),
    };
    for (const record of this.candidates(query)) {
      const [kind, at] = this.locate(record);
      if (kinds.has(kind)) scorers[kind](at);
    }
    return scored;
  }

  private result({ kind, at, foundAs }: Scored, locale: SearchLocale): SearchResult {
    const found = foundAs === undefined ? {} : { foundAs };
    switch (kind) {
      case "station": {
        return { ...stationAnswer((this.stations[at] as IndexedStation).record), ...found };
      }
      case "train":
        return { kind: "train", ...(this.trains[at] as IndexedTrain).record };
      case "line": {
        const { record } = this.lines[at] as IndexedLine;
        return { kind: "line", ...record, bbox: [...record.bbox] };
      }
      case "place": {
        const { record } = this.places[at] as Indexed<PlaceRecord>;
        return {
          kind: "place",
          id: record.id,
          type: record.type,
          name: record.names[locale],
          region: record.region?.[locale] ?? null,
          landCode: record.landCode,
          lon: record.lon,
          lat: record.lat,
          bbox: record.bbox === null ? null : [...record.bbox],
          ...found,
        };
      }
    }
  }

  /**
   * The answers with the places found through an alias and their stations added (ALIAS), each
   * record once, at the better of its scores.
   */
  private withAliases(
    query: Query,
    kinds: ReadonlySet<SearchKind>,
    locale: SearchLocale,
    scored: Scored[],
  ): Scored[] {
    if (this.aliases.length === 0 || !(kinds.has("place") || kinds.has("station"))) return scored;
    const merged = [...scored];
    const at = new Map(scored.map((entry, n) => [`${entry.kind} ${entry.at}`, n]));
    const keep = (entry: Scored) => {
      const key = `${entry.kind} ${entry.at}`;
      const held = at.get(key);
      if (held === undefined) {
        at.set(key, merged.length);
        merged.push(entry);
      } else if ((merged[held] as Scored).score < entry.score) {
        merged[held] = entry;
      }
    };
    const typed = scored.some((entry) => entry.match > FUZZY_CEILING);
    for (const alias of this.aliasCandidates(query, !typed)) {
      this.scoreAlias(query, this.aliases[alias] as IndexedAlias, kinds, locale, keep);
    }
    return merged;
  }

  /**
   * The aliases holding a typed word as typed or begun, or the words run together; within the
   * typos a word allows only when no name matched as typed, since such matches are then hidden.
   */
  private aliasCandidates(query: Query, fuzzy: boolean): number[] {
    const lookups = query.tokens
      .filter((word) => word.length >= MIN_LETTERS && LETTERS.test(word))
      .map((word) => this.aliasTerms.expand(word, { prefix: true, fuzzy }));
    if (query.tokens.length > 1) {
      lookups.push(this.aliasTerms.expand(query.compact, { prefix: true, fuzzy: false }));
    }
    const found = new Set<number>();
    for (const { postings } of lookups) {
      for (const list of postings) for (const alias of list) found.add(alias);
    }
    return [...found];
  }

  private scoreAlias(
    query: Query,
    alias: IndexedAlias,
    kinds: ReadonlySet<SearchKind>,
    locale: SearchLocale,
    keep: (entry: Scored) => void,
  ): void {
    const foundAs = alias.record.name;
    const stations = this.placeStations.stationsOf.get(alias.record.placeId) ?? [];
    const nearFrom = this.placeStations.nearFrom.get(alias.record.placeId) ?? stations.length;
    const match = aliasMatch(query, alias) * 10;
    if (match > 0) {
      if (kinds.has("place") && alias.place !== undefined) {
        const { record } = this.places[alias.place] as Indexed<PlaceRecord>;
        keep({
          match,
          score: ALIAS.scale * match + record.rank * PLACE_RANK_BONUS,
          order: record.names[locale],
          id: record.id,
          kind: "place",
          at: alias.place,
          foundAs,
        });
      }
      if (kinds.has("station") && match === MATCH.exact * 10) {
        stations.slice(0, ALIAS_STATIONS).forEach((at, n) => {
          keep(
            this.aliasStation(at, match, aliasScale(alias, locale, query), foundAs, n >= nearFrom),
          );
        });
      }
      return;
    }
    const rest = kinds.has("station") ? restOf(query, alias) : null;
    if (rest === null) return;
    stations.forEach((at, n) => {
      const found = stationMatch(rest, this.stations[at] as IndexedStation) * 10;
      if (found > 0) {
        keep(
          this.aliasStation(at, found, aliasScale(alias, locale, query), foundAs, n >= nearFrom),
        );
      }
    });
  }

  private aliasStation(
    at: number,
    match: number,
    scale: number,
    foundAs: string,
    near: boolean,
  ): Scored {
    const station = this.stations[at] as IndexedStation;
    const { record } = station;
    const tier = (this.placeStations.tiers[at] || ALIAS.noTier) + (near ? ALIAS.noTier : 0);
    return {
      match,
      score:
        scale * match -
        ALIAS.below -
        ALIAS.tierStep * tier +
        station.main +
        volumeBonus(record.trainsToday, ALIAS.volume),
      order: record.name,
      id: record.id,
      kind: "station",
      at,
      foundAs,
    };
  }

  /** How well a record answers the query before the importance bonuses, 0 when it does not. */
  private matchAt(query: Query, kind: SearchKind, at: number): number {
    switch (kind) {
      case "station": {
        const station = this.stations[at] as IndexedStation;
        return query.digits && station.eva === query.compact
          ? EVA_EXACT
          : stationMatch(query, station) * 10;
      }
      case "train":
        return trainMatch(query, this.trains[at] as IndexedTrain);
      case "line": {
        const line = this.lines[at] as IndexedLine;
        return Math.max(best(query, line.texts), operatorMatch(query, line)) * 10;
      }
      case "place":
        return placeMatch(query, this.places[at] as Indexed<PlaceRecord>) * 10;
    }
  }

  /**
   * The answers without those two or more typos away when an answer holds the words as typed:
   * Hamburg Hbf keeps Homburg (Saar) Hbf, one typo away, and hides Marburg Hbf. Only answers whose
   * match a typo can explain are checked again.
   */
  private withoutFarTypos(query: Query, scored: readonly Scored[]): readonly Scored[] {
    const maybeTypo = (entry: Scored) => entry.match <= FUZZY_CEILING;
    const asTyped = { ...query, typos: 0 };
    const typed = (entry: Scored) =>
      !maybeTypo(entry) || this.matchAt(asTyped, entry.kind, entry.at) > 0;
    if (!scored.some(typed)) return scored;
    const oneTypo = { ...query, typos: 1 };
    return scored.filter(
      (entry) => !maybeTypo(entry) || this.matchAt(oneTypo, entry.kind, entry.at) > 0,
    );
  }

  private scoreStation(query: Query, at: number, out: Scored[]): void {
    const match = this.matchAt(query, "station", at);
    if (match === 0) return;
    const station = this.stations[at] as IndexedStation;
    const { record } = station;
    out.push({
      match,
      score:
        match +
        volumeBonus(record.trainsToday, STATION_VOLUME) +
        station.main +
        hinted(query, station.texts),
      order: record.name,
      id: record.id,
      kind: "station",
      at,
    });
  }

  private scoreTrain(query: Query, at: number, nowMs: number | undefined, out: Scored[]): void {
    const match = this.matchAt(query, "train", at);
    if (match === 0) return;
    const train = this.trains[at] as IndexedTrain;
    out.push({
      match,
      score:
        match + timeBonus(train, nowMs) + hinted(query, [train.title, train.product, train.line]),
      order: train.record.departure,
      id: train.record.id,
      kind: "train",
      at,
    });
  }

  private scoreLine(query: Query, at: number, out: Scored[]): void {
    const match = this.matchAt(query, "line", at);
    if (match === 0) return;
    const line = this.lines[at] as IndexedLine;
    out.push({
      match,
      score:
        match +
        volumeBonus(line.record.trainsToday, 10) +
        hinted(query, [...line.texts, line.operator]),
      order: line.order,
      id: line.record.id,
      kind: "line",
      at,
    });
  }

  private scorePlace(query: Query, at: number, locale: SearchLocale, out: Scored[]): void {
    const match = this.matchAt(query, "place", at);
    if (match === 0) return;
    const { record, texts } = this.places[at] as Indexed<PlaceRecord>;
    out.push({
      match,
      score: match + record.rank * PLACE_RANK_BONUS + hinted(query, texts),
      order: record.names[locale],
      id: record.id,
      kind: "place",
      at,
    });
  }
}

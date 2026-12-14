import { wordsOf } from "./fold.ts";

/** What a station-type word asks for: the main station of a town, its airport station, or any station. */
export type StationKind = "main" | "airport" | "any";

interface KindWords {
  readonly kind: StationKind;
  readonly de: readonly string[];
  readonly en: readonly string[];
  readonly pl: readonly string[];
}

/**
 * Station-type words a query may hold, in German, English and Polish (our own table). The
 * German ones are words of the station names themselves, so search already reads them as typed.
 */
export const KIND_WORDS: readonly KindWords[] = [
  {
    kind: "main",
    de: ["Hauptbahnhof", "Hbf"],
    en: ["Central Station", "Main Station", "Central Railway Station", "Main Railway Station"],
    pl: ["dworzec główny", "główny dworzec", "dworzec centralny"],
  },
  {
    kind: "airport",
    de: ["Flughafen"],
    en: ["Airport", "Airport Station"],
    pl: ["lotnisko", "port lotniczy"],
  },
  {
    kind: "any",
    de: ["Bahnhof", "Bf"],
    en: ["Station", "Railway Station", "Train Station"],
    pl: ["dworzec", "stacja", "dworzec kolejowy", "stacja kolejowa"],
  },
];

/**
 * Words of station names that mark a main station or an airport station: the German ones and those
 * of the timetable's stations abroad (Praha hl.n., Kraków Główny, Amsterdam Centraal, Zürich HB).
 */
export const NAME_WORDS: Readonly<Record<Exclude<StationKind, "any">, readonly string[]>> = {
  main: [
    "Hauptbahnhof",
    "hlavní nádraží",
    "hl.n.",
    "Główny",
    "Główna",
    "Centralna",
    "Centraal",
    "Centrale",
  ],
  airport: [
    "Flughafen",
    "Airport",
    "Lotnisko",
    "Letiště",
    "Aéroport",
    "Aeroporto",
    "Luchthaven",
    "Lufthavn",
  ],
};

interface Phrase {
  readonly kind: StationKind;
  readonly words: readonly string[];
  /** A word of the German station names, which search finds as typed. */
  readonly native: boolean;
}

const PHRASES: readonly Phrase[] = KIND_WORDS.flatMap(({ kind, de, en, pl }) => [
  ...de.map((phrase) => ({ kind, words: wordsOf(phrase), native: true })),
  ...[...en, ...pl].map((phrase) => ({ kind, words: wordsOf(phrase), native: false })),
]).sort((a, b) => b.words.length - a.words.length);

/**
 * Words that mark a main station only abroad: Swiss HB (Zürich HB) is also a German stop's
 * abbreviation (Isernhagen HB, Hannoversche Bahn).
 */
export const ABROAD_MAIN_WORDS: readonly string[] = ["HB"];

const NAME_PHRASES = (["main", "airport"] as const).flatMap((kind) =>
  NAME_WORDS[kind].map((phrase) => ({ kind, words: wordsOf(phrase) })),
);
const ABROAD_PHRASES = ABROAD_MAIN_WORDS.map((phrase) => ({
  kind: "main" as const,
  words: wordsOf(phrase),
}));

function runAt(words: readonly string[], run: readonly string[]): number {
  for (let at = 0; at + run.length <= words.length; at += 1) {
    if (run.every((word, n) => words[at + n] === word)) return at;
  }
  return -1;
}

export interface KindQuery {
  readonly kind: StationKind;
  /** The words typed beside the station-type word, which name the town or the station. */
  readonly rest: readonly string[];
  readonly native: boolean;
}

/** The longest station-type word of a query and the words beside it, null without one or without other words. */
export function kindQuery(words: readonly string[]): KindQuery | null {
  for (const phrase of PHRASES) {
    const at = runAt(words, phrase.words);
    if (at < 0) continue;
    const rest = [...words.slice(0, at), ...words.slice(at + phrase.words.length)];
    return rest.length === 0 ? null : { kind: phrase.kind, rest, native: phrase.native };
  }
  return null;
}

const MAIN = 1;
const AIRPORT = 2;

/**
 * The kinds a station's name words mark, as bits: 1 main station, 2 airport. An airport word marks
 * an airport wherever it stands (Brussels Airport - Zaventem), so a business park named after one
 * counts too (Köln Gremberghoven K Airport Businesspark), after the airport station by its trains.
 */
export function nameKinds(names: readonly (readonly string[])[], abroad: boolean): number {
  const phrases = abroad ? [...NAME_PHRASES, ...ABROAD_PHRASES] : NAME_PHRASES;
  let kinds = 0;
  for (const words of names) {
    for (const { kind, words: run } of phrases) {
      if (runAt(words, run) >= 0) kinds |= kind === "main" ? MAIN : AIRPORT;
    }
  }
  return kinds;
}

export function hasKind(kinds: number, kind: StationKind): boolean {
  if (kind === "any") return true;
  return (kinds & (kind === "main" ? MAIN : AIRPORT)) !== 0;
}

import { fold } from "./text.ts";

/** Units a number in an answer can carry; `none` is a bare number. */
export type Unit = "minutes" | "hours" | "seconds" | "percent" | "kmh" | "none";

const UNIT_WORDS: readonly [Unit, RegExp][] = [
  [
    "minutes",
    /^(min|mins|minute|minutes|minuten|minutige[nrms]?|minutig|minut|minuta|minuty|minute|minutach|minutami|minutom|minutow\w*)$/,
  ],
  [
    "hours",
    /^(h|hr|hrs|hour|hours|std|stunde|stunden|stundige[nrms]?|stundig|godz|godzina|godziny|godzin|godzine|godzinach|godzinami|godzinn\w*)$/,
  ],
  ["seconds", /^(s|sec|secs|second|seconds|sek|sekunde|sekunden|sekunda|sekundy|sekund|sekunde)$/],
  ["percent", /^(%|percent|prozent|procent|procenta|procenty|procentow|procentach|proc)$/],
  ["kmh", /^(km\/h|kmh)$/],
];

export function unitOf(token: string): Unit | null {
  const folded = fold(token).replace(/\.$/, "");
  for (const [unit, pattern] of UNIT_WORDS) if (pattern.test(folded)) return unit;
  return null;
}

/** Words for the numbers zero to twelve in the three languages, with Polish case forms. */
const NUMBER_WORDS: Readonly<Record<number, readonly string[]>> = {
  0: ["zero", "null"],
  1: [
    "one",
    "a",
    "an",
    "ein",
    "eine",
    "einen",
    "einem",
    "einer",
    "eins",
    "jeden",
    "jedna",
    "jedno",
    "jednego",
    "jednej",
    "jedna",
    "jednym",
  ],
  2: ["two", "zwei", "zwo", "dwa", "dwie", "dwoch", "dwu", "dwoma", "dwiema"],
  3: ["three", "drei", "trzy", "trzech", "trzema"],
  4: ["four", "vier", "cztery", "czterech", "czterema"],
  5: ["five", "funf", "piec", "pieciu", "piecioma"],
  6: ["six", "sechs", "szesc", "szesciu", "szescioma"],
  7: ["seven", "sieben", "siedem", "siedmiu", "siedmioma"],
  8: ["eight", "acht", "osiem", "osmiu", "osmioma"],
  9: ["nine", "neun", "dziewiec", "dziewieciu"],
  10: ["ten", "zehn", "dziesiec", "dziesieciu"],
  11: ["eleven", "elf", "jedenascie", "jedenastu"],
  12: ["twelve", "zwolf", "dwanascie", "dwunastu"],
};

/** The words for one stand for a number only before a unit (an hour, eine Minute, jedna minuta). */
export const ONE_NEEDS_UNIT = new Set(NUMBER_WORDS[1]);

const WORD_VALUE = new Map<string, number>();
for (const [value, list] of Object.entries(NUMBER_WORDS)) {
  for (const word of list) WORD_VALUE.set(word, Number(value));
}

export function numberWord(token: string): number | null {
  return WORD_VALUE.get(fold(token)) ?? null;
}

const MONTHS: readonly (readonly string[])[] = [
  ["january", "jan", "januar", "janner", "styczen", "stycznia", "styczniu"],
  ["february", "feb", "februar", "feber", "luty", "lutego", "lutym"],
  ["march", "mar", "marz", "marzec", "marca", "marcu"],
  ["april", "apr", "kwiecien", "kwietnia", "kwietniu"],
  ["may", "mai", "maj", "maja", "maju"],
  ["june", "jun", "juni", "czerwiec", "czerwca", "czerwcu"],
  ["july", "jul", "juli", "lipiec", "lipca", "lipcu"],
  ["august", "aug", "sierpien", "sierpnia", "sierpniu"],
  ["september", "sep", "sept", "wrzesien", "wrzesnia", "wrzesniu"],
  ["october", "oct", "oktober", "okt", "pazdziernik", "pazdziernika", "pazdzierniku"],
  ["november", "nov", "listopad", "listopada", "listopadzie"],
  ["december", "dec", "dezember", "dez", "grudzien", "grudnia", "grudniu"],
];

const MONTH_VALUE = new Map<string, number>();
MONTHS.forEach((names, index) => {
  for (const name of names) MONTH_VALUE.set(name, index + 1);
});

export function monthOf(token: string): number | null {
  return MONTH_VALUE.get(fold(token).replace(/\.$/, "")) ?? null;
}

/** Words before a platform number: Gleis 7, platform 7, peron 7, tor 7. */
export const PLATFORM_WORDS =
  /^(gleis|gl|bahnsteig|platform|platforms|track|peron|peronu|peronie|tor|toru|torze|torow)$/;

/** Words before a train number: Zug 104, train 104, pociąg 104, Nr. 104. */
export const TRAIN_WORDS =
  /^(zug|zuges|zugs|zugnummer|train|pociag|pociagu|pociagiem|nr|no|number|nummer|numer|numerze|eva|ibnr)$/;

/** Words before a line name: Linie 43, line 43, linia 43. */
export const LINE_WORDS = /^(linie|line|linia|linii)$/;

/** Category letters before a train number or a line: ICE 104, IC 2443, RE 4148, S 1. */
export const CATEGORY_TOKENS =
  /^(ice|ic|ec|ece|en|nj|rj|rjx|tgv|thalys|est|flx|ire|re|rb|s|mex|alx|hbx|erx|wfb|nwb|ag|sbb|cjx|os|tlk|eip|eic|kd|r)$/;

/** Markers of a time of day: um 14.05 Uhr, o godz. 14.05, at 14:05. */
export const TIME_BEFORE = /^(um|o|godz|godzinie|at|ab|an|bis|gegen|okolo)$/;
export const TIME_AFTER = /^(uhr|h)$/;
export const UTC_MARKERS = /^(utc|gmt|z)$/;
export const AM_PM = /^(am|a\.m|pm|p\.m)$/;

/** Words that join two numbers so that both share the unit of the second. */
export const JOINERS = /^(and|or|to|und|oder|bis|bzw|i|lub|albo|do|a|oraz)$/;

/** Comparisons: the number is a bound of a value in the results, not the value itself. */
export const MORE_THAN =
  /^(more than|over|above|just over|a little over|slightly more than|barely more than|well over|at least|mehr als|uber|gut|knapp uber|etwas mehr als|mindestens|ponad|powyzej|wiecej niz|nieco ponad|troche ponad|co najmniej)$/;
export const LESS_THAN =
  /^(less than|fewer than|under|below|nearly|almost|just under|not even|not quite|at most|weniger als|unter|knapp|fast|nicht einmal|nicht mal|hochstens|ponizej|mniej niz|prawie|niecaly|niecala|niecale|niecalych|niecalej|ledwie|najwyzej)$/;

/** Names of the Länder in English, German and Polish forms an answer may use, by ISO code. */
export const LAND_NAMES: Readonly<Record<string, readonly string[]>> = {
  "DE-BW": [
    "Baden-Württemberg",
    "Baden-Württembergs",
    "Badenia-Wirtembergia",
    "Badenii-Wirtembergii",
  ],
  "DE-BY": ["Bavaria", "Bayern", "Bayerns", "Bawaria", "Bawarii", "Bawarię", "Bawarią"],
  "DE-BE": ["Berlin", "Berlins", "Berlinie", "Berlina"],
  "DE-BB": ["Brandenburg", "Brandenburgs", "Brandenburgia", "Brandenburgii", "Brandenburgię"],
  "DE-HB": ["Bremen", "Bremens", "Brema", "Bremy", "Bremie"],
  "DE-HH": ["Hamburg", "Hamburgs", "Hamburgu", "Hamburga"],
  "DE-HE": ["Hesse", "Hessen", "Hessens", "Hesja", "Hesji", "Hesję"],
  "DE-MV": [
    "Mecklenburg-Western Pomerania",
    "Mecklenburg-Vorpommern",
    "Mecklenburg-Vorpommerns",
    "Meklemburgia-Pomorze Przednie",
    "Meklemburgii-Pomorza Przedniego",
    "Meklemburgii-Pomorzu Przednim",
  ],
  "DE-NI": [
    "Lower Saxony",
    "Niedersachsen",
    "Niedersachsens",
    "Dolna Saksonia",
    "Dolnej Saksonii",
    "Dolną Saksonię",
  ],
  "DE-NW": [
    "North Rhine-Westphalia",
    "Nordrhein-Westfalen",
    "Nordrhein-Westfalens",
    "NRW",
    "Nadrenia Północna-Westfalia",
    "Nadrenii Północnej-Westfalii",
    "Nadrenię Północną-Westfalię",
  ],
  "DE-RP": [
    "Rhineland-Palatinate",
    "Rheinland-Pfalz",
    "Nadrenia-Palatynat",
    "Nadrenii-Palatynatu",
    "Nadrenii-Palatynacie",
  ],
  "DE-SL": ["Saarland", "Saarlands", "Saara", "Saary", "Saarze", "Kraj Saary"],
  "DE-SN": ["Saxony", "Sachsen", "Sachsens", "Saksonia", "Saksonii", "Saksonię"],
  "DE-ST": [
    "Saxony-Anhalt",
    "Sachsen-Anhalt",
    "Sachsen-Anhalts",
    "Saksonia-Anhalt",
    "Saksonii-Anhalt",
    "Saksonię-Anhalt",
  ],
  "DE-SH": [
    "Schleswig-Holstein",
    "Schleswig-Holsteins",
    "Szlezwik-Holsztyn",
    "Szlezwiku-Holsztynie",
    "Szlezwiku-Holsztynu",
  ],
  "DE-TH": ["Thuringia", "Thüringen", "Thüringens", "Turyngia", "Turyngii", "Turyngię"],
};

export const MEASURES = [
  "cancelled",
  "punctual16",
  "median",
  "duration",
  "platform",
  "trains",
  "lines",
  "runs",
  "minimum",
  "changes",
  "upper",
  "days",
] as const;
export type Measure = (typeof MEASURES)[number];

/**
 * Words that show an answer states a value of a measure, matched at a word start with any ending:
 * an optional fact is checked in an answer with a sentence that holds one of them and a number.
 */
export const MEASURE_WORDS: Readonly<
  Record<Measure, Readonly<Record<"en" | "de" | "pl", readonly string[]>>>
> = {
  cancelled: {
    en: ["cancel"],
    de: [
      "ausgefallen",
      "fielen aus",
      "fiel aus",
      "fallen aus",
      "fällt aus",
      "Ausfall",
      "Ausfälle",
      "gestrichen",
    ],
    pl: ["odwoł"],
  },
  punctual16: {
    en: ["16 minutes", "sixteen minutes"],
    de: ["16 Minuten", "sechzehn Minuten"],
    pl: ["16 minut"],
  },
  median: { en: ["median", "typical"], de: ["Median", "typisch"], pl: ["median", "typow"] },
  duration: {
    en: ["takes", "journey time", "travel time", "duration", "in total"],
    de: ["Fahrzeit", "dauert", "Reisezeit", "Dauer"],
    pl: ["trwa", "czas jazdy", "czas podróży", "zajmuje"],
  },
  platform: { en: ["platform", "track"], de: ["Gleis", "Bahnsteig"], pl: ["peron", "tor"] },
  trains: { en: ["train"], de: ["Zug", "Züge", "Zügen", "Fahrten"], pl: ["pociąg", "kursów"] },
  lines: { en: ["line"], de: ["Linie"], pl: ["lini"] },
  runs: { en: ["run", "ran"], de: ["Fahrt", "fuhr"], pl: ["przejazd", "kurs", "jechał"] },
  minimum: {
    en: ["at least", "minimum"],
    de: ["mindestens", "Minimum"],
    pl: ["co najmniej", "minimum"],
  },
  changes: { en: ["change"], de: ["Umstieg", "umsteig"], pl: ["przesiad"] },
  upper: {
    en: ["upper", "up to", "at most", "between"],
    de: ["bis zu", "höchstens", "zwischen", "obere"],
    pl: ["najwyżej", "między", "górn", "maksymal"],
  },
  days: { en: ["days"], de: ["Tage", "Tagen"], pl: ["dni"] },
};

import { RESULT_TIME_ZONE } from "@gerlines/assistant-tools";
import { roundHalfAway, wholeMinutesTruncated } from "./derivations.ts";
import type { Measure } from "./measures.ts";

export const LANGUAGES = ["en", "de", "pl"] as const;
export type Language = (typeof LANGUAGES)[number];

/** The locale tags of the web app (`@gerlines/i18n`), so a number reads as it does on the map. */
export const LOCALE_TAGS: Readonly<Record<Language, string>> = {
  en: "en-GB",
  de: "de-DE",
  pl: "pl-PL",
};

/** What a reference to a null or missing value shows; the service replaces its sentence. */
export const MISSING_TEXT: Readonly<Record<Language, string>> = {
  en: "not known",
  de: "nicht bekannt",
  pl: "brak danych",
};

/** What a reference that does not resolve shows until the service refuses the draft. */
export const FAILED_TEXT = "?";

type Plural = "one" | "few" | "many" | "fraction";
type UnitWords = Readonly<Record<Plural, string>>;

interface Units {
  readonly minute: UnitWords;
  readonly hour: UnitWords;
  readonly second: UnitWords;
  /** The unit of a difference of two percentages. */
  readonly point: UnitWords;
}

const EN: Units = {
  minute: { one: "minute", few: "minutes", many: "minutes", fraction: "minutes" },
  hour: { one: "hour", few: "hours", many: "hours", fraction: "hours" },
  second: { one: "second", few: "seconds", many: "seconds", fraction: "seconds" },
  point: {
    one: "percentage point",
    few: "percentage points",
    many: "percentage points",
    fraction: "percentage points",
  },
};
const DE: Units = {
  minute: { one: "Minute", few: "Minuten", many: "Minuten", fraction: "Minuten" },
  hour: { one: "Stunde", few: "Stunden", many: "Stunden", fraction: "Stunden" },
  second: { one: "Sekunde", few: "Sekunden", many: "Sekunden", fraction: "Sekunden" },
  point: {
    one: "Prozentpunkt",
    few: "Prozentpunkte",
    many: "Prozentpunkte",
    fraction: "Prozentpunkte",
  },
};
/** Polish after a number in the nominative or accusative: 1 minuta, 2 minuty, 5 minut, 1,5 minuty. */
const PL: Units = {
  minute: { one: "minuta", few: "minuty", many: "minut", fraction: "minuty" },
  hour: { one: "godzina", few: "godziny", many: "godzin", fraction: "godziny" },
  second: { one: "sekunda", few: "sekundy", many: "sekund", fraction: "sekundy" },
  point: {
    one: "punkt procentowy",
    few: "punkty procentowe",
    many: "punktów procentowych",
    fraction: "punktu procentowego",
  },
};
/** Polish in the genitive (form `gen`): 1 minuty, 2 minut, 5 minut, 1,5 minuty. */
const PL_GENITIVE: Units = {
  minute: { one: "minuty", few: "minut", many: "minut", fraction: "minuty" },
  hour: { one: "godziny", few: "godzin", many: "godzin", fraction: "godziny" },
  second: { one: "sekundy", few: "sekund", many: "sekund", fraction: "sekundy" },
  point: {
    one: "punktu procentowego",
    few: "punktów procentowych",
    many: "punktów procentowych",
    fraction: "punktu procentowego",
  },
};

/** Polish after a verb that takes the accusative (form `acc`): trwa 1 godzinę, o 1 minutę, 2 minuty, 5 minut. */
const PL_ACCUSATIVE: Units = {
  minute: { one: "minutę", few: "minuty", many: "minut", fraction: "minuty" },
  hour: { one: "godzinę", few: "godziny", many: "godzin", fraction: "godziny" },
  second: { one: "sekundę", few: "sekundy", many: "sekund", fraction: "sekundy" },
  point: {
    one: "punkt procentowy",
    few: "punkty procentowe",
    many: "punktów procentowych",
    fraction: "punktu procentowego",
  },
};

/** The grammatical case of a unit: nominative by default, `gen` and `acc` for Polish. */
export type UnitCase = "nom" | "gen" | "acc";

/** Unit symbols, matched as written: the S of S 15036 is no second. */
export const UNIT_SYMBOLS: ReadonlySet<string> = new Set([
  "%",
  "ms",
  "s",
  "min",
  "h",
  "m",
  "km",
  "km/h",
  "kmh",
]);

/** Unit words in other forms than the tables above, matched in any case. */
const OTHER_UNIT_WORDS = [
  "percent",
  "prozent",
  "procent",
  "procenta",
  "procenty",
  "procentów",
  "mins",
  "hr",
  "hrs",
  "std",
  "godz",
  "sec",
  "sek",
  "metre",
  "metres",
  "meter",
  "meters",
  "metern",
  "metr",
  "metry",
  "metrów",
  "km/godz",
  "kilometre",
  "kilometres",
  "kilometer",
  "kilometers",
  "kilometern",
  "kilometr",
  "kilometry",
  "kilometrów",
];

/**
 * Every unit word, lower case: the renderer's word tables of minutes, hours and seconds in the
 * three languages and cases, and the words of percent, metres and kilometres. A model's unit word
 * or symbol right after a reference is refused from this list and `UNIT_SYMBOLS`.
 */
export const UNIT_WORDS: ReadonlySet<string> = new Set(
  [
    ...[EN, DE, PL, PL_GENITIVE, PL_ACCUSATIVE].flatMap((units) =>
      Object.values(units).flatMap((words: UnitWords) => Object.values(words)),
    ),
    ...OTHER_UNIT_WORDS,
  ].map((word) => word.toLowerCase()),
);

function unitsFor(language: Language, unitCase: UnitCase): Units {
  if (language === "de") return DE;
  if (language === "pl")
    return unitCase === "gen" ? PL_GENITIVE : unitCase === "acc" ? PL_ACCUSATIVE : PL;
  return EN;
}

/** The plural a number takes, from the number as shown: 1.0 and 2.5 take the fraction form. */
function pluralOf(value: number, decimals: number, language: Language): Plural {
  const magnitude = Math.abs(value);
  if (decimals > 0 || !Number.isInteger(magnitude)) return "fraction";
  if (magnitude === 1) return "one";
  if (language !== "pl") return "many";
  const last = magnitude % 10;
  const lastTwo = magnitude % 100;
  return last >= 2 && last <= 4 && !(lastTwo >= 12 && lastTwo <= 14) ? "few" : "many";
}

function cached<T>(cache: Map<string, T>, key: string, make: () => T): T {
  let value = cache.get(key);
  if (value === undefined) {
    value = make();
    cache.set(key, value);
  }
  return value;
}

const numberFormats = new Map<string, Intl.NumberFormat>();

/** A number rounded half away from zero to exactly `decimals` decimals, grouped as the web app groups it. */
export function formatNumber(value: number, decimals: number, language: Language): string {
  const format = cached(
    numberFormats,
    `${language}:${decimals}`,
    () =>
      new Intl.NumberFormat(LOCALE_TAGS[language], {
        useGrouping: "always",
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
        signDisplay: "negative",
      }),
  );
  return format.format(roundHalfAway(value, decimals));
}

export function withUnit(
  value: number,
  decimals: number,
  unit: keyof Units,
  language: Language,
  unitCase: UnitCase = "nom",
): string {
  const rounded = roundHalfAway(value, decimals);
  const words = unitsFor(language, unitCase)[unit];
  return `${formatNumber(rounded, decimals, language)} ${words[pluralOf(rounded, decimals, language)]}`;
}

/** Hours and minutes of a duration: 1 hour 47 minutes, 1 Stunde 47 Minuten, 1 godzina 47 minut. */
export function hoursAndMinutes(
  minutes: number,
  language: Language,
  unitCase: UnitCase = "nom",
): string {
  const whole = Math.round(Math.abs(minutes));
  const sign = minutes < 0 && whole > 0 ? -1 : 1;
  const hours = Math.trunc(whole / 60);
  const rest = whole % 60;
  if (hours === 0) return withUnit(sign * rest, 0, "minute", language, unitCase);
  const head = withUnit(sign * hours, 0, "hour", language, unitCase);
  return rest === 0 ? head : `${head} ${withUnit(rest, 0, "minute", language, unitCase)}`;
}

const dateFormats = new Map<string, Intl.DateTimeFormat>();

function dateFormat(
  language: Language,
  key: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  return cached(
    dateFormats,
    `${language}:${key}`,
    () => new Intl.DateTimeFormat(LOCALE_TAGS[language], options),
  );
}

/** The time of day of an instant in Berlin, 17:09 in all three languages. */
export function clock(ms: number, language: Language): string {
  return dateFormat(language, "clock", {
    timeZone: RESULT_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(ms);
}

/** The Berlin day of an instant in ISO form (YYYY-MM-DD). */
export function dayOfInstant(instant: string): string {
  const parts: Record<string, string> = {};
  for (const part of dateFormat("en", "iso-day", {
    timeZone: RESULT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(Date.parse(instant))) {
    parts[part.type] = part.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** A calendar day: 25 October 2026, 25. Oktober 2026, 25 października 2026; the year left out on request. */
export function calendarDay(day: string, language: Language, withYear: boolean): string {
  return dateFormat(language, withYear ? "date" : "day", {
    timeZone: "UTC",
    day: "numeric",
    month: "long",
    ...(withYear ? { year: "numeric" } : {}),
  }).format(Date.parse(`${day}T12:00:00Z`));
}

/** A month: October 2026, Oktober 2026, październik 2026. */
export function calendarMonth(month: string, language: Language): string {
  return dateFormat(language, "month", { timeZone: "UTC", month: "long", year: "numeric" }).format(
    Date.parse(`${month}-01T12:00:00Z`),
  );
}

/** An instant: its Berlin time of day, and after it its day when that is not the data day (21:24, 29 October). */
export function instantText(instant: string, dataDay: string | null, language: Language): string {
  const day = dayOfInstant(instant);
  const time = clock(Date.parse(instant), language);
  return dataDay === null || day === dataDay
    ? time
    : `${time}, ${calendarDay(day, language, false)}`;
}

/** The start or end of an hour of the day: 07:00, 08:00. */
export function hourText(hour: number, end: boolean): string {
  return `${String(end ? (hour + 1) % 24 : hour).padStart(2, "0")}:00`;
}

const speedFormats = new Map<string, Intl.NumberFormat>();

function speedText(kmh: number, decimals: number, language: Language): string {
  const format = cached(
    speedFormats,
    `${language}:${decimals}`,
    () =>
      new Intl.NumberFormat(LOCALE_TAGS[language], {
        style: "unit",
        unit: "kilometer-per-hour",
        useGrouping: "always",
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
        signDisplay: "negative",
      }),
  );
  return format.format(roundHalfAway(kmh, decimals));
}

const PERCENT_SPACE: Readonly<Record<Language, string>> = { en: "", de: " ", pl: "" };

/** The categories as the results name them, in the answer's language. */
export const CATEGORY_NAMES: Readonly<Record<string, Readonly<Record<Language, string>>>> = {
  hsr: { en: "high-speed train", de: "Hochgeschwindigkeitszug", pl: "pociąg dużych prędkości" },
  ld: { en: "long-distance train", de: "Fernzug", pl: "pociąg dalekobieżny" },
  night: { en: "night train", de: "Nachtzug", pl: "pociąg nocny" },
  rfast: { en: "fast regional train", de: "schneller Regionalzug", pl: "pociąg przyspieszony" },
  reg: { en: "regional train", de: "Regionalzug", pl: "pociąg regionalny" },
  sbahn: { en: "S-Bahn", de: "S-Bahn", pl: "S-Bahn" },
  urban: { en: "metro or tram", de: "U-Bahn oder Straßenbahn", pl: "metro lub tramwaj" },
  bus: { en: "bus", de: "Bus", pl: "autobus" },
  other: { en: "other train", de: "anderer Zug", pl: "inny pociąg" },
};

/** Polish category names after a word that takes the genitive (form `gen`): kursy pociągu dużych prędkości. */
const CATEGORY_GENITIVE_PL: Readonly<Record<string, string>> = {
  hsr: "pociągu dużych prędkości",
  ld: "pociągu dalekobieżnego",
  night: "pociągu nocnego",
  rfast: "pociągu przyspieszonego",
  reg: "pociągu regionalnego",
  sbahn: "S-Bahn",
  urban: "metra lub tramwaju",
  bus: "autobusu",
  other: "innego pociągu",
};

function categoryName(code: string, input: RenderInput, language: Language): string {
  const genitive =
    language === "pl" && input.unitCase === "gen" ? CATEGORY_GENITIVE_PL[code] : undefined;
  return genitive ?? CATEGORY_NAMES[code]?.[language] ?? MISSING_TEXT[language];
}

/** The words code writes with a difference in form `cmp`, by the sign: later or earlier, more or fewer. */
const DIRECTION: Readonly<
  Record<
    "time" | "count" | "speed" | "share",
    Readonly<Record<Language, readonly [string, string, string]>>
  >
> = {
  share: {
    en: ["higher", "lower", "no difference"],
    de: ["höher", "niedriger", "kein Unterschied"],
    pl: ["więcej", "mniej", "bez różnicy"],
  },
  time: {
    en: ["later", "earlier", "no difference"],
    de: ["später", "früher", "kein Unterschied"],
    pl: ["później", "wcześniej", "bez różnicy"],
  },
  count: {
    en: ["more", "fewer", "no difference"],
    de: ["mehr", "weniger", "kein Unterschied"],
    pl: ["więcej", "mniej", "bez różnicy"],
  },
  speed: {
    en: ["faster", "slower", "no difference"],
    de: ["schneller", "langsamer", "kein Unterschied"],
    pl: ["szybciej", "wolniej", "bez różnicy"],
  },
};

/** The shape a value is shown in: as it is, hours and minutes, a date with or without its year, a month, a time alone, the end of an hour, a difference with its direction. */
export type Shape = "value" | "hm" | "date" | "day" | "month" | "time" | "end" | "cmp";

/** How a resolved value is shown. */
export interface RenderInput {
  readonly measure: Measure;
  readonly value: number | string;
  /** Decimals of a number; ignored for a time, a date or a text. */
  readonly decimals: number;
  readonly shape: Shape;
  readonly unitCase: UnitCase;
  /** The Berlin day of the result's as-of time: an instant on another day shows its day too. */
  readonly dataDay: string | null;
}

function textValue(input: RenderInput, value: string, language: Language): string {
  switch (input.measure) {
    case "instant":
      if (input.shape === "time") return clock(Date.parse(value), language);
      if (input.shape === "month") return calendarMonth(dayOfInstant(value).slice(0, 7), language);
      if (input.shape === "date" || input.shape === "day") {
        return calendarDay(dayOfInstant(value), language, input.shape === "date");
      }
      return instantText(value, input.dataDay, language);
    case "date":
      if (input.shape === "month") return calendarMonth(value.slice(0, 7), language);
      return calendarDay(value, language, input.shape !== "day");
    case "month":
      return calendarMonth(value, language);
    case "category":
      return categoryName(value, input, language);
    default:
      return value.trim() === "" ? MISSING_TEXT[language] : value.replace(/[{}]/g, braceFree);
  }
}

/** A brace of a third-party text shown as a parenthesis, so no rendered text holds the syntax. */
function braceFree(brace: string): string {
  return brace === "{" ? "(" : ")";
}

function magnitudeText(input: RenderInput, value: number, language: Language): string {
  const { measure, decimals, unitCase } = input;
  switch (measure) {
    case "minutes":
      return withUnit(value, decimals, "minute", language, unitCase);
    case "seconds":
      return Math.abs(value) < 60
        ? withUnit(value, 0, "second", language, unitCase)
        : withUnit(wholeMinutesTruncated(value), 0, "minute", language, unitCase);
    case "percent":
      return withUnit(value, decimals, "point", language, unitCase);
    case "metres":
      return `${formatNumber(value, decimals, language)} m`;
    case "kmh":
      return speedText(value, decimals, language);
    default:
      return formatNumber(value, decimals, language);
  }
}

const DIRECTION_KIND: Partial<Record<Measure, keyof typeof DIRECTION>> = {
  kmh: "speed",
  count: "count",
  metres: "count",
  percent: "share",
};

/** A difference with the direction written by code from its sign: 2 minutes later, 24 fewer, 3 percentage points lower. */
function directed(input: RenderInput, value: number, language: Language): string {
  const kind = DIRECTION_KIND[input.measure] ?? "time";
  const [up, down, none] = DIRECTION[kind][language];
  if (roundHalfAway(value, input.decimals) === 0) return none;
  const measured =
    language === "pl" && input.unitCase === "nom" ? { ...input, unitCase: "acc" as const } : input;
  return `${magnitudeText(measured, Math.abs(value), language)} ${value > 0 ? up : down}`;
}

/** A value with its unit in the answer's language. */
export function renderValue(input: RenderInput, language: Language): string {
  const { measure, value, decimals, unitCase } = input;
  if (typeof value === "string") return textValue(input, value, language);
  if (input.shape === "cmp") return directed(input, value, language);
  switch (measure) {
    case "minutes":
      return input.shape === "hm"
        ? hoursAndMinutes(value, language, unitCase)
        : magnitudeText(input, value, language);
    case "milliseconds":
      return `${formatNumber(value, 0, language)} ms`;
    case "percent":
      return `${formatNumber(value, decimals, language)}${PERCENT_SPACE[language]}%`;
    case "metres":
      return `${formatNumber(value, decimals, language)} m`;
    case "hour":
      return hourText(value, input.shape === "end");
    default:
      return magnitudeText(input, value, language);
  }
}

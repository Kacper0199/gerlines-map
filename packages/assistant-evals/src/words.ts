import { type Builder, comparison, emit, quantity, type Reading } from "./builder.ts";
import { numberWord } from "./lexicon.ts";
import { type FoldedText, foldWithMap } from "./text.ts";

/**
 * Numbers written in words beyond the plain number words: times of day (kurz nach fünf, quarter
 * past five, trzy minuty po osiemnastej), shares as fractions (4 in 10, drei Viertel, połowa),
 * durations in quarter hours (half an hour, Viertelstunde, kwadrans) and halves (sechseinhalb
 * Minuten), hours with a part of the day (7 a 8 rano), ordinal days (am 26., on the 26th), and
 * the words this module cannot read, which fail closed. Every pattern is written folded (no case,
 * no diacritics, ae, oe and ue as a, o and u) and matched on a folded copy of the answer.
 */

const EN_HOURS = [
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
];
const DE_HOURS = [
  "eins",
  "zwei",
  "drei",
  "vier",
  "funf",
  "sechs",
  "sieben",
  "acht",
  "neun",
  "zehn",
  "elf",
  "zwolf",
];
const PL_HOUR_STEMS = [
  "pierwsz",
  "drug",
  "trzec",
  "czwart",
  "piat",
  "szost",
  "siodm",
  "osm",
  "dziewiat",
  "dziesiat",
  "jedenast",
  "dwunast",
  "trzynast",
  "czternast",
  "pietnast",
  "szesnast",
  "siedemnast",
  "osiemnast",
  "dziewietnast",
];
const PL_ENDINGS = "(?:ej|iej|a|ia)";

const HOUR_ALTERNATIVES = [
  "\\d{1,2}",
  ...EN_HOURS,
  ...DE_HOURS,
  "ein",
  "noon",
  "midnight",
  `dwudziest${PL_ENDINGS}(?: (?:pierwsz|drug|trzec|czwart)${PL_ENDINGS})?`,
  ...PL_HOUR_STEMS.map((stem) => `${stem}${PL_ENDINGS}`),
].join("|");
const H = `(${HOUR_ALTERNATIVES})`;
const NUMBER_WORDS = [
  ...EN_HOURS,
  ...DE_HOURS,
  "ein",
  "eine",
  "dwie",
  "dwa",
  "trzy",
  "cztery",
  "piec",
  "szesc",
  "siedem",
  "osiem",
  "dziewiec",
  "dziesiec",
];
const N = `(\\d{1,2}|${NUMBER_WORDS.join("|")})`;
/** Words only: "ten to six" is a time, "16 to 20" is a range. */
const NW = `(${NUMBER_WORDS.join("|")})`;
const HW = `(${EN_HOURS.join("|")})`;

function hourValue(word: string): number | null {
  if (/^\d{1,2}$/.test(word)) return Number(word);
  if (word === "noon") return 12;
  if (word === "midnight") return 0;
  if (word === "ein") return 1;
  const en = EN_HOURS.indexOf(word);
  if (en >= 0) return en + 1;
  const de = DE_HOURS.indexOf(word);
  if (de >= 0) return de + 1;
  if (word.startsWith("dwudziest")) {
    const rest = word.split(" ")[1];
    const extra = rest
      ? ["pierwsz", "drug", "trzec", "czwart"].findIndex((stem) => rest.startsWith(stem)) + 1
      : 0;
    return 20 + extra;
  }
  const pl = PL_HOUR_STEMS.findIndex((stem) => word.startsWith(stem));
  return pl >= 0 ? pl + 1 : null;
}

function countValue(word: string): number | null {
  return /^\d{1,3}$/.test(word) ? Number(word) : numberWord(word);
}

const DAY = 24 * 60;

/** The windows of a time of day given as an hour and minutes from it, for both halves of the day. */
function windows(hour: number, from: number, to: number): Reading[] {
  const hours = hour >= 13 || hour === 0 ? [hour] : [hour % 12, (hour % 12) + 12];
  return hours.map((value) => ({
    kind: "window" as const,
    from: (((value * 60 + from) % DAY) + DAY) % DAY,
    to: (((value * 60 + to) % DAY) + DAY) % DAY,
  }));
}

interface Folded {
  readonly view: FoldedText;
  readonly builder: Builder;
}

/** Emits a mention for a match on the folded view, mapped back to the answer's offsets. */
function emitFolded(folded: Folded, at: number, length: number, readings: Reading[]): boolean {
  const start = folded.view.origin[at];
  const last = folded.view.origin[at + length - 1];
  if (start === undefined || last === undefined) return false;
  if (!folded.builder.claims.free(start, last + 1)) return false;
  emit(folded.builder, start, last + 1, readings);
  return true;
}

function eachFolded(
  folded: Folded,
  pattern: string,
  handle: (match: RegExpExecArray) => Reading[] | null,
): void {
  const regex = new RegExp(`(?<![\\p{L}\\d.,:])(?:${pattern})(?![\\p{L}\\d]|[.,:]\\d)`, "gu");
  for (const match of folded.view.text.matchAll(regex)) {
    const readings = handle(match as RegExpExecArray);
    if (readings && readings.length > 0)
      emitFolded(folded, match.index ?? 0, match[0].length, readings);
  }
}

function boundAt(folded: Folded, at: number): "gt" | "lt" | null {
  const start = folded.view.origin[at] ?? 0;
  return comparison(folded.builder.tokens, start);
}

/** Times of day in words; the tolerance of each form is in docs/assistant.md section 8.4. */
function clockWords(folded: Folded): void {
  const forms: readonly [string, (match: RegExpExecArray) => Reading[] | null][] = [
    [
      `(?:(?:just|shortly|a little|right|soon) after|kurz nach|(?:tuz|zaraz|chwile|kilka minut) po) ${H}`,
      (m) => at(m[1], 1, 10),
    ],
    [
      `(?:(?:just|shortly|a little|right) before|kurz vor|(?:tuz|zaraz|chwile) przed) ${H}`,
      (m) => at(m[1], -10, -1),
    ],
    [
      `${N} (?:minutes? )?past ${H}|${N} (?:minuten? )?nach ${H}|${N} minut[ay]? po ${H}`,
      (m) => minutesFrom(m, 1),
    ],
    [
      `${N} minutes? to ${H}|${NW} to ${HW}|${N} (?:minuten? )?vor ${H}|za ${N} (?:minut[ay]? )?${H}`,
      (m) => minutesFrom(m, -1),
    ],
    [`half past ${H}`, (m) => at(m[1], 28, 32)],
    [`halb ${H}|wpol do ${H}`, (m) => at(m[1] ?? m[2], -32, -28)],
    [
      `(?:a )?quarter past ${H}|viertel nach ${H}|kwadrans po ${H}`,
      (m) => at(m[1] ?? m[2] ?? m[3], 13, 17),
    ],
    [
      `(?:a )?quarter to ${H}|viertel vor ${H}|za kwadrans ${H}`,
      (m) => at(m[1] ?? m[2] ?? m[3], -17, -13),
    ],
    [`${H} o'?clock`, (m) => at(m[1], -2, 2)],
    [
      `(?:o|okolo) ((?:${PL_HOUR_STEMS.join("|")}|dwudziest)${PL_ENDINGS}(?: (?:pierwsz|drug|trzec|czwart)${PL_ENDINGS})?)`,
      (m) => at(m[1], -2, 2),
    ],
    [`po ((?:${PL_HOUR_STEMS.join("|")}|dwudziest)${PL_ENDINGS})`, (m) => at(m[1], 1, 59)],
    [`przed ((?:${PL_HOUR_STEMS.join("|")}|dwudziest)${PL_ENDINGS})`, (m) => at(m[1], -60, -1)],
  ];
  for (const [pattern, read] of forms) eachFolded(folded, pattern, read);
}

function at(word: string | undefined, from: number, to: number): Reading[] | null {
  const hour = hourValue(word ?? "");
  return hour === null || hour > 24 ? null : windows(hour, from, to);
}

/** N minutes past (sign 1) or to (sign -1) an hour: groups alternate count, hour per language. */
function minutesFrom(match: RegExpExecArray, sign: 1 | -1): Reading[] | null {
  const groups = match.slice(1);
  for (let index = 0; index + 1 < groups.length; index += 2) {
    const count = groups[index];
    const hour = groups[index + 1];
    if (count === undefined || hour === undefined) continue;
    const minutes = countValue(count);
    if (minutes === null || minutes < 1 || minutes > 59) return null;
    const offset = sign === 1 ? minutes : -minutes;
    return at(hour, offset - 1, offset + 1);
  }
  return null;
}

/** Durations in quarter hours and halves. */
function quarterHours(folded: Folded): void {
  const fixed: readonly [string, number][] = [
    ["three quarters of an hour|dreiviertelstunde\\p{L}*|drei viertelstunden|trzy kwadranse", 45],
    [
      "(?:an )?hour and a half|(?:one|1) and a half hours|anderthalb stunden|eineinhalb stunden|poltorej godziny|poltora godziny",
      90,
    ],
    ["(?:a )?half(?:-| an )hour|(?:eine )?halbe stunde|pol godziny|polgodzin\\p{L}*", 30],
    ["(?:a )?quarter(?: of an |-)hour|(?:eine )?viertelstunde\\p{L}*|kwadrans\\p{L}*", 15],
  ];
  for (const [pattern, minutes] of fixed) {
    eachFolded(folded, pattern, (match) => [
      { kind: "quarters", minutes, bound: boundAt(folded, match.index ?? 0) },
    ]);
  }
  eachFolded(folded, `${N} and a half hours|${N}einhalb stunden|${N} i pol godziny`, (match) => {
    const value = countValue(match[1] ?? match[2] ?? match[3] ?? "");
    return value === null
      ? null
      : [{ kind: "quarters", minutes: value * 60 + 30, bound: boundAt(folded, match.index ?? 0) }];
  });
  eachFolded(folded, `${N} and a half minutes|${N}einhalb minuten|${N} i pol minuty`, (match) => {
    const value = countValue(match[1] ?? match[2] ?? match[3] ?? "");
    const bound = boundAt(folded, match.index ?? 0);
    return value === null ? null : [quantity(value + 0.5, 1, "minutes", { step: 0.5, bound })];
  });
}

const ORDINAL_SHARE: Readonly<Record<string, number>> = {
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  tenth: 10,
  zweite: 2,
  dritte: 3,
  vierte: 4,
  funfte: 5,
  zehnte: 10,
  drugi: 2,
  trzeci: 3,
  czwarty: 4,
  piaty: 5,
  dziesiaty: 10,
};

const SHARE_WORDS: readonly [string, number][] = [
  ["three quarters|drei viertel|dreiviertel|trzy czwarte|trzech czwartych", 75],
  ["two thirds|zwei drittel|dwie trzecie|dwoch trzecich", 200 / 3],
  ["(?:a |one )?quarter|(?:ein )?viertel|jedna czwarta|jednej czwartej|cwierc", 25],
  ["(?:a |one )?third|(?:ein )?drittel|jedna trzecia|jednej trzeciej", 100 / 3],
  ["(?:a |one )?half|(?:die )?halfte|polow[aeyą]", 50],
];

/** Shares as fractions: N in M, every fourth, three quarters, die Hälfte, połowa. */
function fractionShares(folded: Folded): void {
  const of = "(?:in|out of|of|von|aus|na|z)";
  eachFolded(
    folded,
    `${N} ${of} (\\d{1,3}|${[...NUMBER_WORDS, "dziesieciu", "pieciu", "czterech", "trzech", "dwoch"].join("|")})`,
    (match) => {
      const part = countValue(match[1] ?? "");
      const whole = countValue(match[2] ?? "");
      if (
        part === null ||
        whole === null ||
        whole < 2 ||
        (whole > 10 && whole !== 100) ||
        part > whole
      )
        return null;
      return [
        { kind: "share", value: (part / whole) * 100, bound: boundAt(folded, match.index ?? 0) },
      ];
    },
  );
  eachFolded(
    folded,
    `(?:every|jede[rsn]?|co) (${Object.keys(ORDINAL_SHARE).join("|")})\\p{L}*`,
    (match) => {
      const whole = ORDINAL_SHARE[match[1] ?? ""];
      return whole === undefined
        ? null
        : [{ kind: "share", value: 100 / whole, bound: boundAt(folded, match.index ?? 0) }];
    },
  );
  for (const [pattern, value] of SHARE_WORDS) {
    eachFolded(folded, `(?<!the )(?:${pattern})`, (match) => [
      { kind: "share", value, bound: boundAt(folded, match.index ?? 0) },
    ]);
  }
}

const PARTS_OF_DAY =
  "(rano|z rana|wieczorem|po poludniu|morgens|fruh|abends|nachmittags|in the morning|in the evening|in the afternoon|uhr)";
const LATE_PARTS = /^(wieczorem|po poludniu|abends|nachmittags|in the evening|in the afternoon)$/;

/**
 * Hours named with a part of the day or with Uhr in words (7 a 8 rano, zwischen sieben und acht
 * Uhr), and a range after a word for hour (in the hour before, from 6 to 7; w godzinie od 6 do 7).
 */
function hourMarkers(folded: Folded): void {
  eachFolded(folded, `${N}(?: (?:a|i|und|and|bis|do|to|-|–) ${N})? ${PARTS_OF_DAY}`, (match) => {
    const late = LATE_PARTS.test(match[3] ?? "");
    const hours = [match[1], match[2]].flatMap((word) => {
      const value = word === undefined ? null : countValue(word);
      return value === null || value > 24 ? [] : [late && value < 12 ? value + 12 : value];
    });
    return hours.map((hour) => ({ kind: "time" as const, hour, minute: 0, utc: false }));
  });
  eachFolded(
    folded,
    `(?<=(?:hour|stunde|godzin\\p{L}*)[^.!?\\d]{0,24})(?:from|von|od) ${N} (?:to|bis|do|-|–) ${N}(?! ?(?:%|${PARTS_OF_DAY}|min|prozent|procent|percent))`,
    (match) => {
      const hours = [match[1], match[2]].map((word) =>
        word === undefined ? null : countValue(word),
      );
      if (hours.some((hour) => hour === null || hour > 24)) return null;
      return (hours as number[]).map((hour) => ({
        kind: "time" as const,
        hour,
        minute: 0,
        utc: false,
      }));
    },
  );
}

/** An ordinal day is a date and is checked: am 26., vom 3., on the 26th. */
function ordinalDays(folded: Folded): void {
  eachFolded(folded, "(?:am|vom|zum|bis zum|seit dem|ab dem) (\\d{1,2})\\.(?! ?\\d)", (match) =>
    day(match[1]),
  );
  eachFolded(folded, "(?:on|since|until|by|from|of) the (\\d{1,2})(?:st|nd|rd|th)", (match) =>
    day(match[1]),
  );
  eachFolded(folded, "the (\\d{1,2})(?:st|nd|rd|th)(?=[,.;:!?]|$)", (match) => day(match[1]));
}

function day(text: string | undefined): Reading[] | null {
  const value = Number(text);
  return value >= 1 && value <= 31 ? [{ kind: "date", year: null, month: null, day: value }] : null;
}

export function wordPasses(builder: Builder): void {
  const folded: Folded = { view: foldWithMap(builder.text), builder };
  ordinalDays(folded);
  clockWords(folded);
  quarterHours(folded);
  fractionShares(folded);
  hourMarkers(folded);
}

const UNREAD: Readonly<Record<"en" | "de" | "pl", RegExp>> = {
  en: /^(thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|dozens?)$/,
  de: /^(dreizehn|vierzehn|funfzehn|sechzehn|siebzehn|achtzehn|neunzehn|zwanzig|dreissig|vierzig|funfzig|sechzig|siebzig|achtzig|neunzig|\p{L}+und(zwanzig|dreissig|vierzig|funfzig|sechzig|siebzig|achtzig|neunzig)|(ein|zwei|drei|vier|funf|sechs|sieben|acht|neun)?hundert\p{L}*|(ein|zwei|drei|vier|funf|sechs|sieben|acht|neun|zehn)?tausend\p{L}*|millionen?|dutzend\p{L}*|anderthalb|\p{L}+einhalb)$/u,
  pl: /^((?!kil|par)\p{L}+(nascie|nastu|dziesci|dziestu|dziesiat|dziesieciu)|dwiescie|trzysta|czterysta|(piec|szesc|siedem|osiem|dziewiec)set|sto|stu|tysi\p{L}*|milion\p{L}*|poltor\p{L}*|tuzin\p{L}*)$/u,
};

/**
 * Number words that no pass read: each becomes a mention that cannot trace ("unread number"), so a
 * number the checker does not understand fails the answer instead of passing unseen.
 */
export function unreadWords(builder: Builder): void {
  const pattern = UNREAD[builder.language];
  const view = foldWithMap(builder.text);
  for (const match of view.text.matchAll(/\p{L}+/gu)) {
    if (!pattern.test(match[0])) continue;
    const start = view.origin[match.index ?? 0];
    const last = view.origin[(match.index ?? 0) + match[0].length - 1];
    if (start === undefined || last === undefined || !builder.claims.free(start, last + 1))
      continue;
    emit(builder, start, last + 1, [{ kind: "unread", word: builder.text.slice(start, last + 1) }]);
  }
}

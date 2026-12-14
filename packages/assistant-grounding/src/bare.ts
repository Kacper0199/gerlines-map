import { LINE_WORDS, type Names, nameMatcher, TRAIN_WORDS } from "./names.ts";
import type { Language } from "./render.ts";

/**
 * The refusal of bare numbers: after rendering, a digit or a number word of English, German or
 * Polish in the model's own prose refuses the draft, with its position. Exempt are the rendered
 * references, the names that came through the tool results and the ledger as whole names (RE7,
 * Halberstadt Hbf, Drei Annen Hohne), a train or line number after the category or train word it
 * stands with in the results (ICE 104, Zug 17420), and the numbers of a Markdown list (1., 2., 3.
 * in order at line starts); the code-built footer is not prose and is never passed here. The hard
 * words follow the rules of `BARE_NUMBER_RULES`; the words that look like numbers and are none
 * follow `NOT_NUMBER_RULES`.
 */

export interface Span {
  readonly start: number;
  readonly end: number;
}

export type BareKind = "digits" | "word";

export interface BareNumber {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly written: BareKind;
  /** The rule that refused it, one of `BARE_NUMBER_RULES`. */
  readonly rule: BareRule;
}

/** How each hard word is read; docs/assistant.md section 14 states them with their reasons. */
export const BARE_NUMBER_RULES = {
  digits:
    "any digit in any script outside a rendered reference, a name of the results or a Markdown list number",
  cardinal:
    "a cardinal number word of the three languages in any case form (two, zwei, dwa, dwóch, twenty, czterdzieści, hundert, a fortnight)",
  ordinal:
    "an ordinal from second on and counted from the end (second, dritte, czwarty, siedemnastej, penultimate, vorletzt, przedostatni); first and last name an end and pass",
  fraction:
    "half, quarter, third as a share and their forms (Hälfte, halb, Viertel, pół, połowa, kwadrans, ćwierć, wpół)",
  multiple:
    "a ratio or a count of times (twice, double the, tenfold, zweimal, doppelt, dwukrotnie, trzykrotnie)",
  couple:
    "a couple and a pair, which mean two, and ein Paar with a capital P; ein paar, kilka and parę mean a few, name no number and pass",
  relative:
    "a place or a day counted two away (übernächste, the stop after next, vorgestern, przedwczoraj, the day before yesterday)",
  single: "single and einzig, which state a count of one or, negated, of none",
  clock: "noon, midday, midnight and Mitternacht, which are times of day",
  compound:
    "a German or Polish word built on a number (zweistündig, dreimal, Viertelstunde, dwugodzinny, pięciominutowy)",
  roman: "a Roman numeral of two letters or more outside a name (IV, XII)",
  one_en:
    "English one, unless a pronoun: after the, this, each, no, next and the like, or before of or another",
  a_unit_en:
    "English a or an before minute, hour, second, percent, day, week or fortnight, which states one of them",
  once: "once, einmal and raz where they count: after only, nur or tylko, before a, pro, am, dziennie or na, and einmal umsteigen",
  ein_de:
    "German ein, eine and their forms only after nur, genau, mindestens, knapp, über and the like, or before Minute, Stunde, Sekunde, Prozent or Tag; otherwise an article",
  jeden_pl: "Polish jeden, jedna, jedno and their forms, unless before z or ze (one of)",
  unit_one_pl: "Polish minutę, godzinę and sekundę without a number, which state one of them",
} as const;
export type BareRule = keyof typeof BARE_NUMBER_RULES;

/** Words that look like numbers and are none, each decided by rule. */
export const NOT_NUMBER_RULES = {
  third_party:
    "third before party or parties, Drittanbieter, Drittpartei, Drittstaat, Drittland, osoby or strony trzecie: an outside party, no count",
  track:
    "single-track, double-track, zweigleisig, dreigleisig, jednotorowy, dwutorowy: a kind of line, not a value of the results",
  double:
    "double passes unless before the, as, that or a possessive, where it is a ratio (double-check, double-decker pass)",
  every_second:
    "every second, jeder zweite and co drugi stay refused: they state a share of one in two, which must come from a reference",
} as const;

/** Letters of Cyrillic and Greek that look like Latin ones, read as Latin inside a word. */
const CONFUSABLE: Readonly<Record<string, string>> = {
  а: "a",
  е: "e",
  о: "o",
  р: "p",
  с: "c",
  у: "y",
  х: "x",
  і: "i",
  ј: "j",
  ѕ: "s",
  к: "k",
  м: "m",
  н: "h",
  т: "t",
  в: "b",
  α: "a",
  ε: "e",
  ο: "o",
  ι: "i",
  κ: "k",
  ν: "v",
  ρ: "p",
  τ: "t",
  υ: "u",
  χ: "x",
};

/** Text folded for word lookup: lower case, no diacritics, ß as ss, ł as l, look-alike letters as Latin. */
export function foldWord(word: string): string {
  return word
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss")
    .replace(/[łŁ]/g, "l")
    .toLowerCase()
    .replace(/[а-яёіјѕα-ω]/g, (letter) => CONFUSABLE[letter] ?? letter);
}

const set = (words: string): ReadonlySet<string> => new Set(words.split(/\s+/).filter(Boolean));

const CARDINALS = set(`
  zero two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen
  eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred hundreds thousand thousands
  million millions billion billions dozen dozens fortnight fortnights
  null eins zwei zwo drei vier funf sechs sieben acht neun zehn elf zwolf dreizehn vierzehn funfzehn sechzehn
  siebzehn achtzehn neunzehn zwanzig dreissig vierzig funfzig sechzig siebzig achtzig neunzig hundert tausend
  millionen milliarde milliarden dutzend dutzende hunderte tausende
  dwa dwie dwoch dwu dwom dwoma dwiema trzy trzech trzem trzema cztery czterech czterem czterema piec pieciu
  piecioma szesc szesciu szescioma siedem siedmiu siedmioma osiem osmiu osmioma dziewiec dziewieciu dziewiecioma
  dziesiec dziesieciu dziesiecioma dwadziescia dwudziestu trzydziesci czterdziesci sto stu dwiescie dwustu trzysta
  trzystu czterysta czterystu tysiac tysiace tysiecy tysiaca milion miliony milionow miliard miliardy tuzin tuzina
  tuziny dwojka dwojki dwojke dwojce dwojek dwojkom dwojkami dwojkach czworo czworga czworgu czworgiem setka setki
  setke setce setek setkom setkami setkach
`);

const CARDINAL_ENDINGS = /(?:nascie|nastu|dziesci|dziesiat|dziesieciu|set)$/;

const ORDINALS = set(`
  second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth
  sixteenth seventeenth eighteenth nineteenth twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth
  ninetieth hundredth thousandth penultimate antepenultimate
`);

const POLISH_ORDINAL =
  /^(?:drug|trzec|czwart|piat|szost|siodm|osm|dziewiat|dziesiat|jedenast|dwunast|trzynast|czternast|pietnast|szesnast|siedemnast|osiemnast|dziewietnast|dwudziest|trzydziest|czterdziest|piecdziesiat|setn|tysieczn|przedostatn)(?:y|a|e|ego|ej|emu|ym|ych|ymi|i|ia|ie|iego|iej|iemu|im|ich|imi)$/;

const FRACTIONS = set(`
  half halves quarter quarters thirds
  halfte drittel viertel achtel
  pol polowa polowe polowy polowie poltorej poltora polgodziny polgodzinny cwierc kwadrans kwadranse kwadransa
  kwadransow wpol
`);

const MULTIPLES = set(
  "twice thrice triple quadruple doppelt doppelte doppelten zweifach dreifach dwukrotnie trzykrotnie podwojnie",
);
const FOLD = /^(?:two|three|four|five|six|seven|eight|nine|ten|twenty|hundred|thousand)fold$/;
const COUPLES = set("couple pair");
const SINGLES = set("single");
const RELATIVE_WORDS = set("vorgestern przedwczoraj");
const RELATIVE_STEMS = /^ubernachst/;
const CLOCK_WORDS = set("noon midday midnight mitternacht");
const ROMAN = /^(?=[IVXL]{2,})L?X{0,3}(?:IX|IV|V?I{0,3})$/;

/** German words that begin like a number and are none. */
const GERMAN_NOT_NUMBERS =
  /^(?:zweifel|zweig|achtung|achtsam|achten|achtet|achtest|elfenbein|dreist|halbwegs|neuntoter|vierer|drittanbiet|drittpartei|drittstaat|drittland|drittlander|(?:zwei|drei|vier)gleisig)/;
const GERMAN_STEMS =
  /^(?:zwei|zwo|drei|dritt|vier|funf|sechs|sieb|acht|neun|zehn|elf|zwolf|zwanzig|dreissig|hundert|tausend|halb|halft|viertel|doppel|dutzend|einund|einein|anderthalb|einzig|mitternacht|vorletzt)/;
const POLISH_STEMS =
  /^(?:dwu(?!torow)|trzy(?!m)|cztero|pieci|szescio|siedmio|osmio|dziewiecio|dziesiecio|kilkunast|kilkudziesi)/;

const EN_PRONOUN_BEFORE = set(`
  the this that which each every any no next previous last first other another same right wrong earlier later new
  old latest earliest fastest slowest best worst quickest such little
`);
const EN_PRONOUN_AFTER = set("of another");
const EN_UNITS = set("minute hour second percent day week fortnight");
const EN_COUNTING_BEFORE = set("only just exactly change changes changing");
const EN_ONCE_AFTER = set("a an per every daily more");
const EN_RATIO_AFTER = set("the as that its their his her");
const DE_ARTICLE = set("ein eine einen einem einer eines");
const DE_COUNTING_BEFORE = set(
  "nur genau lediglich bloss exakt mindestens hochstens knapp rund etwa ungefahr fast beinahe uber unter ca circa",
);
const DE_UNITS = set("minute stunde sekunde prozent prozentpunkt viertelstunde tag woche");
const DE_ONCE_AFTER = set("umsteigen umstieg umsteigt um pro am taglich die");
const PL_ONE = set("jeden jedna jedno jednego jednej jednemu jednym");
const PL_ONE_OF = set("z ze");
const PL_UNIT_ONE = set("minute godzine sekunde");
const PL_COUNTING_BEFORE = set("tylko jedynie dokladnie jeden");
const PL_ONCE_AFTER = set("dziennie na w");

/** Words of another language that are common words of this one. */
const NOT_NUMBERS_IN: Readonly<Record<Language, ReadonlySet<string>>> = {
  en: new Set(),
  de: new Set(),
  pl: set("ten"),
};

interface Token {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly folded: string;
  readonly digits: boolean;
}

const TOKEN = /[\p{L}\p{M}]+|\p{N}+/gu;

function token(text: string, start: number, end: number): Token {
  const part = text.slice(start, end);
  return { start, end, text: part, folded: foldWord(part), digits: /^\p{N}/u.test(part) };
}

/** Words and runs of digits, split where a rendered reference starts or ends. */
function tokensOf(text: string, cuts: readonly number[]): Token[] {
  const tokens: Token[] = [];
  let next = 0;
  for (const match of text.matchAll(TOKEN)) {
    let start = match.index ?? 0;
    const end = start + match[0].length;
    while (next < cuts.length && (cuts[next] as number) <= start) next += 1;
    for (let at = next; at < cuts.length && (cuts[at] as number) < end; at += 1) {
      tokens.push(token(text, start, cuts[at] as number));
      start = cuts[at] as number;
    }
    tokens.push(token(text, start, end));
  }
  return tokens;
}

/** Spans sorted by start, for a lookup in logarithmic time. */
class SpanIndex {
  private readonly spans: Span[];
  private readonly reach: number[];

  constructor(spans: readonly Span[]) {
    this.spans = [...spans].sort((a, b) => a.start - b.start);
    let furthest = -1;
    this.reach = this.spans.map((span) => {
      furthest = Math.max(furthest, span.end);
      return furthest;
    });
  }

  covers(start: number, end: number): boolean {
    let low = 0;
    let high = this.spans.length - 1;
    let last = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if ((this.spans[middle] as Span).start <= start) {
        last = middle;
        low = middle + 1;
      } else high = middle - 1;
    }
    for (let at = last; at >= 0 && (this.reach[at] as number) >= end; at -= 1) {
      if ((this.spans[at] as Span).end >= end) return true;
    }
    return false;
  }
}

const NAME_PIECE = /[\s-]|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u;

/** Where the names of the results stand in the text, longest first and not overlapping. */
export function nameSpans(text: string, names: Names): Span[] {
  const spans: Span[] = [];
  const lower = text.toLowerCase();
  for (const name of names.spans) {
    if (!lower.includes(name.toLowerCase().split(NAME_PIECE)[0] ?? "")) continue;
    for (const match of text.matchAll(nameMatcher(name))) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (spans.some((span) => start < span.end && end > span.start)) continue;
      spans.push({ start, end });
    }
  }
  return spans;
}

const IDENTIFIER_GAP = /^\.?[ \t\u00a0]*-?[ \t\u00a0]*$/;

/** Whether a number stands with the word before it as the results write it: ICE 104, Zug 17420, Linie 28, RE7 17420. */
function identifierExempt(
  before: Token | undefined,
  number: string,
  names: Names,
  afterName: boolean,
): boolean {
  if (afterName && names.trainNumbers.has(number)) return true;
  if (!before) return false;
  const word = before.folded;
  return (
    names.pairs.has(`${word} ${number}`) ||
    (TRAIN_WORDS.has(word) && names.trainNumbers.has(number)) ||
    (LINE_WORDS.has(word) && names.lineNumbers.has(number))
  );
}

/** The span a number exempt as an identifier covers, with the word before it, or null. */
function identifierAt(
  text: string,
  tokens: readonly Token[],
  index: number,
  names: Names,
  named: readonly Span[],
): Span | null {
  const current = tokens[index] as Token;
  const next = tokens[index + 1];
  const suffix = next && next.start === current.end && /^[a-z]$/.test(next.folded) ? next : null;
  const number = `${current.folded}${suffix?.folded ?? ""}`;
  const before = tokens[index - 1];
  const joined = before !== undefined && IDENTIFIER_GAP.test(text.slice(before.end, current.start));
  const afterName = named.some(
    (span) => span.end <= current.start && IDENTIFIER_GAP.test(text.slice(span.end, current.start)),
  );
  if (!identifierExempt(joined ? before : undefined, number, names, afterName)) return null;
  return { start: joined && before ? before.start : current.start, end: (suffix ?? current).end };
}

function identifierSpans(
  text: string,
  tokens: readonly Token[],
  names: Names,
  named: readonly Span[],
): Span[] {
  return tokens.flatMap((current, index) =>
    current.digits ? (identifierAt(text, tokens, index, names, named) ?? []) : [],
  );
}

const LIST_MARKER = /^[ \t]*(\d{1,2})[.)][ \t]/;

/** The numbers of a Markdown ordered list, 1. 2. 3. in order at line starts: structure, not a count. */
function listMarkerSpans(text: string): Span[] {
  const spans: Span[] = [];
  let expected = 1;
  let offset = 0;
  for (const line of text.split("\n")) {
    const match = LIST_MARKER.exec(line);
    if (match) {
      const at = offset + line.indexOf(match[1] as string);
      if (Number(match[1]) === expected) {
        spans.push({ start: at, end: at + (match[1] as string).length });
        expected += 1;
      } else expected = Number.NaN;
    } else if (line.trim() !== "") expected = 1;
    offset += line.length + 1;
  }
  return spans;
}

const LEXICON: readonly (readonly [ReadonlySet<string>, BareRule])[] = [
  [CARDINALS, "cardinal"],
  [ORDINALS, "ordinal"],
  [FRACTIONS, "fraction"],
  [MULTIPLES, "multiple"],
  [COUPLES, "couple"],
  [CLOCK_WORDS, "clock"],
];

/** A word that is a number in itself, whatever stands around it. */
function lexicalRule(word: string, language: Language): BareRule | null {
  if (NOT_NUMBERS_IN[language].has(word)) return null;
  const listed = LEXICON.find(([words]) => words.has(word));
  if (listed) return listed[1];
  if (FOLD.test(word)) return "multiple";
  if (RELATIVE_WORDS.has(word) || RELATIVE_STEMS.test(word)) return "relative";
  if (POLISH_ORDINAL.test(word)) return "ordinal";
  if (language === "pl" && CARDINAL_ENDINGS.test(word)) return "cardinal";
  if (language === "pl" && POLISH_STEMS.test(word)) return "compound";
  if (language === "de" && GERMAN_STEMS.test(word) && !GERMAN_NOT_NUMBERS.test(word)) {
    return "compound";
  }
  return null;
}

interface Around {
  readonly previous: string;
  readonly beforeThat: string;
  readonly next: string;
}

/** Words of every language that need the words around them. */
function sharedRule(word: string, around: Around): BareRule | null | undefined {
  if (word === "third" && (around.next === "party" || around.next === "parties")) return null;
  if (word === "trzecie" && ["osoby", "strony", "podmioty"].includes(around.previous)) return null;
  if (SINGLES.has(word)) return around.next === "track" ? null : "single";
  if (word === "double") return EN_RATIO_AFTER.has(around.next) ? "multiple" : null;
  return undefined;
}

/** English one as a pronoun: the one, each one, the only one, one of, one another. */
function englishPronoun(around: Around): boolean {
  return (
    EN_PRONOUN_BEFORE.has(around.previous) ||
    EN_PRONOUN_AFTER.has(around.next) ||
    (around.previous === "only" && around.beforeThat === "the")
  );
}

/** The word before a relative word that counts two away: after next, before yesterday. */
const EN_RELATIVE: Readonly<Record<string, string>> = { next: "after", yesterday: "before" };

function englishRule(word: string, around: Around): BareRule | null {
  if (word === "one") return englishPronoun(around) ? null : "one_en";
  if (EN_RELATIVE[word] !== undefined && EN_RELATIVE[word] === around.previous) return "relative";
  if ((word === "score" || word === "scores") && around.next === "of") return "cardinal";
  if (word === "once") {
    return EN_COUNTING_BEFORE.has(around.previous) || EN_ONCE_AFTER.has(around.next)
      ? "once"
      : null;
  }
  return (word === "a" || word === "an") && EN_UNITS.has(around.next) ? "a_unit_en" : null;
}

function germanRule(word: string, around: Around): BareRule | null {
  if (word === "einmal") {
    return DE_COUNTING_BEFORE.has(around.previous) || DE_ONCE_AFTER.has(around.next)
      ? "once"
      : null;
  }
  if (!DE_ARTICLE.has(word)) return null;
  const counted =
    DE_COUNTING_BEFORE.has(around.previous) ||
    (around.previous === "als" && ["mehr", "weniger"].includes(around.beforeThat)) ||
    DE_UNITS.has(around.next);
  return counted ? "ein_de" : null;
}

function polishRule(word: string, around: Around): BareRule | null {
  if (word === "raz") {
    return PL_COUNTING_BEFORE.has(around.previous) || PL_ONCE_AFTER.has(around.next)
      ? "once"
      : null;
  }
  if (PL_ONE.has(word)) return PL_ONE_OF.has(around.next) ? null : "jeden_pl";
  return PL_UNIT_ONE.has(word) ? "unit_one_pl" : null;
}

const CONTEXT_RULES: Readonly<Record<Language, (word: string, around: Around) => BareRule | null>> =
  {
    en: englishRule,
    de: germanRule,
    pl: polishRule,
  };

function numberWordRule(
  tokens: readonly Token[],
  index: number,
  language: Language,
): BareRule | null {
  const current = tokens[index] as Token;
  const around: Around = {
    previous: tokens[index - 1]?.folded ?? "",
    beforeThat: tokens[index - 2]?.folded ?? "",
    next: tokens[index + 1]?.folded ?? "",
  };
  if (ROMAN.test(current.text)) return "roman";
  if (current.text === "Paar" && DE_ARTICLE.has(around.previous)) return "couple";
  const shared = sharedRule(current.folded, around);
  if (shared !== undefined) return shared;
  return lexicalRule(current.folded, language) ?? CONTEXT_RULES[language](current.folded, around);
}

const DIGIT_JOINERS = /^[.,:   '’]$/;

/** Digits next to a refused run of digits join it: 320,732, 17:09, 1 234. */
function joinsLast(found: readonly BareNumber[], text: string, current: Token): boolean {
  const last = found[found.length - 1];
  if (last?.written !== "digits") return false;
  const gap = text.slice(last.end, current.start);
  return gap === "" || DIGIT_JOINERS.test(gap);
}

function digitsAt(text: string, tokens: readonly Token[], index: number): BareNumber {
  const current = tokens[index] as Token;
  const suffix = tokens[index + 1];
  const end =
    suffix && suffix.start === current.end && !suffix.digits && suffix.text.length <= 2
      ? suffix.end
      : current.end;
  return {
    start: current.start,
    end,
    text: text.slice(current.start, end),
    written: "digits",
    rule: "digits",
  };
}

/**
 * Every bare number of a rendered answer: digits and number words of the model's own prose.
 * `exempt` are the spans of rendered references.
 */
export function bareNumbers(
  text: string,
  exempt: readonly Span[],
  names: Names,
  language: Language,
): BareNumber[] {
  const cuts = [...new Set(exempt.flatMap((span) => [span.start, span.end]))].sort((a, b) => a - b);
  const tokens = tokensOf(text, cuts);
  const named = nameSpans(text, names);
  const covered = new SpanIndex([
    ...exempt,
    ...named,
    ...identifierSpans(text, tokens, names, named),
    ...listMarkerSpans(text),
  ]);
  const found: BareNumber[] = [];
  tokens.forEach((current, index) => {
    if (covered.covers(current.start, current.end)) return;
    if (/\p{N}/u.test(current.text)) {
      const last = found[found.length - 1];
      if (last && joinsLast(found, text, current)) {
        found[found.length - 1] = {
          ...last,
          end: current.end,
          text: text.slice(last.start, current.end),
        };
      } else found.push(digitsAt(text, tokens, index));
      return;
    }
    if (current.start < (found[found.length - 1]?.end ?? -1)) return;
    const rule = numberWordRule(tokens, index, language);
    if (rule !== null) {
      found.push({
        start: current.start,
        end: current.end,
        text: current.text,
        written: "word",
        rule,
      });
    }
  });
  return [...found, ...spacedNumbers(text, tokens, covered, language)].sort(
    (a, b) => a.start - b.start,
  );
}

/** Letters spaced out (s i x t y): a run of single letters that spells a number word is refused as one. */
function spacedNumbers(
  text: string,
  tokens: readonly Token[],
  covered: SpanIndex,
  language: Language,
): BareNumber[] {
  const found: BareNumber[] = [];
  let run: Token[] = [];
  const close = () => {
    const first = run[0];
    const last = run[run.length - 1];
    const word = run.map((item) => item.folded).join("");
    if (first && last && run.length >= 3 && lexicalRule(word, language) !== null) {
      found.push({
        start: first.start,
        end: last.end,
        text: text.slice(first.start, last.end),
        written: "word",
        rule: "cardinal",
      });
    }
    run = [];
  };
  for (const current of tokens) {
    const single =
      current.text.length === 1 && !current.digits && !covered.covers(current.start, current.end);
    const previous = run[run.length - 1];
    if (single && previous && text.slice(previous.end, current.start) === " ") run.push(current);
    else {
      close();
      if (single) run = [current];
    }
  }
  close();
  return found;
}

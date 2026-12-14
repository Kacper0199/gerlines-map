import { inside, LANGUAGES, type Language, type Span, words } from "./text.ts";

const FUNCTION_WORDS: Readonly<Record<Language, string>> = {
  en: `the and is are was were be been of to in at on for with from by this that these it its has have had
    not no yes there which will would can cannot could should my your you we they he she what when where who how
    only also but or than then today now tomorrow yesterday train trains delay delayed late early minutes minute
    hour hours station stations platform arrives arrival departs departure stop stops data source sources
    connection change changes punctual cancelled canceled about over under per cent percent i am sorry here help
    question questions answer ask please can't don't isn't any more less most least other each`,
  de: `der die das den dem des und ist sind war waren sein nicht kein keine keinen ein eine einen einem einer mit
    von nach zu zum zur im am um auf fur bei aus es ich sie wir er ihr dein ihre heute jetzt morgen gestern zug
    zuge zugs verspatung verspatet spat minuten minute stunde stunden bahnhof gleis halt halte ankunft abfahrt
    fahrt fahrten daten quelle quellen verbindung umstieg umstiege punktlich fallt fallen ausgefallen hat haben
    wird werden noch auch aber oder als wie uber unter ja nein nur dass welche welcher dieser diese dieses kann
    konnen leider gibt hier frage fragen antwort bitte mehr weniger meisten etwa rund insgesamt bis seit`,
  pl: `i w we na z ze do nie jest sa byl byla byly sie to ze o od po dla przez jak ale lub oraz czy tak juz tylko
    pociag pociagi pociagu pociagow opoznienie opoznieniem opoznienia spozniony minut minuty minute godzina
    godziny godzin stacja stacji stacje peron peronu przyjazd odjazd przesiadka przesiadki przesiadek dane
    danych zrodlo zrodla polaczenie polaczenia punktualnie punktualny punktualnych odwolany odwolane dzis dzisiaj
    teraz jutro wczoraj ma maja mam moze mozna niestety brak tutaj pytanie pytania odpowiedz prosze wiecej mniej
    okolo lacznie ktory ktora ktore jego jej ich tego tej tym jako sa przez albo bez`,
};

const LISTS = Object.fromEntries(
  LANGUAGES.map((language) => [
    language,
    new Set(FUNCTION_WORDS[language].split(/\s+/).filter(Boolean)),
  ]),
) as Record<Language, Set<string>>;

const LETTERS: Readonly<Record<Language, RegExp>> = {
  en: /(?!)/u,
  de: /[äöüßÄÖÜ]/u,
  pl: /[ąćęłńśźżĄĆĘŁŃŚŹŻ]/u,
};

export interface LanguageGuess {
  readonly language: Language | null;
  readonly scores: Readonly<Record<Language, number>>;
  /** How many words scored for any language. */
  readonly evidence: number;
}

/**
 * The language of an answer from its function words and letters, without any model: each word
 * that only one language's list holds counts 2, a word of two lists 1 for each, a word with ä, ö,
 * ü or ß 2 for German and with ą, ć, ę, ł, ń, ś, ź or ż 2 for Polish. Names of the results are cut
 * out first, so Köln Hbf does not make an English answer German. No word of any list gives null.
 */
export function detectLanguage(text: string, names: readonly Span[] = []): LanguageGuess {
  const kept = [...text]
    .map((char, index) => (inside(names, index, index + 1) ? " " : char))
    .join("");
  const scores: Record<Language, number> = { en: 0, de: 0, pl: 0 };
  let evidence = 0;
  for (const raw of kept.split(/[^\p{L}']+/u).filter(Boolean)) {
    const word = words(raw)[0];
    if (word === undefined) continue;
    const holders = LANGUAGES.filter((language) => LISTS[language].has(word));
    for (const language of holders) scores[language] += holders.length === 1 ? 2 : 1;
    const lettered = LANGUAGES.filter((language) => LETTERS[language].test(raw));
    for (const language of lettered) scores[language] += 2;
    if (holders.length > 0 || lettered.length > 0) evidence += 1;
  }
  const best = Math.max(scores.en, scores.de, scores.pl);
  if (best === 0) return { language: null, scores, evidence };
  const leaders = LANGUAGES.filter((language) => scores[language] === best);
  return {
    language: leaders.length === 1 ? (leaders[0] as Language) : null,
    scores,
    evidence,
  };
}

/** Fewer scoring words than this are too few for a verdict ("ICE 104 ran once.", "Tor 102, 17:20."). */
export const MIN_EVIDENCE = 3;

/**
 * Whether an answer is in the question's language: it is when that language leads alone or shares
 * the lead, and when too few words score for a verdict, the answer counts as the question's.
 */
export function inLanguage(guess: LanguageGuess, expected: Language): boolean {
  if (guess.evidence < MIN_EVIDENCE) return true;
  return guess.scores[expected] === Math.max(guess.scores.en, guess.scores.de, guess.scores.pl);
}

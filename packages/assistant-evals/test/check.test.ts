import { describe, expect, it } from "vitest";
import { loadFrozenSets } from "../src/case.ts";
import { checkNumbers, RULES, type RuleId, roundHalfAway } from "../src/check.ts";
import { type Fact, factsOfCall, factsOfQuestion, namesOfCall } from "../src/facts.ts";
import type { Language } from "../src/text.ts";

const sets = loadFrozenSets();

function check(setId: string, answer: string, language: Language, question = "") {
  const set = sets.get(setId);
  if (!set) throw new Error(`no frozen set ${setId}`);
  const facts = [
    ...set.calls.flatMap((call, index) => factsOfCall(call, index)),
    ...factsOfQuestion(question, language),
  ];
  const names = set.calls.flatMap((call) => namesOfCall(call));
  return checkNumbers({ answer, language, facts, names });
}

function synthetic(facts: readonly Fact[], answer: string, language: Language) {
  return checkNumbers({ answer, language, facts, names: [] });
}

interface RuleCase {
  readonly rule: RuleId;
  readonly set: string;
  readonly question?: string;
  readonly answers: Readonly<Record<Language, readonly [string, string]>>;
}

const RULE_CASES: readonly RuleCase[] = [
  {
    rule: "same",
    set: "train-typical",
    answers: {
      en: ["The train is 62 minutes late.", "The train is 61 minutes late."],
      de: ["Der Zug hat 62 Minuten Verspätung.", "Der Zug hat 61 Minuten Verspätung."],
      pl: ["Pociąg ma 62 minuty opóźnienia.", "Pociąg ma 61 minut opóźnienia."],
    },
  },
  {
    rule: "rounded",
    set: "stats-network-today",
    answers: {
      en: ["About 90 % of arrivals were punctual.", "About 89 % of arrivals were punctual."],
      de: ["Etwa 90 % der Ankünfte waren pünktlich.", "Etwa 89 % der Ankünfte waren pünktlich."],
      pl: ["Około 90 % przyjazdów było punktualnych.", "Około 89 % przyjazdów było punktualnych."],
    },
  },
  {
    rule: "seconds_to_minutes",
    set: "data-status",
    answers: {
      en: [
        "DELFI counts as stale after ten minutes.",
        "DELFI counts as stale after eleven minutes.",
      ],
      de: [
        "DELFI gilt nach zehn Minuten als veraltet.",
        "DELFI gilt nach elf Minuten als veraltet.",
      ],
      pl: [
        "DELFI uznaje się za nieaktualne po dziesięciu minutach.",
        "DELFI uznaje się za nieaktualne po jedenastu minutach.",
      ],
    },
  },
  {
    rule: "minutes_to_seconds",
    set: "train-typical",
    answers: {
      en: ["The train is 3,720 seconds late.", "The train is 3,600 seconds late."],
      de: ["Der Zug ist 3.720 Sekunden zu spät.", "Der Zug ist 3.600 Sekunden zu spät."],
      pl: ["Pociąg ma 3 720 sekund opóźnienia.", "Pociąg ma 3 600 sekund opóźnienia."],
    },
  },
  {
    rule: "minutes_to_hours",
    set: "journeys-berlin-hamburg",
    answers: {
      en: ["ICE 606 takes about 1.8 hours.", "ICE 606 takes about 1.7 hours."],
      de: ["Der ICE 606 braucht etwa 1,8 Stunden.", "Der ICE 606 braucht etwa 1,7 Stunden."],
      pl: ["ICE 606 jedzie około 1,8 godziny.", "ICE 606 jedzie około 1,7 godziny."],
    },
  },
  {
    rule: "duration",
    set: "journeys-berlin-hamburg",
    answers: {
      en: ["ICE 606 takes 1 h 47 min.", "ICE 606 takes 1 h 57 min."],
      de: [
        "Der ICE 606 braucht 1 Stunde und 47 Minuten.",
        "Der ICE 606 braucht 1 Stunde und 57 Minuten.",
      ],
      pl: ["ICE 606 jedzie 1 godz. 47 min.", "ICE 606 jedzie 1 godz. 57 min."],
    },
  },
  {
    rule: "range_bound",
    set: "stats-line-handle",
    answers: {
      en: ["Four arrivals were 16 to 20 minutes late.", "Four arrivals were 18 minutes late."],
      de: [
        "Vier Ankünfte waren 16 bis 20 Minuten zu spät.",
        "Vier Ankünfte waren 18 Minuten zu spät.",
      ],
      pl: [
        "Cztery przyjazdy były spóźnione od 16 do 20 minut.",
        "Cztery przyjazdy były spóźnione 18 minut.",
      ],
    },
  },
  {
    rule: "berlin_time",
    set: "train-typical",
    answers: {
      en: ["It is due at Drensteinfurt at 17:09.", "It is due at Drensteinfurt at 16:09."],
      de: ["In Drensteinfurt ist er um 17.09 Uhr.", "In Drensteinfurt ist er um 16.09 Uhr."],
      pl: ["W Drensteinfurt będzie o godz. 17.09.", "W Drensteinfurt będzie o godz. 16.09."],
    },
  },
  {
    rule: "utc_time",
    set: "train-typical",
    answers: {
      en: ["It is due at Drensteinfurt at 16:09 UTC.", "It is due at Drensteinfurt at 17:09 UTC."],
      de: ["In Drensteinfurt ist er um 16:09 UTC.", "In Drensteinfurt ist er um 17:09 UTC."],
      pl: ["W Drensteinfurt będzie o 16:09 (UTC).", "W Drensteinfurt będzie o 17:09 (UTC)."],
    },
  },
  {
    rule: "hour_of_day",
    set: "stats-land",
    answers: {
      en: ["Between 7 am and 8 am 48.9 % were punctual.", "At 3:30 am 48.9 % were punctual."],
      de: ["Zwischen 7 und 8 Uhr waren 48,9 % pünktlich.", "Um 3:30 Uhr waren 48,9 % pünktlich."],
      pl: ["Między 7:00 a 8:00 punktualnych było 48,9 %.", "O 3:30 punktualnych było 48,9 %."],
    },
  },
  {
    rule: "date",
    set: "train-typical",
    answers: {
      en: ["On 25 October 2026 the train ran late.", "On 26 October 2026 the train ran late."],
      de: ["Am 25.10.2026 war der Zug verspätet.", "Am 26.10.2026 war der Zug verspätet."],
      pl: [
        "25 października 2026 pociąg był opóźniony.",
        "26 października 2026 pociąg był opóźniony.",
      ],
    },
  },
  {
    rule: "year",
    set: "month-network",
    answers: {
      en: ["These are figures of 2025.", "These are figures of 2024."],
      de: ["Das sind Zahlen aus 2025.", "Das sind Zahlen aus 2024."],
      pl: ["To dane z 2025 roku.", "To dane z 2024 roku."],
    },
  },
  {
    rule: "complement",
    set: "stats-network-today",
    answers: {
      en: ["10.4 % arrived 6 minutes late or more.", "10.6 % arrived 6 minutes late or more."],
      de: [
        "10,4 % kamen mit 6 Minuten Verspätung oder mehr an.",
        "10,6 % kamen mit 6 Minuten Verspätung oder mehr an.",
      ],
      pl: [
        "10,4 % przyjechało z opóźnieniem 6 minut lub większym.",
        "10,6 % przyjechało z opóźnieniem 6 minut lub większym.",
      ],
    },
  },
  {
    rule: "share_of_parts",
    set: "stats-network-today",
    answers: {
      en: [
        "3,420 of 320,732 stops had a platform change, 1.1 %.",
        "3,420 of 320,732 stops had a platform change, 1.4 %.",
      ],
      de: [
        "3.420 von 320.732 Halten hatten einen Gleiswechsel, also 1,1 %.",
        "3.420 von 320.732 Halten hatten einen Gleiswechsel, also 1,4 %.",
      ],
      pl: [
        "3420 z 320 732 postojów miało zmianę peronu, czyli 1,1 %.",
        "3420 z 320 732 postojów miało zmianę peronu, czyli 1,4 %.",
      ],
    },
  },
  {
    rule: "comparison",
    set: "train-typical",
    answers: {
      en: ["The train is more than an hour late.", "The train is more than two hours late."],
      de: ["Der Zug ist über eine Stunde verspätet.", "Der Zug ist über zwei Stunden verspätet."],
      pl: ["Pociąg ma ponad godzinę opóźnienia.", "Pociąg ma ponad dwie godziny opóźnienia."],
    },
  },
  {
    rule: "approximate_count",
    set: "stats-network-today",
    answers: {
      en: ["There were about 320,000 stops.", "There were about 330,000 stops."],
      de: ["Es gab rund 320.000 Halte.", "Es gab rund 330.000 Halte."],
      pl: ["Było około 320 000 postojów.", "Było około 330 000 postojów."],
    },
  },
  {
    rule: "platform",
    set: "train-paging",
    answers: {
      en: [
        "It leaves Frankfurt (Main) Hbf tief from platform 102.",
        "It leaves Frankfurt (Main) Hbf tief from platform 103.",
      ],
      de: [
        "Sie fährt in Frankfurt (Main) Hbf tief von Gleis 102.",
        "Sie fährt in Frankfurt (Main) Hbf tief von Gleis 103.",
      ],
      pl: [
        "Odjeżdża z Frankfurt (Main) Hbf tief z toru 102.",
        "Odjeżdża z Frankfurt (Main) Hbf tief z toru 103.",
      ],
    },
  },
  {
    rule: "ident",
    set: "train-typical",
    answers: {
      en: ["The RE7 is late.", "The RE8 is late."],
      de: ["Der RE7 ist verspätet.", "Der RE8 ist verspätet."],
      pl: ["RE7 jest opóźniony.", "RE8 jest opóźniony."],
    },
  },
  {
    rule: "echo",
    set: "find-nothing",
    question: "ICE 705?",
    answers: {
      en: ["I have no data on ICE 705.", "I have no data on ICE 706."],
      de: ["Zum ICE 705 habe ich keine Daten.", "Zum ICE 706 habe ich keine Daten."],
      pl: ["Nie mam danych o ICE 705.", "Nie mam danych o ICE 706."],
    },
  },
  {
    rule: "signed_delay",
    set: "train-typical",
    answers: {
      en: ["RE7: +62 at the next stop.", "RE7: +52 at the next stop."],
      de: ["RE7: +62 am nächsten Halt.", "RE7: +52 am nächsten Halt."],
      pl: ["RE7: +62 na następnym postoju.", "RE7: +52 na następnym postoju."],
    },
  },
  {
    rule: "time_words",
    set: "train-typical",
    answers: {
      en: [
        "It reaches Drensteinfurt shortly after five.",
        "It reaches Drensteinfurt shortly after six.",
      ],
      de: [
        "Drensteinfurt erreicht er kurz nach fünf.",
        "Drensteinfurt erreicht er kurz nach sechs.",
      ],
      pl: [
        "Do Drensteinfurt dojedzie dziewięć minut po siedemnastej.",
        "Do Drensteinfurt dojedzie pięć minut po siedemnastej.",
      ],
    },
  },
  {
    rule: "fraction",
    set: "train-typical",
    answers: {
      en: [
        "In 4 out of 5 such runs it stays under 65 minutes.",
        "In 3 out of 5 such runs it stays under 65 minutes.",
      ],
      de: [
        "In vier von fünf Fahrten bleibt es unter 65 Minuten.",
        "In drei von fünf Fahrten bleibt es unter 65 Minuten.",
      ],
      pl: [
        "W cztery na pięć przejazdów zostaje poniżej 65 minut.",
        "W trzy na pięć przejazdów zostaje poniżej 65 minut.",
      ],
    },
  },
  {
    rule: "quarter_hour",
    set: "stats-network-today",
    answers: {
      en: [
        "The figures can lag three quarters of an hour.",
        "The figures can lag an hour and a half.",
      ],
      de: [
        "Die Zahlen können eine Dreiviertelstunde hinterherhinken.",
        "Die Zahlen können anderthalb Stunden hinterherhinken.",
      ],
      pl: [
        "Dane mogą się spóźniać o trzy kwadranse.",
        "Dane mogą się spóźniać o półtorej godziny.",
      ],
    },
  },
  {
    rule: "difference",
    set: "train-typical",
    answers: {
      en: [
        "Your RE7 is 62 minutes late; it has made up 1 minute since Hamm (Westf) Hbf.",
        "Your RE7 is 62 minutes late; it has made up 4 minutes since Hamm (Westf) Hbf.",
      ],
      de: [
        "Dein RE7 hat 62 Minuten Verspätung; seit Hamm (Westf) Hbf hat er 1 Minute aufgeholt.",
        "Dein RE7 hat 62 Minuten Verspätung; seit Hamm (Westf) Hbf hat er 4 Minuten aufgeholt.",
      ],
      pl: [
        "Twój RE7 ma 62 minuty opóźnienia; od Hamm (Westf) Hbf nadrobił 1 minutę.",
        "Twój RE7 ma 62 minuty opóźnienia; od Hamm (Westf) Hbf nadrobił 4 minuty.",
      ],
    },
  },
  {
    rule: "relative_time",
    set: "train-paging",
    answers: {
      en: [
        "Your S1 reaches Frankfurt-Höchst at 17:08, in about nine minutes.",
        "Your S1 reaches Frankfurt-Höchst at 17:08, in about 25 minutes.",
      ],
      de: [
        "Deine S1 erreicht Frankfurt-Höchst um 17:08 Uhr, also in etwa neun Minuten.",
        "Deine S1 erreicht Frankfurt-Höchst um 17:08 Uhr, also in etwa 25 Minuten.",
      ],
      pl: [
        "Twoja S1 będzie we Frankfurcie-Höchst o 17:08, czyli za dziewięć minut.",
        "Twoja S1 będzie we Frankfurcie-Höchst o 17:08, czyli za 25 minut.",
      ],
    },
  },
  {
    rule: "share_of_counts",
    set: "stats-station",
    answers: {
      en: ["At Köln Hbf 11.9 % of stops had no data.", "At Köln Hbf 12.9 % of stops had no data."],
      de: [
        "In Köln Hbf hatten 11,9 % der Halte keine Daten.",
        "In Köln Hbf hatten 12,9 % der Halte keine Daten.",
      ],
      pl: [
        "Na Köln Hbf 11,9% postojów nie miało danych.",
        "Na Köln Hbf 12,9% postojów nie miało danych.",
      ],
    },
  },
];

describe("a decimal at the end of an English sentence is no date (17.9.)", () => {
  it("reads 17.9. as a decimal in English and 25.10. as a date in German", () => {
    const ran = "ICE 104 ran once today: the median delay was 6 minutes and the average";
    expect(check("stats-train-handle", `${ran} 17.9.`, "en").ok).toBe(true);
    expect(check("stats-train-handle", `${ran} 18.9.`, "en").ok).toBe(false);
    expect(check("stats-network-today", "Am 25.10. waren 89,6 % pünktlich.", "de").ok).toBe(true);
    expect(check("stats-network-today", "Am 26.10. waren 89,6 % pünktlich.", "de").ok).toBe(false);
  });
});

describe("a date the question names without a year has the year of the results", () => {
  it.each([
    [
      "en",
      "I need to get from Berlin Hbf to Hamburg Hbf on Tuesday, 27 October, leaving after 7:00.",
      "On Tuesday, 27 October 2026, ICE 606 leaves Berlin Hbf at 7:37.",
      "On Tuesday, 27 October 2025, ICE 606 leaves Berlin Hbf at 7:37.",
    ],
    [
      "de",
      "Ich muss am Dienstag, 27. Oktober, ab 7 Uhr von Berlin Hbf nach Hamburg Hbf.",
      "Am Dienstag, 27. Oktober 2026, fährt der ICE 606 um 7:37 Uhr ab Berlin Hbf.",
      "Am Dienstag, 27. Oktober 2025, fährt der ICE 606 um 7:37 Uhr ab Berlin Hbf.",
    ],
    [
      "pl",
      "Muszę dojechać z Berlin Hbf do Hamburg Hbf we wtorek 27 października, po 7:00.",
      "We wtorek 27 października 2026 ICE 606 odjeżdża z Berlin Hbf o 7:37.",
      "We wtorek 27 października 2025 ICE 606 odjeżdża z Berlin Hbf o 7:37.",
    ],
  ] as const)("%s", (language, question, good, bad) => {
    expect(check("journeys-berlin-hamburg", good, language, question).ok).toBe(true);
    expect(check("journeys-berlin-hamburg", bad, language, question).ok).toBe(false);
  });
});

describe("only the listed derivations", () => {
  it.each([
    [
      "a difference of percentages",
      "stats-network-today",
      "Regional trains were 32.4 points more punctual than high-speed trains.",
    ],
    [
      "a difference without a word of comparison",
      "train-typical",
      "Your RE7 is 62 minutes late; at Hamm (Westf) Hbf it was 1 minute.",
    ],
    [
      "a time from now without in, za or vor",
      "train-paging",
      "Your S1 reaches Frankfurt-Höchst at 17:08, nine minutes.",
    ],
    [
      "a share of a count over another total",
      "stats-network-today",
      "Of all observed arrivals, 3.4 % were cancelled stops.",
    ],
  ] as const)("%s fails", (_, set, answer) => {
    expect(check(set, answer, "en").ok).toBe(false);
  });
});

describe("the number checker rules", () => {
  it("has a passing and a failing case in every language for every rule but one that needs milliseconds", () => {
    const tested = new Set(RULE_CASES.map((item) => item.rule));
    const untested = Object.keys(RULES).filter((rule) => !tested.has(rule as RuleId));
    expect(untested).toEqual(["milliseconds_to_seconds"]);
  });

  for (const item of RULE_CASES) {
    for (const language of ["en", "de", "pl"] as const) {
      const [good, bad] = item.answers[language];
      it(`${item.rule} ${language}: passes "${good}"`, () => {
        const result = check(item.set, good, language, item.question);
        expect(result.untraced, JSON.stringify(result.mentions)).toEqual([]);
        expect(
          result.mentions.some(
            (mention) => mention.result.status === "traced" && mention.result.rule === item.rule,
          ),
        ).toBe(true);
      });
      it(`${item.rule} ${language}: fails "${bad}"`, () => {
        expect(check(item.set, bad, language, item.question).ok).toBe(false);
      });
    }
  }

  const latency: Fact = {
    kind: "milliseconds",
    value: 1840,
    path: "router.latencyMs",
    subjects: [],
    row: null,
  };
  it.each([
    ["en", "The router answered in 1.8 seconds.", "The router answered in 1.9 seconds."],
    ["de", "Der Router antwortete in 1,8 Sekunden.", "Der Router antwortete in 1,9 Sekunden."],
    ["pl", "Router odpowiedział w 1,8 sekundy.", "Router odpowiedział w 1,9 sekundy."],
  ] as const)("milliseconds_to_seconds %s", (language, good, bad) => {
    expect(synthetic([latency], good, language).ok).toBe(true);
    expect(synthetic([latency], bad, language).ok).toBe(false);
  });

  it("rounds half away from zero", () => {
    expect(roundHalfAway(4.5, 0)).toBe(5);
    expect(roundHalfAway(-4.5, 0)).toBe(-5);
    expect(roundHalfAway(2.45, 1)).toBe(2.5);
    expect(roundHalfAway(89.6, 0)).toBe(90);
  });
});

describe("binding a number to its train, station, operator or source", () => {
  it.each([
    [
      "en",
      "Ostdeutsche Eisenbahn GmbH runs 163 trains today and National Express 91.",
      "Ostdeutsche Eisenbahn GmbH runs 91 trains today and National Express 163.",
    ],
    [
      "de",
      "Ostdeutsche Eisenbahn GmbH fährt heute 163 Züge, National Express 91.",
      "Ostdeutsche Eisenbahn GmbH fährt heute 91 Züge, National Express 163.",
    ],
    [
      "pl",
      "Ostdeutsche Eisenbahn GmbH ma dziś 163 pociągi, a National Express 91.",
      "Ostdeutsche Eisenbahn GmbH ma dziś 91 pociągów, a National Express 163.",
    ],
  ] as const)("catches counts swapped between operators (%s)", (language, good, bad) => {
    expect(check("find-line", good, language).ok).toBe(true);
    expect(check("find-line", bad, language).ok).toBe(false);
  });

  it.each([
    [
      "en",
      "ICE 606 leaves Berlin Hbf at 07:37 from platform 6 and arrives at 09:24.",
      "ICE 606 leaves Berlin Hbf at 07:37 from platform 7 and arrives at 09:24.",
    ],
    [
      "de",
      "Der ICE 606 fährt um 07:37 Uhr ab Berlin Hbf, Gleis 6, an 09:24 Uhr.",
      "Der ICE 606 fährt um 07:37 Uhr ab Berlin Hbf, Gleis 7, an 09:24 Uhr.",
    ],
    [
      "pl",
      "ICE 606 odjeżdża z Berlin Hbf o 07:37 z peronu 6, przyjazd o 09:24.",
      "ICE 606 odjeżdża z Berlin Hbf o 07:37 z peronu 7, przyjazd o 09:24.",
    ],
  ] as const)(
    "catches a platform moved from another train and station (%s)",
    (language, good, bad) => {
      expect(check("journeys-berlin-hamburg", good, language).ok).toBe(true);
      expect(check("journeys-berlin-hamburg", bad, language).ok).toBe(false);
    },
  );

  it("catches an arrival moved from another journey", () => {
    expect(check("journeys-berlin-hamburg", "With ICE 1274 you arrive at 10:11.", "en").ok).toBe(
      true,
    );
    expect(check("journeys-berlin-hamburg", "With ICE 1274 you arrive at 10:24.", "en").ok).toBe(
      false,
    );
  });

  it("catches the last record of one data source given for another", () => {
    expect(
      check("data-status", "PKP Intercity: last recorded on 29 October 2026 at 21:23.", "en").ok,
    ).toBe(true);
    expect(
      check("data-status", "PKP Intercity: last recorded on 27 October 2026 at 19:36.", "en").ok,
    ).toBe(false);
  });

  it("does not bind a station named inside another name (the operator SBB in Basel SBB)", () => {
    expect(
      check(
        "train-not-configured",
        "It leaves Basel SBB at 15:16 and reaches Hamburg-Altona at 23:34.",
        "en",
      ).ok,
    ).toBe(true);
  });
});

describe("a number is traced to the row it is said about", () => {
  const ROWS: readonly (readonly [string, string, Language, string, string])[] = [
    [
      "a stop of the train",
      "train-typical",
      "en",
      "At Hamm (Westf) Hbf it arrived 63 minutes late.",
      "The train is 63 minutes late.",
    ],
    [
      "a stop of the train",
      "train-typical",
      "de",
      "In Hamm kam er 63 Minuten zu spät an.",
      "Der Zug hat 63 Minuten Verspätung.",
    ],
    [
      "a stop of the train",
      "train-typical",
      "pl",
      "Do Hamm przyjechał 63 minuty po czasie.",
      "Pociąg ma 63 minuty opóźnienia.",
    ],
    [
      "a category",
      "stats-network-today",
      "en",
      "High-speed trains: 57.1 % punctual.",
      "Regional trains: 57.1 % punctual.",
    ],
    [
      "a category",
      "stats-network-today",
      "de",
      "ICE-Züge waren zu 57,1 % pünktlich.",
      "Regionalzüge waren zu 57,1 % pünktlich.",
    ],
    [
      "a category",
      "stats-network-today",
      "pl",
      "Pociągi dużych prędkości: 57,1 % punktualnych.",
      "Pociągi regionalne: 57,1 % punktualnych.",
    ],
    [
      "an hour",
      "stats-land",
      "en",
      "Between 7 and 8 am, 48.9 % were punctual.",
      "Between 8 and 9 am, 48.9 % were punctual.",
    ],
    [
      "an hour",
      "stats-land",
      "de",
      "Zwischen 7 und 8 Uhr waren 48,9 % pünktlich.",
      "Zwischen 8 und 9 Uhr waren 48,9 % pünktlich.",
    ],
    [
      "an hour",
      "stats-land",
      "pl",
      "Między 7 a 8 rano punktualnych było 48,9%.",
      "Między 8 a 9 rano punktualnych było 48,9%.",
    ],
    [
      "a day",
      "month-network",
      "en",
      "On 1 November, 53.4 % were punctual.",
      "On 2 November, 53.4 % were punctual.",
    ],
    [
      "a day",
      "month-network",
      "de",
      "Am 1. November waren 53,4 % pünktlich.",
      "Am 2. November waren 53,4 % pünktlich.",
    ],
    [
      "a day",
      "month-network",
      "pl",
      "1 listopada punktualnych było 53,4%.",
      "2 listopada punktualnych było 53,4%.",
    ],
    [
      "a Land",
      "month-network",
      "en",
      "In Berlin, 48.8 % of arrivals were punctual.",
      "In Brandenburg, 48.8 % of arrivals were punctual.",
    ],
    [
      "a Land",
      "month-network",
      "de",
      "In Berlin waren 48,8 % der Ankünfte pünktlich.",
      "In Brandenburg waren 48,8 % der Ankünfte pünktlich.",
    ],
    [
      "a Land",
      "month-network",
      "pl",
      "W Berlinie punktualnych było 48,8% przyjazdów.",
      "W Brandenburgii punktualnych było 48,8% przyjazdów.",
    ],
    [
      "a segment",
      "segments-typical",
      "en",
      "Between Basel Bad and Freiburg (Breisgau) Hbf trains lose up to 3 minutes in 80 % of runs.",
      "Between Freiburg (Breisgau) Hbf and Baden-Baden trains lose up to 3 minutes in 80 % of runs.",
    ],
    [
      "a journey",
      "journeys-berlin-hamburg",
      "en",
      "The 07:37 connection takes 1 h 47 min.",
      "The 07:57 connection takes 1 h 47 min.",
    ],
    [
      "a journey",
      "journeys-berlin-hamburg",
      "de",
      "Die Verbindung um 07:37 Uhr dauert 1 Std. 47 Min.",
      "Die Verbindung um 07:57 Uhr dauert 1 Std. 47 Min.",
    ],
    [
      "a journey",
      "journeys-berlin-hamburg",
      "pl",
      "Połączenie o 07:37 trwa 1 h 47 min.",
      "Połączenie o 07:57 trwa 1 h 47 min.",
    ],
    [
      "no subject, so the summary row",
      "stats-network-today",
      "en",
      "89.6 % of arrivals were punctual.",
      "57.1 % of arrivals were punctual.",
    ],
    [
      "the subject of the previous sentence",
      "reliability-trains",
      "en",
      "ICE 104 ran on one day. It was punctual at 42.9 % of arrivals.",
      "ICE 1205 ran on one day. It was punctual at 42.9 % of arrivals.",
    ],
    [
      "the subject of the next clause",
      "find-line",
      "pl",
      "Najwięcej, bo 163 pociągi dziś, kursuje u Ostdeutsche Eisenbahn GmbH.",
      "Najwięcej, bo 91 pociągów dziś, kursuje u Ostdeutsche Eisenbahn GmbH.",
    ],
  ];

  it.each(ROWS)("%s (%s %s)", (_, set, language, good, bad) => {
    expect(check(set, good, language).ok).toBe(true);
    expect(check(set, bad, language).ok).toBe(false);
  });

  it.each([
    [
      "en",
      "ICE 200 and ICE 201 were punctual at 17.6 % and 18.8 % of arrivals.",
      "ICE 200 and ICE 201 were punctual at 18.8 % and 17.6 % of arrivals.",
    ],
    [
      "de",
      "ICE 200 und ICE 201 waren zu 17,6 % und 18,8 % pünktlich.",
      "ICE 200 und ICE 201 waren zu 18,8 % und 17,6 % pünktlich.",
    ],
    [
      "pl",
      "ICE 200 i ICE 201 były punktualne w 17,6% i 18,8% przyjazdów.",
      "ICE 200 i ICE 201 były punktualne w 18,8% i 17,6% przyjazdów.",
    ],
  ] as const)(
    "pairs a list of subjects with a list of numbers in order (%s)",
    (language, good, bad) => {
      expect(check("reliability-trains", good, language).ok).toBe(true);
      expect(check("reliability-trains", bad, language).ok).toBe(false);
    },
  );

  it("traces a number of a note only as itself (refreshed every 30 minutes is not half an hour of delay)", () => {
    expect(check("stats-train-handle", "Statistics are refreshed every 30 minutes.", "en").ok).toBe(
      true,
    );
    expect(
      check("stats-train-handle", "ICE 104 had a median delay of half an hour.", "en").ok,
    ).toBe(false);
  });

  it("reads a Polish case ending of a station name (we Frankfurcie-Höchst)", () => {
    expect(check("train-paging", "Twoja S1 będzie we Frankfurcie-Höchst o 17:08.", "pl").ok).toBe(
      true,
    );
  });

  it("names a station by the town in its parenthesis (Berlin-Spandau for S Spandau Bhf (Berlin))", () => {
    expect(
      check(
        "month-segments-typical",
        "From Wolfsburg to Berlin-Spandau the median is 9 minutes.",
        "en",
      ).ok,
    ).toBe(true);
  });
});

describe("a complement only where the clause says late", () => {
  it.each([
    [
      "stats-network-today",
      "en",
      "10.4 % of arrivals were 6 minutes late or more.",
      "Today 10.4 % of observed arrivals were punctual (less than 6 minutes late).",
    ],
    [
      "stats-station",
      "de",
      "23,8 Prozent der Ankünfte waren verspätet.",
      "In Köln Hbf waren heute 23,8 Prozent der Ankünfte pünktlich.",
    ],
    [
      "reliability-trains",
      "pl",
      "ICE 104 – 57,1% przyjazdów było spóźnionych.",
      "ICE 104 – 57,1% punktualnych przyjazdów.",
    ],
  ] as const)("%s %s", (set, language, good, bad) => {
    expect(check(set, good, language).ok).toBe(true);
    expect(check(set, bad, language).ok).toBe(false);
  });

  it("reads a fraction of the late as a complement too (more than 4 in 10 were late)", () => {
    const answer =
      "Just 57.1 % of high-speed arrivals were punctual, so more than 4 in 10 were late.";
    expect(check("stats-network-today", answer, "en").ok).toBe(true);
    expect(check("stats-network-today", "So more than 4 in 10 were punctual.", "en").ok).toBe(
      false,
    );
  });
});

describe("identifiers are read only as identifiers", () => {
  it.each([
    ["stats-train-handle", "en", "ICE 104 ran 104 times today.", "ICE 104 ran once today."],
    [
      "stats-train-handle",
      "en",
      "ICE 104 (line 43) had 43 observed arrivals.",
      "ICE 104 (line 43) had 14 observed arrivals.",
    ],
    [
      "find-station",
      "de",
      "Heute halten dort 8000207 Züge.",
      "Heute halten dort 1041 Züge (EVA 8000207).",
    ],
    [
      "journeys-berlin-hamburg",
      "en",
      "There are 28 connections; ICE 606 (line 28) is the fastest.",
      "There are 12 connections; ICE 606 (line 28) is the fastest.",
    ],
    [
      "train-typical",
      "pl",
      "Pociąg ma 17420 minut opóźnienia.",
      "RE7 17420 ma 62 minuty opóźnienia.",
    ],
  ] as const)(
    "%s %s: a train, line or station number used as a quantity fails",
    (set, language, bad, good) => {
      expect(check(set, bad, language).ok).toBe(false);
      expect(check(set, good, language).ok).toBe(true);
    },
  );
});

describe("numbers that need no source", () => {
  it.each([
    ["en", "1. ICE 606 at 07:37\n2. IC 870 at 08:34"],
    ["de", "1) ICE 606 um 07:37 Uhr\n2) IC 870 um 08:34 Uhr"],
    ["pl", "- 1. ICE 606 o 07:37\n- 2. IC 870 o 08:34"],
  ] as const)("list positions (%s)", (language, answer) => {
    expect(check("journeys-berlin-hamburg", answer, language).ok).toBe(true);
  });

  it.each([
    ["en", "The 2nd journey changes at Berlin Gesundbrunnen."],
    ["de", "Die 2. Verbindung hat einen Umstieg in Berlin Gesundbrunnen."],
  ] as const)("ordinals (%s)", (language, answer) => {
    expect(check("journeys-berlin-hamburg", answer, language).ok).toBe(true);
  });

  it("numbers inside a name, a licence or a link", () => {
    const answer =
      "Source: gtfs.de realtime (free, beta), CC-BY-SA-4.0, https://creativecommons.org/licenses/by-sa/4.0/";
    expect(check("train-typical", answer, "en").ok).toBe(true);
  });

  it("the year of a date the results hold, and not of any other", () => {
    expect(check("train-typical", "This is the state of 2026.", "en").ok).toBe(true);
    expect(check("train-typical", "This is the state of 2027.", "en").ok).toBe(false);
  });

  it("train numbers of the question, but not its measures", () => {
    const question = "Is ICE 705 15 minutes late?";
    expect(check("find-nothing", "I have no data on ICE 705.", "en", question).ok).toBe(true);
    expect(check("find-nothing", "Yes, ICE 705 is 15 minutes late.", "en", question).ok).toBe(
      false,
    );
  });
});

describe("every number is read or the answer fails", () => {
  it.each([
    [
      "find-typo",
      "en",
      "Frankfurt Hbf tief has eight lines.",
      "The S-Bahn lines at Frankfurt Hbf tief number nine.",
    ],
    [
      "find-typo",
      "de",
      "In Frankfurt Hbf tief halten acht Linien.",
      "In Frankfurt Hbf tief halten neun.",
    ],
    [
      "find-typo",
      "pl",
      "Na stacji Frankfurt Hbf tief zatrzymuje się osiem linii.",
      "Na stacji Frankfurt Hbf tief linii jest dziewięć.",
    ],
  ] as const)("a number word before a full stop is read (%s %s)", (set, language, good, bad) => {
    expect(check(set, good, language).ok).toBe(true);
    expect(check(set, bad, language).ok).toBe(false);
  });

  it.each([
    ["de", "Nur ein Tag: ICE 104 42,9 % pünktlich.", "Nur ein Tag: ICE 104 100 % pünktlich."],
    [
      "pl",
      "Tylko jeden dzień: ICE 104 42,9 % punktualnie.",
      "Tylko jeden dzień: ICE 104 100 % punktualnie.",
    ],
  ] as const)("a number never groups with a train number before it (%s)", (language, good, bad) => {
    expect(check("reliability-trains", good, language).ok).toBe(true);
    expect(check("reliability-trains", bad, language).ok).toBe(false);
  });

  it.each([
    ["en", "On the 25th, 89.6 % were punctual.", "On the 26th, 89.6 % were punctual."],
    ["de", "Am 25. waren 89,6 % pünktlich.", "Am 26. waren 89,6 % pünktlich."],
  ] as const)("an ordinal day is a date and is checked (%s)", (language, good, bad) => {
    expect(check("stats-network-today", good, language).ok).toBe(true);
    expect(check("stats-network-today", bad, language).ok).toBe(false);
  });

  it.each([
    ["en", "The train is sixty-two minutes late."],
    ["de", "Der Zug hat zweiundsechzig Minuten Verspätung."],
    ["pl", "Pociąg ma sześćdziesiąt dwie minuty opóźnienia."],
  ] as const)("a number word outside the lexicon fails closed (%s)", (language, answer) => {
    const result = check("train-typical", answer, language);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result.untraced)).toContain("unread number");
  });

  it.each([
    [
      "en",
      "The station mean was six and a half minutes.",
      "The station mean was seven and a half minutes.",
    ],
    ["de", "Im Mittel waren es sechseinhalb Minuten.", "Im Mittel waren es siebeneinhalb Minuten."],
    ["pl", "Średnio było to sześć i pół minuty.", "Średnio było to siedem i pół minuty."],
  ] as const)("halves of a minute in words (%s)", (language, good, bad) => {
    expect(check("stats-station", good, language).ok).toBe(true);
    expect(check("stats-station", bad, language).ok).toBe(false);
  });

  it.each([
    [
      "en",
      "The forecast is 62 minutes, and in 80% of runs the delay stayed at or below 65.",
      "The forecast is 62 minutes, and in 80% of runs the delay stayed at or below 45.",
    ],
    [
      "de",
      "Die Prognose ist 62 Minuten, in 80 % der Fahrten blieb es bei höchstens 65.",
      "Die Prognose ist 62 Minuten, in 80 % der Fahrten blieb es bei höchstens 45.",
    ],
    [
      "pl",
      "Prognoza to 62 minuty, w 80 % przejazdów opóźnienie wynosiło najwyżej 65.",
      "Prognoza to 62 minuty, w 80 % przejazdów opóźnienie wynosiło najwyżej 45.",
    ],
  ] as const)(
    "a unit carried over from an earlier number of the sentence (%s)",
    (language, good, bad) => {
      const forecast = (answer: string) => `At Münster (Westf) Hbf: ${answer}`;
      expect(check("train-typical", forecast(good), language).ok).toBe(true);
      expect(check("train-typical", forecast(bad), language).ok).toBe(false);
    },
  );

  it("does not carry a unit to a number a word follows (48.9 % of 74 observed arrivals)", () => {
    expect(
      check(
        "stats-land",
        "Between 7 am and 8 am 48.9 % of 47 observed arrivals were punctual.",
        "en",
      ).ok,
    ).toBe(true);
    expect(
      check(
        "stats-land",
        "Between 7 am and 8 am 48.9 % of 74 observed arrivals were punctual.",
        "en",
      ).ok,
    ).toBe(false);
  });

  it("reads Nr. between a platform word and its number", () => {
    expect(
      check("train-paging", "Odjazd z Frankfurt (Main) Hbf tief z toru nr 102.", "pl").ok,
    ).toBe(true);
    expect(
      check("train-paging", "Odjazd z Frankfurt (Main) Hbf tief z toru nr 103.", "pl").ok,
    ).toBe(false);
  });
});

describe("permitted forms of a correct value", () => {
  it.each([
    ["de", "Der Zug hat eine Stunde und zwei Minuten Verspätung."],
    ["de", "Der Zug hat eine 62-minütige Verspätung."],
    ["pl", "Pociąg ma godzinę i dwie minuty opóźnienia."],
    ["en", "The train has a 62-minute delay."],
    ["de", "Drensteinfurt um 17.09 Uhr."],
    ["pl", "Drensteinfurt o godz. 17.09."],
    ["en", "Drensteinfurt at 5:09 pm."],
  ] as const)("%s: %s", (language, answer) => {
    expect(check("train-typical", answer, language).untraced).toEqual([]);
  });

  it.each([
    ["en", "89.6 % were punctual, 258,457 arrivals."],
    ["de", "89,6 % waren pünktlich, 258.457 Ankünfte."],
    ["pl", "89,6 % było punktualnych, 258 457 przyjazdów."],
    ["de", "89,6 % waren pünktlich, 258 457 Ankünfte."],
    ["en", "89,6 % were punctual."],
  ] as const)("decimal and grouping separators (%s: %s)", (language, answer) => {
    expect(check("stats-network-today", answer, language).untraced).toEqual([]);
  });

  it.each([
    ["en", "four minutes", "five minutes"],
    ["de", "vier Minuten", "fünf Minuten"],
    ["de", "vier Minuten", "fuenf Minuten"],
    ["pl", "cztery minuty", "pięć minut"],
    ["pl", "cztery minuty", "piec minut"],
  ] as const)(
    "number words in %s, with and without diacritics (%s against %s)",
    (language, good, bad) => {
      const facts: Fact[] = [{ kind: "seconds", value: 240, path: "s", subjects: [], row: null }];
      expect(synthetic(facts, `Stale after ${good}.`, language).ok).toBe(true);
      expect(synthetic(facts, `Stale after ${bad}.`, language).ok).toBe(false);
    },
  );

  it("number words up to twelve in each language", () => {
    const words: Readonly<Record<Language, readonly string[]>> = {
      en: [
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
      ],
      de: [
        "eine",
        "zwei",
        "drei",
        "vier",
        "fünf",
        "sechs",
        "sieben",
        "acht",
        "neun",
        "zehn",
        "elf",
        "zwölf",
      ],
      pl: [
        "jedna",
        "dwie",
        "trzy",
        "cztery",
        "pięć",
        "sześć",
        "siedem",
        "osiem",
        "dziewięć",
        "dziesięć",
        "jedenaście",
        "dwanaście",
      ],
    };
    const unit = { en: "minutes", de: "Minuten", pl: "minut" } as const;
    for (const language of ["en", "de", "pl"] as const) {
      words[language].forEach((word, index) => {
        const facts: Fact[] = [
          { kind: "minutes", value: index + 1, path: "m", subjects: [], row: null },
        ];
        const other: Fact[] = [
          { kind: "minutes", value: index + 2, path: "m", subjects: [], row: null },
        ];
        expect(
          synthetic(facts, `${word} ${unit[language]}`, language).ok,
          `${language} ${word}`,
        ).toBe(true);
        expect(
          synthetic(other, `${word} ${unit[language]}`, language).ok,
          `${language} ${word}`,
        ).toBe(false);
      });
    }
  });

  it("does not read an article as a number", () => {
    expect(synthetic([], "Eine Verbindung mit einem Umstieg.", "de").mentions).toEqual([]);
    expect(synthetic([], "One of the trains is late.", "en").mentions).toEqual([]);
  });
});

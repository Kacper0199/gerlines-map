import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeFeed, type RtAlert, type RtEntitySelector } from "../gtfs-rt/decode.ts";
import {
  type AlertCause,
  alertShape,
  classifyAlert,
  classifyAlertWithRule,
  foldText,
  GTFS_RT_CAUSE_NAMES,
  GTFSDE_CAUSE_TEXTS,
  namesPersonEvent,
  PERSONS_TEXT,
  textCauseOf,
} from "./alert-causes.ts";
import { IRIS_CODE_MAP, isNeutral, NEUTRAL_CAUSE } from "./causes.ts";

/**
 * 28 alert entities of gtfs.de recorded 2026-10-25 to 2026-11-13: the 12 without a person event byte for byte, the
 * 16 with one around their recorded cause texts with invented ids, periods, trips and places (the note beside it).
 */
const FIXTURE = new URL(
  "../../test/fixtures/signals/gtfsde-rt-alerts-20261025-20261113.pb",
  import.meta.url,
);

const decoded = decodeFeed(readFileSync(FIXTURE));
if (!decoded.ok) throw new Error(decoded.error);
const alerts = decoded.feed.entities.flatMap((entity) => (entity.alert ? [entity.alert] : []));
const INVENTED_PERIOD = { start: 1_893_456_000, end: 1_893_459_600 };

/** A selector that names something real: a trip, route, stop or agency not invented, or another start date. */
const notInvented = (selector: RtEntitySelector): boolean =>
  [selector.trip?.tripId, selector.routeId, selector.stopId, selector.agencyId].some(
    (value) => value !== undefined && !value.startsWith("invented-"),
  ) ||
  (selector.trip !== undefined && selector.trip.startDate !== "20300101");

const headerOf = (alert: RtAlert): string => alert.headerText.map((t) => t.text).join(" / ");
const recorded = (header: RegExp, cause: number): RtAlert => {
  const found = alerts.find((alert) => alert.cause === cause && header.test(headerOf(alert)));
  if (!found) throw new Error(`no recorded alert ${header} with cause ${cause}`);
  return found;
};

const NEUTRAL: AlertCause = { kind: "neutral", causeCode: NEUTRAL_CAUSE };

/** Invented values below are marked; everything else is a recorded alert of the fixture. */
const invented = (header: string, cause: number | undefined, description = header): RtAlert => ({
  activePeriods: [],
  informedEntities: [],
  url: [],
  headerText: [{ text: header, language: "de" }],
  descriptionText: description ? [{ text: description, language: "de" }] : [],
  ...(cause === undefined ? {} : { cause }),
});

describe("gtfs.de alert causes on recorded alerts", () => {
  it("reads all 28 recorded alerts of the fixture", () => {
    expect(alerts).toHaveLength(28);
  });

  it("holds no real reference or time beside a person event in the fixture", () => {
    const persons = decoded.feed.entities.filter(
      (entity) => entity.alert && classifyAlertWithRule(entity.alert).rule.startsWith("persons"),
    );
    expect(persons).toHaveLength(16);
    expect(decoded.feed.header.timestamp).toBeUndefined();
    for (const entity of persons) {
      expect(entity.id).toMatch(/^invented-alert-\d+$/);
      expect(entity.alert?.activePeriods).toEqual([INVENTED_PERIOD]);
      expect((entity.alert?.informedEntities ?? []).filter(notInvented)).toEqual([]);
    }
  });

  it.each([
    ["Polizeieinsatz", 11],
    ["Ärztliche Versorgung eines Fahrgastes", 12],
    ["Unbefugte Personen auf der Strecke", 2],
    ["Notarzteinsatz auf der Strecke", 12],
    ["Feuerwehreinsatz auf der Strecke", 11],
    ["Unfall an einem Bahnübergang", 6],
    ["Unbefugtes Ziehen der Notbremse", 2],
    ["Personen im Gleis", 1],
  ])("puts the cause text %s (cause %i) in the neutral class with nothing of it", (text, cause) => {
    const result = classifyAlert(recorded(new RegExp(`^${text}$`), cause));
    expect(result).toEqual(NEUTRAL);
    expect(JSON.stringify(result)).not.toMatch(
      /Polizei|Arzt|ärzt|Person|Feuerwehr|Unfall|Notbrems/i,
    );
  });

  it.each([
    [/^Notarzteinsatz zwischen Beispielstadt Hbf und Musterstadt Hbf/, 1],
    [/^Polizeieinsatz im Bereich Beispielstadt/, 1],
    [/^Störung\.$/, 3, /Notarzteinsatz/],
    [/^Personen im Gleis zwischen Beispielstadt/, 1],
    [/^Fremdunfall: Linie X1 verkürzt/, 1],
    [/^Linien X1 und X2: Rettungswageneinsatz/, 1],
  ] as [RegExp, number, RegExp?][])(
    "puts the line notice %s in the neutral class and keeps none of its text",
    (header, cause, description) => {
      const alert = alerts.find(
        (a) =>
          a.cause === cause &&
          header.test(headerOf(a)) &&
          (!description || description.test(a.descriptionText.map((t) => t.text).join(" "))),
      );
      if (!alert) throw new Error(`no recorded alert ${header}`);
      expect(classifyAlertWithRule(alert)).toEqual({ cause: NEUTRAL, rule: "persons_text" });
    },
  );

  it.each([
    ["Reparatur an einem Signal", 10, "infrastructure.signal", 34],
    ["Kurzfristige Erkrankung von Personal", 2, "operational.crew", 50],
    ["Technischer Defekt an einem Bahnübergang", 3, "infrastructure.level_crossing", 41],
    ["Nähere Informationen in Kürze", 2, "unknown", 1],
    ["defekte Tür", 3, "operational.rolling_stock", 61],
    ["Personalausfall im Stellwerk", 1, "operational.crew", 30],
    ["Kein gastronomisches Angebot", 1, "quality.catering", 90],
  ])(
    "maps the cause text %s (cause %i) to %s through IRIS code %i, and keeps no text",
    (text, cause, code, iris) => {
      const alert = recorded(new RegExp(`^${text}$`), cause);
      const result = classifyAlert(alert);
      expect(result).toEqual({ kind: "cause", causeCode: code, irisCode: iris });
      expect(JSON.stringify(result)).not.toContain(text);
    },
  );

  it("takes the cause of the feed for a known text that names only an effect", () => {
    const alert = recorded(/^Ausfall$/, 3);
    expect(classifyAlert(alert)).toMatchObject({
      kind: "cause",
      causeCode: "infrastructure.other",
      irisCode: null,
    });
  });

  it("puts a known harmless text in the neutral class when the feed's own cause is the police or a medical emergency", () => {
    for (const cause of [11, 12]) {
      for (const text of ["Reparatur an einem Signal", "Kurzfristige Erkrankung von Personal"]) {
        expect(classifyAlertWithRule(invented(text, cause)), `${text} ${cause}`).toEqual({
          cause: NEUTRAL,
          rule: "persons_cause",
        });
      }
    }
  });

  it.each([
    "Behördliche Maßnahme",
    "BEHÖRDLICHE MASSNAHME",
    "Behoerdliche Massnahme",
    "behördliche Maßnahme.",
    "Pass- und Zollkontrolle",
    "PASS- UND ZOLLKONTROLLE",
    "Pass-  und Zollkontrolle.",
  ])("puts the police text %j in the neutral class whatever the feed's cause (D-103)", (text) => {
    for (const cause of [1, 2, 3, 10, undefined]) {
      expect(classifyAlertWithRule(invented(text, cause))).toEqual({
        cause: NEUTRAL,
        rule: "persons_cause",
      });
    }
  });

  it("keeps staff illness a known cause, as code only", () => {
    expect(classifyAlert(invented("Kurzfristige Erkrankung von Personal", 2))).toEqual({
      kind: "cause",
      causeCode: "operational.crew",
      irisCode: 50,
    });
  });

  it("finds a person event in the alert's link texts too", () => {
    const signal = recorded(/^Reparatur an einem Signal$/, 10);
    const linked = {
      ...signal,
      url: [{ text: "https://example.invalid/meldungen/notarzteinsatz-0123456789abcdef" }],
    };
    expect(classifyAlertWithRule(linked)).toEqual({ cause: NEUTRAL, rule: "persons_text" });
    const plain = { ...signal, url: [{ text: "https://example.invalid/bauarbeiten" }] };
    expect(classifyAlert(plain)).toMatchObject({
      kind: "cause",
      causeCode: "infrastructure.signal",
    });
  });

  it("keeps nothing of a recorded notice that is not a known cause text, though it names no person", () => {
    const interlocking = alerts.find(
      (a) => a.cause === 3 && /^Ein defektes Stellwerk/.test(a.descriptionText[0]?.text ?? ""),
    );
    if (!interlocking) throw new Error("no recorded interlocking notice");
    const notices = [
      interlocking,
      recorded(/^Horrheim: Haltestellen Feuerwehrhaus/, 1),
      recorded(/^Bad Cannstatt: Streckenunterbrechung/, 1),
      recorded(/^Halt nur bei Bedarf$/, 1),
    ];
    for (const alert of notices) {
      expect(classifyAlertWithRule(alert)).toEqual({ cause: NEUTRAL, rule: "unknown_text" });
    }
  });
});

describe("gtfs.de alert causes, deny by default for every shape", () => {
  it("puts an unknown text in the neutral class with or without a cause of the feed (invented text)", () => {
    const text = "Invented test cause 0123456789abcdef";
    for (const cause of [2, 3, 1, undefined]) {
      expect(classifyAlertWithRule(invented(text, cause))).toEqual({
        cause: NEUTRAL,
        rule: "unknown_text",
      });
      expect(classifyAlert(invented(text, cause, ""))).toEqual(NEUTRAL);
      expect(classifyAlert(invented(text, cause, "Invented other description"))).toEqual(NEUTRAL);
    }
  });

  it("reads a known cause text in the header alone, the description alone, or both", () => {
    const signal = recorded(/^Reparatur an einem Signal$/, 10);
    const kept = { kind: "cause", causeCode: "infrastructure.signal", irisCode: 34 };
    expect(classifyAlert({ ...signal, descriptionText: [] })).toMatchObject(kept);
    expect(classifyAlert({ ...signal, headerText: [] })).toMatchObject(kept);
    expect(classifyAlert({ ...signal, headerText: [], descriptionText: [] })).toEqual(NEUTRAL);
  });

  it("reads a known cause text after folding spaces, case, umlauts and a final full stop", () => {
    for (const text of [
      "Technischer Defekt an einem Bahnuebergang",
      "Technischer  Defekt an einem Bahnübergang.",
      "Technischer Defekt an einem Bahnübergang",
      "TECHNISCHER DEFEKT AN EINEM BAHNÜBERGANG",
      "Technischer Defekt an einem Bahnübergang".normalize("NFD"),
    ]) {
      expect(classifyAlert(invented(text, 3)), text).toMatchObject({
        kind: "cause",
        causeCode: "infrastructure.level_crossing",
      });
    }
  });

  it.each([
    "Person im Gleis",
    "Personen auf dem Gleis",
    "Personen in Gleisnähe",
    "Aerztliche Versorgung eines Fahrgastes",
    "Personen  im Gleis",
    "Personen im Gleis",
    "Ärztliche Versorgung eines Fahrgastes".normalize("NFD"),
  ])("finds the person event in %j whatever the shape of the alert", (text) => {
    const shapes: RtAlert[] = [
      invented(text, 1),
      invented(text, 2),
      invented(text, 2, "Invented description"),
      invented("Invented header", 2, text),
      { ...invented(text, 2), headerText: [] },
      { ...invented(text, undefined), headerText: [] },
    ];
    for (const alert of shapes) {
      expect(classifyAlertWithRule(alert)).toEqual({ cause: NEUTRAL, rule: "persons_text" });
    }
  });

  it("puts two known texts that give different causes in the neutral class (never the first)", () => {
    const conflicting: RtAlert = {
      ...invented("Reparatur an einem Signal", 3),
      headerText: [
        { text: "Reparatur an einem Signal", language: "de" },
        { text: "Defektes Stellwerk", language: "de-x-invented" },
      ],
      descriptionText: [],
    };
    expect(classifyAlertWithRule(conflicting)).toEqual({
      cause: NEUTRAL,
      rule: "conflicting_texts",
    });
    const sameCause: RtAlert = {
      ...conflicting,
      headerText: [
        { text: "Bereitstellung weiterer Wagen", language: "de" },
        { text: "Abhängen von Wagen", language: "de-x-invented" },
      ],
    };
    expect(classifyAlert(sameCause)).toMatchObject({
      kind: "cause",
      causeCode: "operational.rolling_stock",
      irisCode: null,
    });
  });

  it("reads a cause text in two languages only when every language is a known text", () => {
    const signal = recorded(/^Reparatur an einem Signal$/, 10);
    const twice = {
      ...signal,
      headerText: [...signal.headerText, ...signal.headerText],
      descriptionText: [...signal.descriptionText, ...signal.descriptionText],
    };
    expect(classifyAlert(twice)).toMatchObject({
      kind: "cause",
      causeCode: "infrastructure.signal",
    });
    const english = { text: "Invented English cause text", language: "en" };
    const withEnglish = {
      ...signal,
      headerText: [...signal.headerText, english],
      descriptionText: [...signal.descriptionText, english],
    };
    expect(classifyAlertWithRule(withEnglish)).toEqual({ cause: NEUTRAL, rule: "unknown_text" });
    expect(classifyAlert({ ...withEnglish, cause: 1 })).toEqual(NEUTRAL);
  });

  it("puts an alert with a cause value outside the GTFS-RT enum in the neutral class", () => {
    expect(classifyAlertWithRule(invented("Invented notice text", 99, "Invented"))).toEqual({
      cause: NEUTRAL,
      rule: "unknown_cause_value",
    });
  });

  it("puts an invented line notice that names a person event in the neutral class", () => {
    for (const text of [
      "Invented: Notarzteinsatz am Testbahnhof",
      "Invented: Betätigen der Notbremse",
      "Invented: police operation near the test station",
      "Invented: medical emergency on board",
    ]) {
      expect(classifyAlert(invented(text, 1, "Invented description"))).toEqual(NEUTRAL);
      expect(classifyAlert(invented("Invented header", 1, text))).toEqual(NEUTRAL);
    }
  });
});

describe("the cause text map", () => {
  it("names an IRIS code of the IRIS map, or none for a text that names only an effect", () => {
    for (const [text, code] of Object.entries(GTFSDE_CAUSE_TEXTS)) {
      if (code !== null) expect(Object.hasOwn(IRIS_CODE_MAP, code), text).toBe(true);
    }
  });

  it("sends exactly the texts of the IRIS person codes, the police codes 13 and 67 among them, to the neutral class", () => {
    const neutral = Object.entries(GTFSDE_CAUSE_TEXTS)
      .filter(([, code]) => isNeutral(textCauseOf(code, null)))
      .map(([text]) => text)
      .sort();
    const police = ["Behördliche Maßnahme", "Pass- und Zollkontrolle"];
    const persons = [
      "Feuerwehreinsatz auf der Strecke",
      "Notarzteinsatz auf der Strecke",
      "Polizeieinsatz",
      "Unbefugte Personen auf der Strecke",
      "Unbefugtes Ziehen der Notbremse",
      "Unfall an einem Bahnübergang",
      "Ärztliche Versorgung eines Fahrgastes",
    ];
    expect(neutral).toEqual([...persons, ...police].sort());
    for (const text of persons) expect(namesPersonEvent(text), text).toBe(true);
    for (const text of persons) {
      expect(IRIS_CODE_MAP[GTFSDE_CAUSE_TEXTS[text] as number], text).toBe(NEUTRAL_CAUSE);
    }
    for (const text of police) {
      expect(IRIS_CODE_MAP[GTFSDE_CAUSE_TEXTS[text] as number], text).toBe(NEUTRAL_CAUSE);
    }
    const harmless = Object.keys(GTFSDE_CAUSE_TEXTS).filter((text) => !neutral.includes(text));
    expect(harmless).toHaveLength(70);
    for (const text of harmless) expect(namesPersonEvent(text), text).toBe(false);
  });

  it("holds each text once after folding", () => {
    const keys = Object.keys(GTFSDE_CAUSE_TEXTS).map(foldText);
    expect(new Set(keys).size).toBe(keys.length);
    expect(foldText(" Defekte  Tür. ")).toBe(foldText("defekte Tür"));
    expect(foldText("Defekte Tuer")).toBe("defekte tuer");
    expect(foldText("Straße Ärger".normalize("NFD"))).toBe("strasse aerger");
  });

  it("names the shape an alert carries its texts in", () => {
    expect(alertShape(invented("Invented text", 2))).toBe("single_cause");
    expect(alertShape(invented("Invented text", 2, "invented  text."))).toBe("single_cause");
    expect(alertShape(invented("Invented text", 1, ""))).toBe("single_no_cause");
    expect(alertShape(invented("Invented text", undefined))).toBe("single_no_cause");
    expect(alertShape(invented("Invented header", 1, "Invented description"))).toBe("free");
    expect(alertShape({ ...invented("Invented text", 2), headerText: [] })).toBe(
      "description_only",
    );
    expect(alertShape({ ...invented("x", 2), headerText: [], descriptionText: [] })).toBe("empty");
  });

  it("names the twelve causes of the GTFS-RT enum", () => {
    expect(Object.keys(GTFS_RT_CAUSE_NAMES).map(Number)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1),
    );
  });
});

describe("the persons pattern", () => {
  it("finds the operations and events that involve persons", () => {
    for (const text of [
      "Notarzteinsatz",
      "ärztliche Versorgung",
      "Polizeieinsatz",
      "polizeiliche Ermittlungen",
      "Bundespolizei",
      "Feuerwehreinsatz",
      "wegen eines Feuerwehreinsatzes",
      "Rettungswageneinsatz",
      "Rettungseinsatz",
      "Personen im Gleis",
      "unbefugte Personen auf der Strecke",
      "Personenunfall",
      "Verkehrsunfall",
      "Fremdunfall",
      "Notbremse",
      "verletzt",
      "medizinischer Notfall",
      "Person im Gleis",
      "Personen auf dem Gleis",
      "Personen in Gleisnähe",
      "Personen am Bahnsteig",
      "Personenkontrolle",
      "eine Person",
      "Aerztliche Versorgung",
      "persons on the track",
    ]) {
      expect(namesPersonEvent(text), text).toBe(true);
    }
  });

  it("hides a notice that names the fire brigade or the police as a place too, on purpose", () => {
    expect(namesPersonEvent("Ersatzhaltestelle vor der Feuerwehr")).toBe(true);
    expect(namesPersonEvent("Umleitung über die Polizeiwache")).toBe(true);
  });

  it("leaves the two stop names of the recordings, staff causes and passenger transport alone", () => {
    for (const text of [
      "Haltestelle Feuerwehrhaus",
      "Altes Feuerwehrhaus",
      "zwischen Graf-Adolf-Platz und Polizeipräsidium",
      "Kurzfristiger Personalausfall",
      "Verspätetes Personal aus vorheriger Fahrt",
      "Personalmangel",
      "Personenverkehr",
      "Personennahverkehr",
      "Personenzug",
      "Personenaufzug",
      "durch die Personenunterführung",
      "Personenüberführung gesperrt",
      "Reparatur an einem Signal",
    ]) {
      expect(namesPersonEvent(text), text).toBe(false);
    }
  });

  it("is written on the folded form", () => {
    expect(PERSONS_TEXT.test(foldText("Ärztliche Versorgung"))).toBe(true);
    expect(PERSONS_TEXT.source).not.toMatch(/[äöüß]/u);
  });
});

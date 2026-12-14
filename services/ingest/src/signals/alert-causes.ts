/**
 * Causes of gtfs.de service alerts under the persons rule (binding rule 1 of docs/signals.md, D-086). gtfs.de
 * sends per-trip causes in DB's wording, the text of an IRIS delay code ("Reparatur an einem Signal", "Notarzteinsatz
 * auf der Strecke"). The GTFS-RT cause beside it does not tell persons apart: "Unbefugte Personen auf der Strecke" and
 * "Unbefugtes Ziehen der Notbremse" arrive as OTHER_CAUSE, "Personen im Gleis" as UNKNOWN_CAUSE. So the text decides
 * through the IRIS code it stands for, and the stricter of text and cause wins.
 *
 * Deny by default for every shape of alert: an alert is kept, as the code of a known cause and never its text, only
 * when it carries at least one text and every text it carries (header and description, in every language), folded by
 * `foldText`, is one of the cause texts of `GTFSDE_CAUSE_TEXTS`, those texts give one cause, the cause value is in the
 * GTFS-RT enum, and neither the texts (link texts included) nor the enum involve persons. The feed's own cause wins
 * over any text when it is POLICE_ACTIVITY, MEDICAL_EMERGENCY or ACCIDENT (D-086, D-103). Every other alert (line
 * notices, attributes, credits, unknown cause texts, description-only alerts) keeps only the neutral class: no text,
 * no enum, no severity, no rule.
 */
import type { RtAlert } from "../gtfs-rt/decode.ts";
import { IRIS_CODE_MAP, isNeutral, lookupCause, NEUTRAL_CAUSE } from "./causes.ts";

/** The Cause enum of GTFS-Realtime by number (gtfs-realtime.proto). */
export const GTFS_RT_CAUSE_NAMES: Readonly<Record<number, string>> = {
  1: "UNKNOWN_CAUSE",
  2: "OTHER_CAUSE",
  3: "TECHNICAL_PROBLEM",
  4: "STRIKE",
  5: "DEMONSTRATION",
  6: "ACCIDENT",
  7: "HOLIDAY",
  8: "WEATHER",
  9: "MAINTENANCE",
  10: "CONSTRUCTION",
  11: "POLICE_ACTIVITY",
  12: "MEDICAL_EMERGENCY",
};

const UNKNOWN_CAUSE = 1;

/**
 * Every cause text the recorded gtfs.de alerts held from 2026-10-25 to 2026-11-14 (16,221 payloads, 79 texts) and
 * the IRIS code each stands for, after Travel::Status::DE::IRIS 2.05 (codes as of 2025-12-14) and DB's code list;
 * null for a text that names only an effect. The neutral class follows from the IRIS map (codes 2, 3, 5, 6, 7, 8, 13,
 * 19 and 67).
 * A text is looked up folded (`foldText`), so Unicode form, case, spacing, umlauts and a final full stop do not matter.
 */
export const GTFSDE_CAUSE_TEXTS: Readonly<Record<string, number | null>> = {
  "Nähere Informationen in Kürze": 1,
  Polizeieinsatz: 2,
  "Feuerwehreinsatz auf der Strecke": 3,
  "Kurzfristiger Personalausfall": 4,
  "Ärztliche Versorgung eines Fahrgastes": 5,
  "Unbefugtes Ziehen der Notbremse": 6,
  "Unbefugte Personen auf der Strecke": 7,
  "Notarzteinsatz auf der Strecke": 8,
  Streikauswirkungen: 9,
  "Tiere auf der Strecke": 10,
  Unwetter: 11,
  "Pass- und Zollkontrolle": 13,
  "Technischer Defekt am Bahnhof": 14,
  "Beeinträchtigung durch Vandalismus": 15,
  "Entschärfung einer Fliegerbombe": 16,
  "Beschädigung einer Brücke": 17,
  "Umgestürzter Baum auf der Strecke": 18,
  "Unfall an einem Bahnübergang": 19,
  "Warten auf Anschlussreisende": 21,
  "Witterungsbedingte Beeinträchtigungen": 22,
  "Verspätung im Ausland": 24,
  "Bereitstellung weiterer Wagen": 25,
  "Abhängen von Wagen": 26,
  "Technische Störung am Bus": 27,
  "Gegenstände auf der Strecke": 28,
  "Ersatzverkehr mit Bus ist eingerichtet": 29,
  "Personalausfall im Stellwerk": 30,
  Bauarbeiten: 31,
  "Längere Haltezeit am Bahnhof": 32,
  "Reparatur an der Oberleitung": 33,
  "Reparatur an einem Signal": 34,
  Streckensperrung: 35,
  "Technische Störung am Zug": 36,
  "Kurzfristiger Fahrzeugausfall": 37,
  "Reparatur an der Strecke": 38,
  "Stau / Hohes Verkehrsaufkommen": 39,
  "Defektes Stellwerk": 40,
  "Technischer Defekt an einem Bahnübergang": 41,
  "Außerplanmäßige Geschwindigkeitsbeschränkung": 42,
  "Vorübergehend verminderte Geschwindigkeit auf der Strecke": 42,
  "Verspätung eines vorausfahrenden Zuges": 43,
  "Warten auf einen entgegenkommenden Zug": 44,
  "Vorfahrt eines anderen Zuges": 45,
  "Verspätete Bereitstellung des Zuges": 47,
  "Verspätung aus vorheriger Fahrt": 48,
  "Kurzfristige Erkrankung von Personal": 50,
  "Verspätetes Personal aus vorheriger Fahrt": 51,
  Streik: 52,
  Unwetterauswirkungen: 53,
  "Verfügbarkeit der Gleise derzeit eingeschränkt": 54,
  "Technischer Defekt an einem anderen Zug": 55,
  "Zusätzlicher Halt zum Ein- und Ausstieg": 57,
  "Umleitung des Zuges": 58,
  "Witterungsbedingt verminderte Geschwindigkeit": 60,
  "Defekte Tür": 61,
  "Behobener technischer Defekt am Zug": 62,
  "Technische Untersuchung am Zug": 63,
  "Reparatur an einer Weiche": 64,
  Erdrutsch: 65,
  "Behördliche Maßnahme": 67,
  "Hohes Fahrgastaufkommen verlängert Ein- und Ausstieg": 68,
  "Zug verkehrt mit verminderter Geschwindigkeit": 69,
  "WLAN nicht verfügbar": 70,
  "Eingeschränktes WLAN": 71,
  "1. Klasse fehlt": 77,
  "Mehrere Wagen fehlen": 82,
  "Heute ohne fahrzeuggebundene Einstiegshilfe": 83,
  "Ein Wagen fehlt": 85,
  "Keine Qualitätsmängel": 88,
  "Kein gastronomisches Angebot": 90,
  "Fahrradmitnahme nicht möglich": 91,
  "Fahrradmitnahme kann nicht garantiert werden": 92,
  "Behindertengerechte Einrichtung fehlt": 93,
  "Universaltoilette fehlt": 95,
  "Zustieg kann nicht garantiert werden": 96,
  "Hohe Auslastung": 97,
  "Verzögerungen im Betriebsablauf": 99,
  Ausfall: null,
  "Fahrt fällt aus": null,
};

/**
 * Folds a text before it is looked up or searched: Unicode NFKC (so a non-breaking space is a space and a decomposed
 * umlaut is one letter), lower case, ä ö ü ß written ae oe ue ss, spaces collapsed, one final full stop dropped.
 */
export function foldText(text: string): string {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase("de")
    .replace(/ä/gu, "ae")
    .replace(/ö/gu, "oe")
    .replace(/ü/gu, "ue")
    .replace(/ß/gu, "ss")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/\.$/u, "");
}

/**
 * Words of a folded text that names an event with a person at the track or in the train, or an operation of police,
 * fire brigade or rescue services, in German and English, written on the folded form (`foldText`). It errs on hiding:
 * any person (Person, Personen, Personenkontrolle) matches, and so do the fire brigade and the police named as a place.
 * Left out: the staff words (Personal, personnel), passenger transport (Personenverkehr, Personenzug, Personenwagen,
 * Personenbahnhof, Personenbefoerderung, Personenaufzug, the passenger underpass and overpass Personenunterfuehrung
 * and Personenueberfuehrung, which 148 recorded notices name) and the two stop names of the recordings, Feuerwehrhaus and
 * Polizeipraesidium. Under the deny by default of `classifyAlertWithRule` the list decides only which rule is
 * counted; it would decide what is shown only if a known cause text matched it, which a test forbids.
 */
export const PERSONS_TEXT = new RegExp(
  [
    "notarzt",
    "aerztlich",
    "polizei(?!praesidium)",
    "feuerwehr(?!haus)",
    "rettungs(?:einsatz|wagen|dienst|kraefte|hubschrauber)",
    "\\bperson(?!al|nel|en(?:verkehr|nahverkehr|fernverkehr|zug|zuege|wagen|bahnhof|befoerderung|aufzu|unterfuehrung|ueberfuehrung))",
    "unfall",
    "notbrems",
    "verletz",
    "medizinisch",
    "notfall(?!fahrplan)",
    "suizid",
    "selbsttoetung",
    "hilfeleistung",
    "ermittlung",
    "police",
    "ambulance",
    "paramedic",
    "medical",
    "injur",
    "accident",
    "trespass",
    "fire (?:brigade|department|service)",
    "rescue",
    "emergency (?:doctor|services|brake)",
    "suicide",
  ].join("|"),
  "u",
);

/** Whether a text, folded, names a person event (`PERSONS_TEXT`). */
export const namesPersonEvent = (text: string): boolean => PERSONS_TEXT.test(foldText(text));

const BY_TEXT = new Map(
  Object.entries(GTFSDE_CAUSE_TEXTS).map(([text, code]) => [foldText(text), code]),
);

/** What may be kept of an alert: the neutral class alone, or a known cause with its texts as given. */
export type AlertCause =
  | { readonly kind: "neutral"; readonly causeCode: typeof NEUTRAL_CAUSE }
  | {
      readonly kind: "cause";
      readonly causeCode: string | null;
      /** The IRIS code the texts stand for; null when they name only an effect or stand for two codes of one cause. */
      readonly irisCode: number | null;
    };

/**
 * The cause a known text stands for: its IRIS code's, the feed's for a text that names only an effect. "Behördliche
 * Maßnahme" (67) and "Pass- und Zollkontrolle" (13) are the neutral class through the IRIS map (D-103).
 */
export function textCauseOf(code: number | null, feedCause: string | null): string | null {
  if (code === null) return feedCause;
  return IRIS_CODE_MAP[code] ?? null;
}

/**
 * Which rule decided. For counts only: a consumer stores the `AlertCause`, never the rule, so a neutral row does not
 * tell a known persons cause from an unknown text.
 */
export type AlertRule =
  | "persons_text"
  | "persons_cause"
  | "unknown_cause_value"
  | "conflicting_texts"
  | "unknown_text"
  | "cause_text";

/** How an alert carries its texts; counts of what the persons rule hides are given per shape. */
export type AlertShape = "single_cause" | "single_no_cause" | "free" | "description_only" | "empty";

const NEUTRAL = { kind: "neutral", causeCode: NEUTRAL_CAUSE } as const;

/**
 * The shape of an alert: one text per language (header and description equal after folding, or a header alone),
 * with a cause of the feed or without one (UNKNOWN_CAUSE or none); free text where header and description differ;
 * a description alone; no text.
 */
export function alertShape(alert: RtAlert): AlertShape {
  const headers = alert.headerText.map((t) => foldText(t.text));
  const descriptions = alert.descriptionText.map((t) => foldText(t.text));
  if (headers.length === 0) return descriptions.length === 0 ? "empty" : "description_only";
  const single =
    descriptions.length === 0 ||
    (descriptions.length === headers.length &&
      headers.every((text, i) => descriptions[i] === text));
  if (!single) return "free";
  return (alert.cause ?? UNKNOWN_CAUSE) === UNKNOWN_CAUSE ? "single_no_cause" : "single_cause";
}

/** The IRIS code of each text, or undefined when one of them is not a known cause text. */
function knownCodes(texts: readonly string[]): (number | null)[] | undefined {
  const codes = texts.map((text) => BY_TEXT.get(foldText(text)));
  return codes.every((code) => code !== undefined) ? (codes as (number | null)[]) : undefined;
}

/** The cause the feed's enum gives: mapped, or out of the enum (null name). */
function enumCause(alert: RtAlert): { name: string | null; causeCode: string | null } {
  const value = alert.cause ?? UNKNOWN_CAUSE;
  const name = GTFS_RT_CAUSE_NAMES[value] ?? null;
  const lookup = name === null ? { mapped: false as const } : lookupCause("gtfs_rt_cause", name);
  return { name, causeCode: lookup.mapped ? lookup.causeCode : null };
}

/**
 * Classifies one alert and names the rule that decided (the rule is for counts only). In this order: a text that
 * names a person event, a cause value outside the enum, a cause of the feed that involves persons, a text that is not
 * a known cause text (or no text at all), a known text that stands for a persons cause, known texts that give two
 * causes: each is the neutral class. Only an alert whose texts are all known and give one harmless cause is kept.
 */
export function classifyAlertWithRule(alert: RtAlert): { cause: AlertCause; rule: AlertRule } {
  const texts = [...alert.headerText, ...alert.descriptionText].map((t) => t.text);
  const links = alert.url.map((t) => t.text);
  if ([...texts, ...links].some(namesPersonEvent)) return { cause: NEUTRAL, rule: "persons_text" };
  const feed = enumCause(alert);
  if (feed.name === null) return { cause: NEUTRAL, rule: "unknown_cause_value" };
  if (isNeutral(feed.causeCode)) return { cause: NEUTRAL, rule: "persons_cause" };
  const codes = texts.length === 0 ? undefined : knownCodes(texts);
  if (codes === undefined) return { cause: NEUTRAL, rule: "unknown_text" };
  const causes = codes.map((code) => textCauseOf(code, feed.causeCode));
  if (causes.some(isNeutral)) return { cause: NEUTRAL, rule: "persons_cause" };
  if (new Set(causes).size > 1) return { cause: NEUTRAL, rule: "conflicting_texts" };
  const irisCode = new Set(codes).size === 1 ? (codes[0] ?? null) : null;
  return { cause: { kind: "cause", causeCode: causes[0] ?? null, irisCode }, rule: "cause_text" };
}

/** What may be kept of one gtfs.de alert under the persons rule (see the module comment). */
export function classifyAlert(alert: RtAlert): AlertCause {
  return classifyAlertWithRule(alert).cause;
}

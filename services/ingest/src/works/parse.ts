import { irisTimeToIso } from "../db-apis/berlin-time.ts";
import { namesPersonEvent } from "../signals/alert-causes.ts";

export type TrackCategory =
  | "construction"
  | "track"
  | "bridge"
  | "switch"
  | "signal"
  | "interlocking"
  | "crossing"
  | "overhead"
  | "vehicle"
  | "staff";

export type TrackEffect =
  | "closure"
  | "cancelled"
  | "partly_cancelled"
  | "diversion"
  | "slower"
  | "opposite_track"
  | "held"
  | "other_times"
  | "other";

export interface TrackWindow {
  readonly fromDate: string;
  readonly toDate: string;
  /** 1 Monday to 7 Sunday. */
  readonly weekdays: readonly number[];
  readonly fromTime: string;
  readonly toTime: string;
}

export interface TrackSection {
  readonly from: string;
  readonly to: string;
  readonly line: number | null;
}

export interface TrackNotice {
  readonly key: string;
  readonly kind: "works" | "disruption";
  readonly category: TrackCategory;
  readonly term: string | null;
  readonly effects: readonly TrackEffect[];
  readonly severe: boolean;
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly windows: readonly TrackWindow[];
  readonly sections: readonly TrackSection[];
  readonly stopDhids: readonly string[];
  readonly points: readonly (readonly [number, number])[];
}

export interface TrackPlace {
  readonly ril100: string;
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
}

export interface TrackAnswer {
  readonly notices: readonly TrackNotice[];
  /** Keys of the messages that are not known to be free of persons; nothing else of them leaves the parser. */
  readonly withheld: readonly string[];
  readonly places: readonly TrackPlace[];
  /** Records without an id or a readable shape, left out. */
  readonly unreadable: number;
}

type Json = Readonly<Record<string, unknown>>;

const record = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : []);
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;
const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

/** The kinds of works strecken.info names; DB's internal container names and unknown ones are left out. */
const WORK_TERMS: ReadonlySet<string> = new Set([
  "sonstige Arbeiten",
  "Brückenarbeiten",
  "Weichenerneuerung",
  "Arbeiten an LST-Anlagen",
  "Gleiserneuerung",
  "Bahnsteigarbeiten",
  "Oberleitungsarbeiten",
  "Gleiserneuerung mit Bettungsreinigung",
  "Gleiserneuerung mit BR, PSS und TE",
  "Schwellenauswechslung",
  "Schienenerneuerung",
  "Kabelarbeiten",
  "Weichenerneuerung mit PSS",
  "Gleisauswechslung",
  "Arbeiten an Lärmschutzanlagen",
  "Arbeiten an Schalthäusern",
  "Durcharbeitung Gleise und Weichen",
  "Gleiserneuerung mit BR und PSS",
  "Tunnelarbeiten",
  "Schwellenerneuerung",
  "Durchlassarbeiten",
  "Fels-/Hangsanierung",
  "Weicheneinbau",
  "Weichenausbau",
  "Vegetationsarbeiten",
  "Schienenauswechslung",
  "Untergrundverbesserung",
  "Gleisumbau ohne Schienenwechsel",
  "Stützmauerarbeiten",
  "Inbetriebnahme",
  "Kampfmittelsondierung",
  "Durcharbeitung von Weichen",
  "Durcharbeitung von Gleisen",
  "Schleifen von Schienen",
  "Schienenschleifen Weichen",
  "Arbeiten am Bahnübergang",
  "Brückenprüfung",
  "Baugrunduntersuchung",
  "Planbare kleine Instandhaltung",
  "Auswechslung v Weichengroßteilen",
  "Oberleitungsvollinspektion",
  "Gleislageberichtigung",
  "Arbeiten an Telekommunikationsanlagen",
  "Tiefenentwässerung",
  "Stromschienenarbeiten",
  "Oberbauschweißen",
]);

/**
 * Cause and subcause pairs of DB InfraGO that involve no person. Every other pair, a new one and an ambiguous one
 * ("Hindernis im/am Gleis", "Gefährliches Ereignis", "Behördliche Maßnahme") included, is withheld.
 */
const DISRUPTION_CATEGORIES: Readonly<Record<string, TrackCategory>> = {
  "Störung am Fahrweg|Gleislagefehler": "track",
  "Störung am Fahrweg|Schienenbruch": "track",
  "Störung am Fahrweg|Sonstige Störung am Fahrweg": "track",
  "Störung am Fahrweg|Brückenbeschädigung": "bridge",
  "Störung am Fahrweg|Weichenstörung": "switch",
  "Störung an Signalanlagen|Signalstörung": "signal",
  "Störung an Signalanlagen|Rotausleuchtung": "signal",
  "Störung an Signalanlagen|Stellwerkstörung": "interlocking",
  "Störung an Signalanlagen|BÜ Störung": "crossing",
  "Störung an Oberleitungsanlagen|": "overhead",
  "Fahrzeugstörung|Triebfahrzeugschaden": "vehicle",
  "Fahrzeugstörung|Wagenschaden": "vehicle",
  "Unregelmäßigkeiten Bau|": "construction",
  "Nicht-/Unterbesetzung von Stellwerken|": "staff",
};

const EFFECTS: Readonly<Record<string, TrackEffect>> = {
  TOTALSPERRUNG: "closure",
  AUSFALL: "cancelled",
  TEILAUSFALL: "partly_cancelled",
  UMLEITUNG: "diversion",
  UMLEITUNG_UNTER_ERLEICHTERTEN_BEDINGUNGEN: "diversion",
  FAHRZEITVERLAENGERUNG: "slower",
  GGL_MIT_ZS_6: "opposite_track",
  GGL_MIT_ZS_8: "opposite_track",
  ZURUECKHALTEN_VON_ZUEGEN: "held",
  ABWEICHUNG_VOM_FPL: "other_times",
};

const WEEKDAYS = ["MONTAG", "DIENSTAG", "MITTWOCH", "DONNERSTAG", "FREITAG", "SAMSTAG", "SONNTAG"];
const RAIL_CLASSES: ReadonlySet<unknown> = new Set([0, 1, 13, 14, 15, 16, 17, 18]);
const LOCAL_TIME = /^20(\d{2})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^(\d{2}:\d{2})(:\d{2})?$/;
const RIL100 = /^[A-ZÄÖÜ0-9 ]{2,6}$/;
const DHID = /^[a-z]{2}:\d{5}:[0-9A-Za-z_]+/;
const MERCATOR_M = 20_037_508.342789244;

function effectOf(value: unknown): TrackEffect {
  const name = text(value) ?? "";
  return Object.hasOwn(EFFECTS, name) ? (EFFECTS[name] as TrackEffect) : "other";
}

/** A German local time of strecken.info as an instant. */
export function berlinInstant(value: unknown): string | null {
  const match = LOCAL_TIME.exec(text(value) ?? "");
  return match ? irisTimeToIso(match.slice(1).join("")) : null;
}

function periodOf(value: unknown): { startsAt: string; endsAt: string | null } | null {
  const startsAt = berlinInstant(record(value).beginn);
  const endsAt = berlinInstant(record(value).ende);
  return startsAt === null || (endsAt !== null && endsAt < startsAt) ? null : { startsAt, endsAt };
}

function lonLat(value: unknown): [number, number] | null {
  const { x, y } = record(value);
  if (typeof x !== "number" || typeof y !== "number") return null;
  const lon = (x / MERCATOR_M) * 180;
  const lat = (Math.atan(Math.sinh((y / MERCATOR_M) * Math.PI)) * 180) / Math.PI;
  const inside = lon > 5 && lon < 16 && lat > 46 && lat < 56;
  return inside ? [Number(lon.toFixed(5)), Number(lat.toFixed(5))] : null;
}

const ril100 = (value: unknown): string | null => {
  const code = text(value);
  return code !== null && RIL100.test(code) ? code : null;
};

function windowOf(value: Json): TrackWindow | null {
  const fromDate = text(value.vonDatum);
  const toDate = text(value.bisDatum);
  const fromTime = CLOCK.exec(text(value.vonUhrzeit) ?? "")?.[1];
  const toTime = CLOCK.exec(text(value.bisUhrzeit) ?? "")?.[1];
  const days = Array.isArray(value.wochentage) ? value.wochentage : [];
  const weekdays = WEEKDAYS.flatMap((name, at) => (days.includes(name) ? [at + 1] : []));
  if (!fromDate || !toDate || !DATE.test(fromDate) || !DATE.test(toDate)) return null;
  return fromTime && toTime && weekdays.length > 0
    ? { fromDate, toDate, weekdays, fromTime, toTime }
    : null;
}

const strings = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  return value !== null && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
};

const namesPersons = (value: unknown): boolean =>
  strings(value).some((item) => namesPersonEvent(item.replaceAll(/<[^>]*>/g, "")));

const lineNumbers = (value: unknown): number[] =>
  Array.isArray(value) ? value.filter((line): line is number => Number.isInteger(line)) : [];

function workPlaces(item: Json, from: string, to: string): TrackPlace[] {
  const ends = [
    [from, item.langnameVon, record(item.koordinaten).von],
    [to, item.langnameBis, record(item.koordinaten).bis],
  ] as const;
  return ends.flatMap(([code, label, where]) => {
    const point = lonLat(where);
    const name = text(label);
    return point && name ? [{ ril100: code, name, lon: point[0], lat: point[1] }] : [];
  });
}

/** The works of strecken.info: their fields are codes, names of places and one term; nothing in them is free text. */
export function parseStreckenWorks(payload: unknown): TrackAnswer {
  const notices: TrackNotice[] = [];
  const withheld: string[] = [];
  const places = new Map<string, TrackPlace>();
  let unreadable = 0;
  for (const item of list(payload)) {
    const key = text(item.baustellenID);
    const from = ril100(item.ril100Von);
    const to = ril100(item.ril100Bis);
    const period = periodOf(item.zeitraum);
    if (!key) {
      unreadable += 1;
      continue;
    }
    const term = text(item.arbeiten);
    if (namesPersons(term)) {
      withheld.push(key);
      continue;
    }
    if (!from || !to || !period?.endsAt) {
      unreadable += 1;
      continue;
    }
    for (const place of workPlaces(item, from, to)) places.set(place.ril100, place);
    const lines = lineNumbers(item.streckennummern);
    notices.push({
      key,
      kind: "works",
      category: "construction",
      term: WORK_TERMS.has(term ?? "") ? term : null,
      effects: [effectOf(item.wirkung)],
      severe: item.gleisEinschraenkung === "SCHWER",
      ...period,
      windows: list(item.gueltigkeiten).flatMap((value) => windowOf(value) ?? []),
      sections: (lines.length > 0 ? lines : [null]).map((line) => ({ from, to, line })),
      stopDhids: [],
      points: [],
    });
  }
  return { notices, withheld, places: [...places.values()], unreadable };
}

/**
 * The disruptions of strecken.info. A record is kept only for a cause pair known to involve no person, and only when
 * no text of it names a person event; its free text is read for that check and never kept.
 */
export function parseStreckenDisruptions(payload: unknown): TrackAnswer {
  const notices: TrackNotice[] = [];
  const withheld: string[] = [];
  let unreadable = 0;
  for (const item of list(payload)) {
    const key = text(item.key);
    if (!key) {
      unreadable += 1;
      continue;
    }
    const pair = `${text(item.cause) ?? ""}|${text(item.subcause) ?? ""}`;
    if (!Object.hasOwn(DISRUPTION_CATEGORIES, pair) || namesPersons(item)) {
      withheld.push(key);
      continue;
    }
    if (item.abgelaufen === true) continue;
    const period = periodOf(item.zeitraum);
    if (!period) {
      unreadable += 1;
      continue;
    }
    const [cause, subcause] = pair.split("|");
    notices.push({
      key,
      kind: "disruption",
      category: DISRUPTION_CATEGORIES[pair] as TrackCategory,
      term: subcause || cause || null,
      effects: unique(list(item.wirkungenMitVerkehrsarten).map(({ wirkung }) => effectOf(wirkung))),
      severe: item.gleisEinschraenkung === "SCHWER",
      ...period,
      windows: [],
      sections: list(item.abschnitte).flatMap((section) => {
        const from = ril100(record(section.von).ril100);
        const to = ril100(record(section.bis).ril100);
        const line = section.streckennummer;
        return from && to
          ? [{ from, to, line: typeof line === "number" && Number.isInteger(line) ? line : null }]
          : [];
      }),
      stopDhids: [],
      points: list(item.koordinaten).flatMap((where) => {
        const point = lonLat(where);
        return point ? [point] : [];
      }),
    });
  }
  return { notices, withheld, places: [], unreadable };
}

/**
 * The VRR notices about trains. Their texts are free and carry no cause of their own, so only a notice whose fields
 * say construction work is kept, without its text; every other one is withheld.
 */
export function parseVrrNotices(payload: unknown): TrackAnswer {
  const notices: TrackNotice[] = [];
  const withheld: string[] = [];
  let unreadable = 0;
  for (const item of list(record(record(payload).infos).current)) {
    const affected = record(item.affected);
    const rail = list(affected.lines).some((line) =>
      RAIL_CLASSES.has(record(line.product).class as number),
    );
    if (!rail) continue;
    const key = text(item.id);
    if (!key) {
      unreadable += 1;
      continue;
    }
    if (record(item.properties).EquipmentReason !== "constructionWork" || namesPersons(item)) {
      withheld.push(key);
      continue;
    }
    const validity = list(record(item.timestamps).validity);
    const instants = (name: "from" | "to") =>
      validity
        .flatMap((value) => {
          const at = Date.parse(text(value[name]) ?? "");
          return Number.isNaN(at) ? [] : [new Date(at).toISOString()];
        })
        .sort();
    const startsAt = instants("from")[0] ?? null;
    const endsAt = instants("to").at(-1) ?? null;
    if (!startsAt || (endsAt !== null && endsAt < startsAt)) {
      unreadable += 1;
      continue;
    }
    notices.push({
      key,
      kind: "works",
      category: "construction",
      term: null,
      effects: ["other"],
      severe: false,
      startsAt,
      endsAt,
      windows: [],
      sections: [],
      stopDhids: unique(
        list(affected.stops).flatMap((stop) => DHID.exec(text(stop.id) ?? "")?.[0] ?? []),
      ),
      points: [],
    });
  }
  return { notices, withheld, places: [], unreadable };
}

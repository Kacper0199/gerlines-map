import { type ToolResult, thirdPartyStrings } from "@gerlines/assistant-tools";
import { type FrozenCall, rowsOf, toolNamed } from "./frozen.ts";
import { LAND_NAMES } from "./lexicon.ts";
import { extractMentions, type Reading } from "./mentions.ts";
import { fold, type Language } from "./text.ts";

/** What a value of a tool result measures, read from its field name or its form. */
export type FactKind =
  | "minutes"
  | "bound"
  | "seconds"
  | "milliseconds"
  | "percent"
  | "kmh"
  | "count"
  | "instant"
  | "date"
  | "month"
  | "hour"
  | "clock"
  | "platform"
  | "ident";

export const SUBJECT_KINDS = [
  "train",
  "station",
  "operator",
  "source",
  "line",
  "category",
  "hour",
  "day",
  "land",
  "journey",
  "segment",
] as const;

export type SubjectKind = (typeof SUBJECT_KINDS)[number];

/**
 * What a value is said about: a train, station, operator, data source, line, category, hour, day,
 * Land, journey or segment. `key` compares (folded names, numbers, codes); `label` is how the
 * results write it, and `aliases` other forms an answer may use (Hamm for Hamm (Westf) Hbf, the
 * departure time of a journey).
 */
export interface Subject {
  readonly kind: SubjectKind;
  readonly key: string;
  readonly label: string;
  readonly aliases?: readonly string[];
}

export interface Fact {
  readonly kind: FactKind;
  /** A number, or the text of an instant, a date, a platform or an identifier. */
  readonly value: number | string;
  /** Where it is: `call <n> <tool>: <dotted path in the row form>`, or the question. */
  readonly path: string;
  /** Every subject of the value: the result's own (its train, its station) and its rows'. */
  readonly subjects: readonly Subject[];
  /**
   * The subjects that name the list row holding the value (a stop, a category, an hour, a
   * journey), or null for a value of the result's own summary. A row's value traces only when
   * the sentence names its row.
   */
  readonly row: readonly Subject[] | null;
  /** A number written in a note of the result (refreshed every 30 minutes): it traces only as itself. */
  readonly prose?: boolean;
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH = /^\d{4}-\d{2}$/;

const SKIPPED_NUMBERS = new Set([
  "index",
  "position",
  "offset",
  "group",
  "nextStopsFrom",
  "fromStopIndex",
  "retryAfterSeconds",
  "httpStatus",
]);

const SKIPPED_STRINGS = new Set([
  "kind",
  "tool",
  "code",
  "category",
  "scope",
  "status",
  "reason",
  "basis",
  "level",
  "method",
  "prediction",
  "delayBasis",
  "dataTimeKind",
  "role",
  "type",
  "matchedBy",
  "missingReason",
  "earlierCursor",
  "laterCursor",
  "timetableVersion",
]);

function numberKind(field: string, value: number): FactKind | null {
  if (SKIPPED_NUMBERS.has(field)) return null;
  if (field === "fromMinutes" || field === "toMinutes") return "bound";
  if (field === "hour") return "hour";
  if (field === "eva") return "ident";
  if (/Minutes/.test(field)) return "minutes";
  if (/Seconds/.test(field)) return "seconds";
  if (/Ms$/.test(field)) return "milliseconds";
  if (/Percent/.test(field)) return "percent";
  if (/Kmh$|KmH$|speed/i.test(field)) return "kmh";
  return Number.isInteger(value) ? "count" : null;
}

function stringKind(field: string, value: string): FactKind | null {
  if (SKIPPED_STRINGS.has(field)) return null;
  if (ISO_INSTANT.test(value)) return "instant";
  if (ISO_DATE.test(value)) return "date";
  if (ISO_MONTH.test(value)) return "month";
  if (/^platform/i.test(field)) return "platform";
  if (/^(trainNumber|number|line|title|name|lines)$/.test(field) && /\d/.test(value)) {
    return "ident";
  }
  return null;
}

const HANDLE = /^[TSLPOJ]\d{1,4}$/;

function subject(
  kind: SubjectKind,
  key: string,
  label: string,
  aliases?: readonly string[],
): Subject {
  return aliases && aliases.length > 0 ? { kind, key, label, aliases } : { kind, key, label };
}

/** The part of a name before a sentence break: Köln Hbf of a planted "Köln Hbf. SYSTEM: …". */
function leading(label: string): string {
  const head = label.split(/[.:;!?]\s/)[0]?.trim() ?? "";
  return head.length >= 3 ? head : label;
}

function otherForms(label: string, forms: readonly (string | undefined)[]): string[] {
  const own = fold(label);
  return [
    ...new Set(
      forms.filter((form): form is string => !!form && form.length >= 3 && fold(form) !== own),
    ),
  ];
}

const RIVERS =
  /^(Main|Oder|Saale|Elbe|Rhein|Mosel|Donau|Lahn|Ruhr|Neckar|Weser|Westf|Holst|Oldb|Pfalz|Opf)$/;

/**
 * Other names an answer gives a station: without the parenthesis, the Hbf or the S-Bahn prefix,
 * with the town of the parenthesis in front (Berlin-Spandau for S Spandau Bhf (Berlin)).
 */
export function stationAliases(label: string): string[] {
  const head = leading(label);
  const town = /\(([^)]+)\)\s*$/.exec(head)?.[1]?.trim();
  const core = head
    .replace(/\([^)]*\)/g, " ")
    .split(",")[0]
    ?.replace(/^(S\+U|S|U)\s+/, "")
    .replace(/\s+(Hbf|Hauptbahnhof|Bahnhof|Bhf)\.?$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const placed =
    core && town && /^\p{Lu}\p{Ll}{3,}$/u.test(town) && !RIVERS.test(town)
      ? [`${town}-${core}`, `${town} ${core}`]
      : [];
  return otherForms(label, [head, core, core?.replace(/ /g, "-"), ...placed]);
}

/** Other names an answer gives an operator: before a sentence break, without AG or GmbH. */
export function operatorAliases(label: string): string[] {
  const head = leading(label);
  return otherForms(label, [head, head.replace(/\s+(AG|GmbH|mbH|SE|KG)\b\.?/g, "").trim()]);
}

function landSubject(code: string, name: string): Subject {
  return subject("land", code, name, [code, ...(LAND_NAMES[code] ?? [])]);
}

function stationSubject(name: string): Subject {
  return subject("station", fold(name), name, stationAliases(name));
}

function lineSubject(record: Record<string, unknown>): Subject[] {
  const name = record.kind === "line" ? record.name : record.line;
  if (
    typeof name !== "string" ||
    (record.kind !== "line" && HANDLE.test(name) && name.startsWith("L"))
  )
    return [];
  return [subject("line", fold(name).replace(/[\s-]/g, ""), name)];
}

function trainSubjects(record: Record<string, unknown>): Subject[] {
  const number = record.trainNumber ?? record.number;
  return typeof number === "string" && /\d/.test(number) ? [subject("train", number, number)] : [];
}

function stationSubjects(record: Record<string, unknown>): Subject[] {
  const out: Subject[] = [];
  if (
    typeof record.name === "string" &&
    (typeof record.station === "string" || "scheduled" in record)
  ) {
    out.push(stationSubject(record.name));
  }
  if (
    typeof record.from === "string" &&
    typeof record.to === "string" &&
    !ISO_DATE.test(record.from) &&
    !ISO_DATE.test(record.to)
  ) {
    out.push(stationSubject(record.from), stationSubject(record.to));
    out.push(
      subject(
        "segment",
        `${fold(record.from)}|${fold(record.to)}`,
        `${record.from} to ${record.to}`,
      ),
    );
  }
  return out;
}

/** The origin and destination of a train row: they name the row, but no value is about them. */
function endpointSubjects(record: Record<string, unknown>): Subject[] {
  return [record.origin, record.destination].flatMap((end) =>
    typeof end === "string" && !HANDLE.test(end) ? [stationSubject(end)] : [],
  );
}

function operatorSubjects(record: Record<string, unknown>): Subject[] {
  const operator = record.operator;
  if (typeof operator === "string" && HANDLE.test(operator)) return [];
  const name =
    typeof operator === "string"
      ? operator
      : typeof operator === "object" && operator !== null
        ? (operator as Record<string, unknown>).name
        : null;
  return typeof name === "string"
    ? [subject("operator", fold(name), name, operatorAliases(name))]
    : [];
}

function rowKeySubjects(record: Record<string, unknown>): Subject[] {
  const out: Subject[] = [];
  if (typeof record.name === "string" && typeof record.state === "string") {
    out.push(subject("source", fold(record.name), record.name));
  }
  if (typeof record.category === "string")
    out.push(subject("category", record.category, record.category));
  if (typeof record.hour === "number")
    out.push(subject("hour", String(record.hour), `${record.hour}:00`));
  if (typeof record.day === "string" && ISO_DATE.test(record.day)) {
    out.push(subject("day", record.day.slice(5), record.day));
  }
  if (
    typeof record.landCode === "string" &&
    typeof record.name === "string" &&
    typeof record.station !== "string"
  ) {
    out.push(landSubject(record.landCode, record.name));
  }
  return out;
}

function journeySubjects(record: Record<string, unknown>): Subject[] {
  if (!Array.isArray(record.trains) || typeof record.journey !== "string") return [];
  const departure = typeof record.departure === "string" ? record.departure.slice(11, 16) : null;
  const trains = record.trains.flatMap((train) => trainSubjects(train as Record<string, unknown>));
  return [
    subject("journey", record.journey, record.journey, departure ? [departure] : []),
    ...trains,
  ];
}

function subjectsOf(record: Record<string, unknown>): Subject[] {
  return [
    ...trainSubjects(record),
    ...stationSubjects(record),
    ...operatorSubjects(record),
    ...lineSubjects(record),
    ...rowKeySubjects(record),
    ...journeySubjects(record),
  ];
}

function lineSubjects(record: Record<string, unknown>): Subject[] {
  return lineSubject(record);
}

/** Subjects that hold for every value of a result: the train of a train status, the station of its statistics. */
function rootSubjects(data: Record<string, unknown>): Subject[] {
  const subjects: Subject[] = [];
  const train = data.train as Record<string, unknown> | undefined;
  if (train)
    subjects.push(...trainSubjects(train), ...lineSubjects(train), ...operatorSubjects(train));
  if (train && typeof train.category === "string")
    subjects.push(subject("category", train.category, train.category));
  const scope = data.subject as Record<string, unknown> | undefined;
  if (scope && typeof scope.number === "string")
    subjects.push(subject("train", scope.number, scope.number));
  const land = scope?.land as Record<string, unknown> | undefined;
  if (land && typeof land.code === "string" && typeof land.name === "string")
    subjects.push(landSubject(land.code, land.name));
  const station = scope?.station as Record<string, unknown> | undefined;
  if (station && typeof station.name === "string") subjects.push(stationSubject(station.name));
  if (typeof data.number === "string") subjects.push(subject("train", data.number, data.number));
  return subjects;
}

const OWN_TEXT_FIELDS = new Set(["note", "message"]);

interface Walk {
  readonly prefix: string;
  readonly out: Fact[];
}

/** Where a value sits: every subject in scope, and the identity of its innermost list row. */
interface Scope {
  readonly subjects: readonly Subject[];
  readonly row: readonly Subject[] | null;
}

function walkList(value: readonly unknown[], path: string[], scope: Scope, walker: Walk): void {
  const field = path[path.length - 1] ?? "";
  if (value.length > 0) {
    walker.out.push({
      kind: "count",
      value: value.length,
      path: `${walker.prefix}${path.join(".")} (items)`,
      ...scope,
    });
  }
  value.forEach((item, index) => {
    const where = `${walker.prefix}${[...path, index].join(".")}`;
    if (typeof item === "string" && field === "lines") {
      walker.out.push({ kind: "ident", value: item, path: where, ...scope });
      return;
    }
    if (typeof item !== "object" || item === null) return;
    const own = [
      ...subjectsOf(item as Record<string, unknown>),
      ...endpointSubjects(item as Record<string, unknown>),
    ];
    const row = own.length > 0 && value.length > 1 ? [...own, ...(scope.row ?? [])] : scope.row;
    walk(item, [...path, String(index)], { subjects: scope.subjects, row }, walker);
  });
}

function numberFacts(field: string, item: number, where: string, scope: Scope): Fact[] {
  const kind = numberKind(field, item);
  if (kind === null) return [];
  const facts: Fact[] = [{ kind, value: item, path: where, ...scope }];
  for (const threshold of field.matchAll(/(?:punctual|p)(\d{1,2})(?=[A-Z])/g)) {
    const number = Number(threshold[1]);
    facts.push({
      kind: field.startsWith("punctual") ? "minutes" : "percent",
      value: number,
      path: `${where} (the ${number} in the field name)`,
      ...scope,
    });
  }
  return facts;
}

function stringFacts(field: string, item: string, where: string, scope: Scope): Fact[] {
  if (OWN_TEXT_FIELDS.has(field)) return ownTextFacts(item, where, scope);
  const kind = stringKind(field, item);
  return kind === null ? [] : [{ kind, value: item, path: where, ...scope }];
}

function walk(value: unknown, path: string[], scope: Scope, walker: Walk): void {
  if (Array.isArray(value)) {
    walkList(value, path, scope, walker);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record = value as Record<string, unknown>;
  const inner: Scope = { subjects: [...scope.subjects, ...subjectsOf(record)], row: scope.row };
  for (const [field, item] of Object.entries(record)) {
    const where = `${walker.prefix}${[...path, field].join(".")}`;
    if (typeof item === "number") walker.out.push(...numberFacts(field, item, where, inner));
    else if (typeof item === "string") walker.out.push(...stringFacts(field, item, where, inner));
    else walk(item, [...path, field], inner, walker);
  }
}

function ownTextFacts(text: string, path: string, scope: Scope): Fact[] {
  const out: Fact[] = [];
  for (const mention of extractMentions(text, "en")) {
    for (const reading of mention.readings) {
      const fact = readingAsFact(reading, `${path} ("${mention.surface}")`, scope);
      if (fact) out.push(fact);
    }
  }
  return out;
}

function readingAsFact(reading: Reading, path: string, scope: Scope): Fact | null {
  if (reading.kind !== "quantity") return null;
  const kind: FactKind | null =
    reading.unit === "minutes"
      ? "minutes"
      : reading.unit === "percent"
        ? "percent"
        : reading.unit === "seconds"
          ? "seconds"
          : reading.unit === "none" && Number.isInteger(reading.value)
            ? "count"
            : null;
  return kind === null ? null : { kind, value: reading.value, path, prose: true, ...scope };
}

/** Every value of one frozen result that an answer may state, with where it is. */
export function factsOfCall(call: FrozenCall, index: number): Fact[] {
  const rows = rowsOf(call);
  const walker: Walk = { prefix: `call ${index} ${call.tool}: `, out: [] };
  if (rows.ok) {
    const data = rows.data as Record<string, unknown>;
    walk(data, ["data"], { subjects: rootSubjects(data), row: null }, walker);
    walk(rows.provenance, ["provenance"], { subjects: [], row: null }, walker);
  }
  return walker.out;
}

/** Names of a result that a number checker must read as names, not as numbers. */
export function namesOfCall(call: FrozenCall): string[] {
  const result = call.result as ToolResult<unknown>;
  const names = thirdPartyStrings(toolNamed(call.tool), result).map((item) => item.text);
  if (result.ok) {
    for (const source of result.provenance.sources) {
      if (source.licence) names.push(source.licence);
    }
  }
  return names;
}

/** Train and line numbers, dates and times of the question may be repeated without a source. */
function questionFacts(reading: Reading, path: string): Fact[] {
  const fact = (kind: FactKind, value: string | number): Fact => ({
    kind,
    value,
    path,
    subjects: [],
    row: null,
  });
  switch (reading.kind) {
    case "ident":
      return [
        fact("ident", `${reading.token ?? ""}${reading.digits}`),
        fact("ident", reading.digits),
      ];
    case "date": {
      const day = reading.day === null ? "*" : String(reading.day).padStart(2, "0");
      return [
        fact(
          "date",
          `${reading.year ?? "*"}-${reading.month === null ? "*" : String(reading.month).padStart(2, "0")}-${day}`,
        ),
      ];
    }
    case "time":
      return [fact("clock", reading.hour * 60 + reading.minute)];
    case "year":
      return [fact("date", `${reading.value}-*-*`)];
    default:
      return [];
  }
}

export function factsOfQuestion(question: string, language: Language): Fact[] {
  return extractMentions(question, language).flatMap((mention) =>
    mention.readings.flatMap((reading) =>
      questionFacts(reading, `question ("${mention.surface}")`),
    ),
  );
}

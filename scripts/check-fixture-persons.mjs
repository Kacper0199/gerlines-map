#!/usr/bin/env node
// Lint of test data under the persons rule: a cause that involves persons may stand only beside an invented stop, train
// and time. A cause involves persons when the notice parser puts it in the neutral class (`messageCause` of
// services/ingest/src/signals/iris-notices.ts: a persons code or HIM category, or an unknown value of a cause
// vocabulary, deny by default), when a value is the neutral code `external.emergency`, a GTFS-RT cause the map sends
// there, or a text the persons word list matches (`namesPersonEvent`), or when a gtfs.de alert is neutral by
// `classifyAlertWithRule` (a persons rule). Files read: every tracked file in a folder named fixture(s), __fixtures__,
// test-vectors, testdata, golden, mock(s), __mocks__, data, test(s), __tests__ or e2e, and every test source
// (`*.test.*`, `*.spec.*`, `*.test-support.*`, Python `test_*.py` and `*_test.py`); `.gz` and `.zip` are opened, `.pb`
// is decoded as a GTFS-RT feed. A file it cannot read as its type is a finding naming only the error kind (fail
// closed); opaque binary types (tiles, parquet, model weights) are counted in the summary. IRIS messages outside a
// stop count as well.
//   IRIS answers (read with the project's XML parser, also inline in test sources): a stop holding such a message
//     needs an invented stop id (daily id 9999, twelve zeros, three digits: above the signed 64-bit range, so no real
//     IRIS id has it), invented train numbers in `tl n` and in the trailing number of `fb` (99 and four digits, or a
//     display equal to its invented line), an invented line `l` (letters and 900 to 999), paths of invented places
//     only, invented `wings` and `tra` trips, and on every message of the stop an id `invented-<word>-<n>`
//     and a `ts-tts` on a whole minute. A stop with an invented id anywhere carries only invented trains and places.
//   JSON and JSON lines: on an object with such a cause and on every object above it, an IRIS trip or stop id under an
//     id or key field must be invented and a train number invented; below the object (the alert rule) every trip, route,
//     stop and agency selector and every `messageId` must be invented and every time a whole minute; its own id must be
//     invented.
//   gtfs.de alerts: a neutral alert needs invented entity and selector ids and active periods on whole minutes.
//   Test sources: the object literal around a persons code, category or cause (persons words in free text are left to
//     the JSON files) may hold no IRIS id that is not invented, no train number
//     that is not invented and no time off a whole minute.
// Not decidable and therefore not checked: minute times, platforms, station numbers (the answer's station stays).
// Findings name the file, the line and the field, never the value.
// Usage: node scripts/check-fixture-persons.mjs [--tree <folder>] [files...]
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";
import { parseXml } from "../services/ingest/src/db-apis/xml.ts";
import { decodeFeed } from "../services/ingest/src/gtfs-rt/decode.ts";
import {
  classifyAlertWithRule,
  namesPersonEvent,
} from "../services/ingest/src/signals/alert-causes.ts";
import { GTFS_RT_CAUSE_MAP, NEUTRAL_CAUSE } from "../services/ingest/src/signals/causes.ts";
import { messageCause } from "../services/ingest/src/signals/iris-notices.ts";
import { repoRoot } from "./check.mjs";

export const INVENTED_DAILY = /^-?99990{12}\d{3}$/;
export const INVENTED_TRAIN = /^99\d{4}$/;
export const INVENTED_LINE = /^[A-Za-z]*9\d\d$/;
export const INVENTED_ID = /^invented-[a-z]+-\d+(?:-\d+)?$/;
export const INVENTED_SECOND = /:00\.000$/;
export const INVENTED_PLACES = [
  "Beispielstadt",
  "Musterstadt",
  "Testhausen",
  "Neudorf am Beispiel",
  "Musterberg",
  "Probstadt",
  "Beispielheim",
  "Mustertal",
  "Erfundenau",
  "Fiktivburg",
  "Platzhalterfeld",
  "Exempelhafen",
];
const INVENTED_PLACE = new RegExp(
  `^(?:${INVENTED_PLACES.join("|")})(?: (?:Hbf|Nord|Süd|West|Ost|Mitte|Bf))?$`,
);
export const EXEMPT = {
  "scripts/check-fixture-persons.test.mjs": "holds the made-up bypass cases the lint has to catch",
};

const IRIS_ID = /^(-?\d{1,20})-\d{10}(?:-\d{1,4})?$/;
const IRIS_ID_IN_TEXT = /(?<![\w-])(-?\d{12,20})-\d{10}(?:-\d{1,4})?(?![\w-])/g;
const DATA_FOLDER =
  /(^|\/)(fixtures?|__fixtures__|test-vectors|testdata|golden|mocks?|__mocks__|data|tests?|__tests__|e2e)\//;
const TEST_SOURCE = /\.(test|spec|test-support)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.py$/;
const OPAQUE = /\.(bin|pbf|parquet|zst|png|jpe?g|webp|gif|avif|woff2?|onnx|pdf)$/;
const CODE = /\.(?:[cm]?[jt]sx?|py)$/;
const PERSONS_ENUMS = new Set(
  Object.entries(GTFS_RT_CAUSE_MAP)
    .filter(([, code]) => code === NEUTRAL_CAUSE)
    .map(([name]) => name),
);
const TEMPLATE = "TEMPLATE";

const inventedId = (id) => INVENTED_DAILY.test(IRIS_ID.exec(id ?? "")?.[1] ?? "");
const inventedTrain = (value) => INVENTED_TRAIN.test(String(value));
const lineAt = (text, index) => text.slice(0, index).split("\n").length;
const integer = (value) => (value !== undefined && /^-?\d+$/.test(value) ? Number(value) : null);

function wholeMinute(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 1e8) return true;
    return value % (value > 1e11 ? 60_000 : 60) === 0;
  }
  if (typeof value !== "string") return true;
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::(\d{2})(?:\.(\d+))?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
    value,
  );
  if (!iso) return true;
  return (iso[1] ?? "00") === "00" && /^0*$/.test(iso[2] ?? "");
}

/** An IRIS message as the notice parser reads it, from XML attributes; a template value counts as unknown. */
function personsAttributes(a) {
  if (a.c === TEMPLATE || a.cat === TEMPLATE || a.t === TEMPLATE) return true;
  return (
    messageCause({ id: "", type: a.t ?? null, code: integer(a.c), category: a.cat ?? null })
      .causeCode === NEUTRAL_CAUSE
  );
}

function messagesOf(stop) {
  return [
    stop,
    ...stop.children.filter((child) => child.name === "ar" || child.name === "dp"),
  ].flatMap((element) => element.children.filter((child) => child.name === "m"));
}

const known = (value) => value !== undefined && value !== TEMPLATE;
/** The kind of an error only: a parser message can quote the input it refused. */
const kindOf = (error) => (error instanceof Error ? error.constructor.name : "error");
const realPath = (path) =>
  Boolean(path) && known(path) && path.split("|").some((place) => !INVENTED_PLACE.test(place));
const realRefs = (refs) =>
  Boolean(refs) && known(refs) && refs.split("|").some((ref) => !inventedId(`${ref}-0`));

function displayField(a) {
  if (!known(a.fb) || a.fb === a.l) return [];
  const number = /(\d+)\s*$/.exec(a.fb)?.[1];
  return number !== undefined && !inventedTrain(number) ? ["train number (fb)"] : [];
}

function eventFields(a) {
  return [
    ...(known(a.l) && !INVENTED_LINE.test(a.l) ? ["line (l)"] : []),
    ...displayField(a),
    ...["ppth", "cpth"].filter((name) => realPath(a[name])).map((name) => `path (${name})`),
    ...["wings", "tra"]
      .filter((name) => realRefs(a[name]))
      .map((name) => `trip reference (${name})`),
  ];
}

function trainFields(stop) {
  return stop.children.flatMap((element) => {
    const a = element.attributes;
    if (element.name === "tl")
      return known(a.n) && !inventedTrain(a.n) ? ["train number (tl n)"] : [];
    return element.name === "ar" || element.name === "dp" ? eventFields(a) : [];
  });
}

function messageFields(a) {
  const second = a["ts-tts"];
  return [
    ...(known(a.id) && !INVENTED_ID.test(a.id) ? ["message id"] : []),
    ...(a.id === undefined ? ["message id"] : []),
    ...(second === undefined && known(a.ts) ? ["message time (ts-tts missing)"] : []),
    ...(known(second) && !INVENTED_SECOND.test(second) ? ["message time (ts-tts)"] : []),
  ];
}

function stopFindings(stop) {
  const id = stop.attributes.id;
  const messages = messagesOf(stop);
  const persons = messages.some((m) => personsAttributes(m.attributes));
  const invented = inventedId(id);
  if (!persons && !invented) return { persons, fields: [] };
  const fields = new Set(trainFields(stop));
  if (persons && !invented && id !== TEMPLATE) fields.add("stop id");
  if (persons)
    for (const m of messages) for (const field of messageFields(m.attributes)) fields.add(field);
  const rule = persons ? "persons code beside a real value" : "invented stop with a real value";
  return { persons, fields: [...fields].map((field) => ({ field, rule })) };
}

function readXml(text) {
  try {
    return { root: parseXml(text) };
  } catch (error) {
    return { error: kindOf(error) };
  }
}

/** A message outside any stop (under the root): a persons one needs an invented id and second. */
function looseFindings(root) {
  const loose = root.name === "m" ? [root] : root.children.filter((child) => child.name === "m");
  return loose
    .filter((m) => personsAttributes(m.attributes))
    .flatMap((m) => messageFields(m.attributes))
    .map((field) => ({ field, rule: "persons code beside a real value" }));
}

/** An IRIS answer: every stop with a persons message or an invented id, and every message outside a stop. */
export function checkIrisXml(text, line = 1) {
  const { root, error } = readXml(text);
  if (!root) return [{ line, field: "document", rule: `unreadable IRIS XML (${error})` }];
  const stops = root.name === "s" ? [root] : root.children.filter((child) => child.name === "s");
  return [...stops.flatMap((stop) => stopFindings(stop).fields), ...looseFindings(root)].map(
    (finding) => ({ line, ...finding }),
  );
}

/** The index of the `}` that closes the `{` at `start`, or the end of the text. */
function closing(text, start) {
  let depth = 0;
  for (let at = start; at < text.length; at += 1) {
    if (text[at] === "{") depth += 1;
    if (text[at] === "}" && --depth === 0) return at;
  }
  return text.length - 1;
}

/** A template literal's `${...}`: a value inside quotes, an unknown attribute outside them. */
function untemplated(block) {
  let out = "";
  let quote = null;
  for (let at = 0; at < block.length; at += 1) {
    const char = block[at];
    if (char === "$" && block[at + 1] === "{") {
      out += quote ? TEMPLATE : ` c="${TEMPLATE}" `;
      at = closing(block, at + 1);
      continue;
    }
    if (char === '"' || char === "'") quote = quote === char ? null : (quote ?? char);
    out += char;
  }
  return out;
}

/** IRIS stops written inline in a test source or a text file, and messages written outside a stop. */
export function checkInlineIris(text) {
  const findings = [];
  const covered = [];
  for (const match of text.matchAll(/<s\b[^>]*?(?:\/>|>[\s\S]*?<\/s>)/g)) {
    covered.push([match.index, match.index + match[0].length]);
    const block = untemplated(match[0]);
    if (!/<m\b/.test(block) && !IRIS_ID.test(/\sid="([^"]*)"/.exec(block)?.[1] ?? "")) continue;
    findings.push(...checkIrisXml(block, lineAt(text, match.index)));
  }
  for (const match of text.matchAll(/<m\b[^>]*>/g)) {
    if (covered.some(([from, to]) => match.index >= from && match.index < to)) continue;
    const tag = untemplated(match[0]).replace(/\/?>$/, "/>");
    if (!/\s(?:c|cat|t)\s*=/.test(tag)) continue;
    findings.push(...checkIrisXml(tag, lineAt(text, match.index)));
  }
  return findings;
}

const ID_KEY = /^(?:id|stopKey|stop_key)$|(?:Id|_id|Key|_key)$/;
const TRAIN_KEY = /^(?:trainNumber|train_number|number|n)$/;
const TIME_KEY = /(?:time|Time|timestamp|Timestamp|_at|At|^from$|^to$|^valid|^start$|^end$)/;

function personsValue(value) {
  if (typeof value !== "string") return false;
  return value === NEUTRAL_CAUSE || PERSONS_ENUMS.has(value) || namesPersonEvent(value);
}

function personsMessageObject(node) {
  if (!("code" in node && ("type" in node || "kind" in node || "category" in node))) return false;
  const code = typeof node.code === "number" ? node.code : integer(node.code ?? undefined);
  const category = typeof node.category === "string" ? node.category : null;
  const message = { id: "", type: node.type ?? node.kind ?? null, code, category };
  return messageCause(message).causeCode === NEUTRAL_CAUSE;
}

function personsObject(node) {
  return (
    personsMessageObject(node) ||
    Object.values(node).some(
      (value) => personsValue(value) || (Array.isArray(value) && value.some(personsValue)),
    )
  );
}

const realIdentity = (key, value) =>
  ID_KEY.test(key) && typeof value === "string" && IRIS_ID.test(value) && !inventedId(value);
const realTrain = (key, value) =>
  TRAIN_KEY.test(key) && /^\d+$/.test(String(value)) && !inventedTrain(value);
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function ownFields(object) {
  return Object.entries(object).flatMap(([key, value]) => [
    ...(realIdentity(key, value) || realTrain(key, value) ? [key] : []),
    ...(isRecord(value)
      ? Object.entries(value)
          .filter(([inner, number]) => realTrain(inner, number))
          .map(([inner]) => `${key}.${inner}`)
      : []),
  ]);
}

const SELECTOR_KEY = /^(?:trip_?id|route_?id|stop_?id|agency_?id)$/i;
const MESSAGE_KEY = /^message_?id$/i;

/** Everything below a persons object, read with the alert rule: invented selectors and ids, whole-minute times. */
function entryFields(key, inner) {
  const text = typeof inner === "string";
  const realSelector = text && !inner.startsWith("invented-") && !inventedId(inner);
  return [
    ...(SELECTOR_KEY.test(key) && realSelector ? [`selector (${key})`] : []),
    ...(MESSAGE_KEY.test(key) && text && !INVENTED_ID.test(inner) ? [`message id (${key})`] : []),
    ...(TIME_KEY.test(key) && !wholeMinute(inner) ? [`time (${key})`] : []),
  ];
}

function descendantFields(node) {
  if (!node || typeof node !== "object") return [];
  return Object.entries(node).flatMap(([key, inner]) => [
    ...entryFields(key, inner),
    ...descendantFields(inner),
  ]);
}

const realOwnId = (object) =>
  typeof object?.id === "string" && !IRIS_ID.test(object.id) && !INVENTED_ID.test(object.id);

/** A message or a GTFS-RT shaped alert: the objects whose own id (or their entity's) names one real event. */
const identified = (node) =>
  ["code", "cause", "informedEntity", "informed_entity", "activePeriod", "active_period"].some(
    (key) => key in node,
  );

function personsFields(node, ancestors) {
  const realId = identified(node) && (realOwnId(node) || realOwnId(ancestors.at(-1)));
  return [
    ...(realId ? ["id"] : []),
    ...descendantFields(node),
    ...[...ancestors, node].flatMap(ownFields),
  ];
}

function inlineFields(node) {
  return Object.entries(node)
    .filter(([, text]) => typeof text === "string" && /<[sm]\b/.test(text))
    .flatMap(([key, text]) => checkInlineIris(text).map((finding) => `${key}: ${finding.field}`));
}

export function checkJson(value) {
  const fields = new Set();
  const walk = (node, ancestors) => {
    if (node === null || typeof node !== "object") return;
    if (isRecord(node)) {
      const found = [
        ...(personsObject(node) ? personsFields(node, ancestors) : []),
        ...inlineFields(node),
      ];
      for (const field of found) fields.add(field);
    }
    const next = Array.isArray(node) ? ancestors : [...ancestors, node];
    for (const child of Object.values(node)) walk(child, next);
  };
  walk(value, []);
  return [...fields].map((field) => ({ field, rule: "persons code beside a real value" }));
}

/** Whether the `{` at `at` opens a function body or block rather than an object literal. */
function opensBlock(text, at) {
  const before = text.slice(Math.max(0, at - 12), at).trimEnd();
  return /(?:\)|=>|\belse|\btry|\bfinally|\bdo)$/.test(before);
}

/** The nearest unclosed `{` before `index`, or -1. */
function unclosedBefore(text, index) {
  let depth = 0;
  for (let at = index; at >= 0; at -= 1) {
    if (text[at] === "}") depth += 1;
    if (text[at] !== "{") continue;
    if (depth === 0) return at;
    depth -= 1;
  }
  return -1;
}

/**
 * The object literal around `index`: from the nearest unclosed `{` before it, when that opens an object and not a
 * function body, to its match; the marker's line alone where no object holds it.
 */
function enclosingObject(text, index) {
  const start = unclosedBefore(text, index);
  if (start < 0 || opensBlock(text, start)) {
    const from = text.lastIndexOf("\n", index) + 1;
    const to = text.indexOf("\n", index);
    return { start: from, body: text.slice(from, to < 0 ? text.length : to) };
  }
  return { start, body: text.slice(start, closing(text, start) + 1) };
}

const CODE_MARKER = new RegExp(
  `"${NEUTRAL_CAUSE.replace(".", "\\.")}"|\\bNEUTRAL_CAUSE\\b|"(?:POLIZEIEINSATZ|MEDIZINISCHER_NOTFALL|${[...PERSONS_ENUMS].join("|")})"`,
  "g",
);

function objectFields(body) {
  return [
    ...[...body.matchAll(IRIS_ID_IN_TEXT)]
      .filter((id) => !INVENTED_DAILY.test(id[1]))
      .map(() => "IRIS id"),
    ...[...body.matchAll(/["']?\b(?:trainNumber|train_number|number)["']?\s*:\s*["'](\d+)["']/g)]
      .filter((train) => !inventedTrain(train[1]))
      .map(() => "train number"),
    ...[...body.matchAll(/"(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))"/g)]
      .filter((time) => !wholeMinute(time[1]))
      .map(() => "time off a whole minute"),
    ...[...body.matchAll(/ts-tts="([^"]*)"/g)]
      .filter((second) => !second[1].includes("${") && !INVENTED_SECOND.test(second[1]))
      .map(() => "message time (ts-tts)"),
  ];
}

/** A test source: inline IRIS stops, and the object literal around every persons value. */
export function checkSource(text) {
  const findings = checkInlineIris(text);
  const seen = new Set();
  for (const match of text.matchAll(CODE_MARKER)) {
    const { start, body } = enclosingObject(text, match.index);
    if (seen.has(start)) continue;
    seen.add(start);
    const line = lineAt(text, start);
    for (const field of objectFields(body)) {
      findings.push({ line, field, rule: "persons value beside a real value" });
    }
  }
  const unique = new Map(findings.map((finding) => [`${finding.line}|${finding.field}`, finding]));
  return [...unique.values()];
}

const notInventedSelector = (selector) =>
  [selector.trip?.tripId, selector.routeId, selector.stopId, selector.agencyId].some(
    (value) => value !== undefined && !value.startsWith("invented-"),
  );
const offMinute = (period) =>
  ![period.start, period.end].every((time) => time === undefined || time % 60 === 0);

function alertFields(entity) {
  if (!entity.alert || !classifyAlertWithRule(entity.alert).rule.startsWith("persons")) return [];
  return [
    ...(/^invented-[a-z]+-\d+$/.test(entity.id) ? [] : ["alert id"]),
    ...((entity.alert.informedEntities ?? []).some(notInventedSelector) ? ["informed entity"] : []),
    ...((entity.alert.activePeriods ?? []).some(offMinute)
      ? ["active period off a whole minute"]
      : []),
  ];
}

export function checkFeed(bytes) {
  const decoded = decodeFeed(bytes);
  if (!decoded.ok) {
    return [{ line: null, field: "feed", rule: "unreadable GTFS-RT feed" }];
  }
  const fields = new Set(decoded.feed.entities.flatMap(alertFields));
  return [...fields].map((field) => ({
    line: null,
    field,
    rule: "neutral alert beside a real value",
  }));
}

/** The entries of a zip archive, read from its central directory. */
export function zipEntries(bytes) {
  const buffer = Buffer.from(bytes);
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("no end of central directory");
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const entries = [];
  for (let n = 0; n < count; n += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error("broken central directory");
    const method = buffer.readUInt16LE(at + 10);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extra = buffer.readUInt16LE(at + 30);
    const comment = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    const dataAt = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(dataAt, dataAt + size);
    if (method !== 0 && method !== 8) throw new Error(`entry compressed with method ${method}`);
    entries.push({ name, bytes: method === 8 ? inflateRawSync(raw) : raw });
    at += 46 + nameLength + extra + comment;
  }
  return entries;
}

export function checkBytes(path, bytes) {
  const unreadable = (error) => [
    {
      line: null,
      field: "file",
      rule: `unreadable (${kindOf(error)})`,
    },
  ];
  try {
    if (path.endsWith(".gz")) return checkBytes(path.slice(0, -3), gunzipSync(bytes));
    if (path.endsWith(".zip")) {
      return zipEntries(bytes).flatMap((entry) =>
        checkBytes(entry.name, entry.bytes).map((finding) => ({
          ...finding,
          field: `${entry.name}: ${finding.field}`,
        })),
      );
    }
    if (path.endsWith(".pb")) return checkFeed(bytes);
  } catch (error) {
    return unreadable(error);
  }
  const text = Buffer.from(bytes).toString("utf8");
  if (/\.(json|geojson)$/.test(path)) {
    try {
      return checkJson(JSON.parse(text)).map((finding) => ({ ...finding, line: null }));
    } catch (error) {
      return unreadable(error);
    }
  }
  if (path.endsWith(".jsonl")) {
    return text.split("\n").flatMap((line, index) => {
      if (!line.trim()) return [];
      try {
        return checkJson(JSON.parse(line)).map((finding) => ({ ...finding, line: index + 1 }));
      } catch (error) {
        return unreadable(error).map((finding) => ({ ...finding, line: index + 1 }));
      }
    });
  }
  if (path.endsWith(".xml")) {
    if (/<timetable\b/.test(text)) return checkIrisXml(text);
    return checkInlineIris(text);
  }
  if (CODE.test(path) || path.endsWith(".snap")) return checkSource(text);
  return checkInlineIris(text);
}

export function selected(path) {
  return !Object.hasOwn(EXEMPT, path) && (DATA_FOLDER.test(path) || TEST_SOURCE.test(path));
}

export function fixtureFiles(root) {
  return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((path) => path && selected(path));
}

/** Every file of a folder that is not a git checkout. */
export function treeFiles(folder) {
  const walk = (dir) =>
    readdirSync(dir).flatMap((name) => {
      if (name === ".git" || name === "node_modules") return [];
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : [relative(folder, path)];
    });
  return walk(folder).filter(selected);
}

export function run(root, files = fixtureFiles(root)) {
  const findings = [];
  const opaque = [];
  for (const file of files) {
    if (OPAQUE.test(file)) {
      opaque.push(file);
      continue;
    }
    for (const finding of checkBytes(file, readFileSync(resolve(root, file)))) {
      findings.push({ file, ...finding });
    }
  }
  return { files: files.length, opaque: opaque.length, findings };
}

export function main(argv) {
  const tree = argv.indexOf("--tree");
  const root = tree >= 0 ? resolve(argv[tree + 1] ?? ".") : repoRoot();
  const named = argv.filter((arg, index) => arg !== "--tree" && !(tree >= 0 && index === tree + 1));
  const files = named.length > 0 ? named : tree >= 0 ? treeFiles(root) : undefined;
  const { files: count, opaque, findings } = run(root, files);
  for (const finding of findings) {
    const where = finding.line === null ? finding.file : `${finding.file}:${finding.line}`;
    process.stdout.write(`FAIL ${where} ${finding.rule}: ${finding.field}\n`);
  }
  process.stdout.write(
    findings.length === 0
      ? `fixture persons lint: ${count} files (${opaque} opaque binary files not read), no persons value beside a real stop, train or time\n`
      : `fixture persons lint: ${findings.length} findings in ${count} files\n`,
  );
  return findings.length === 0 ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = main(process.argv.slice(2));

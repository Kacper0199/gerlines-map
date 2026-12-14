import { isUtf8 } from "node:buffer";
import { parseXml, type XmlElement } from "../../db-apis/xml.ts";
import {
  cellKind,
  digest16,
  MSG_TYPES,
  own,
  type WarningCell,
  type WarningItem,
  WarningPayloadError,
  type WarningText,
} from "./model.ts";
import { readZip } from "./zip.ts";

const onlyOne = (values: readonly string[]): string | null =>
  values.length === 1 ? (values[0] ?? null) : null;

const local = (name: string): string => name.slice(name.indexOf(":") + 1);

const children = (element: XmlElement, name: string): XmlElement[] =>
  element.children.filter((child) => local(child.name) === name);

/** The text of the only child of that name, exactly as written; null when absent, an error when repeated. */
function single(element: XmlElement, name: string): string | null {
  const found = children(element, name);
  if (found.length > 1) {
    throw new WarningPayloadError(`<${name}> repeated in <${local(element.name)}>`);
  }
  const text = found[0]?.text;
  return text === undefined ? null : own(text);
}

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([+-]\d{2}:\d{2}|Z)$/;

/** A CAP dateTime, which always carries its offset; a value without one is a broken message. */
function capTime(element: XmlElement, name: string): number | null {
  const text = single(element, name);
  if (text === null) return null;
  const at = ISO_WITH_OFFSET.test(text) ? Date.parse(text) : Number.NaN;
  if (!Number.isFinite(at)) {
    throw new WarningPayloadError(`<${name}> is not a CAP time: ${text.slice(0, 40)}`);
  }
  return at;
}

function capNumber(element: XmlElement, name: string): number | null {
  const text = single(element, name);
  if (text === null) return null;
  const value = Number(text);
  if (text.trim() === "" || !Number.isFinite(value)) {
    throw new WarningPayloadError(`<${name}> is not a number: ${text.slice(0, 40)}`);
  }
  return value;
}

function pairs(element: XmlElement, name: string): [string, string][] {
  return children(element, name).map((pair) => [
    single(pair, "valueName") ?? "",
    single(pair, "value") ?? "",
  ]);
}

/** The identifier without the language part DWD appends (`.DEU`, `.ENG`), so both languages name one version. */
export function baseIdentifier(identifier: string, languageSuffix: string | undefined): string {
  const suffix = languageSuffix ? `.${languageSuffix}` : null;
  return suffix && identifier.endsWith(suffix) ? identifier.slice(0, -suffix.length) : identifier;
}

/**
 * A CAP `references` value as its space separated `sender,identifier,sent` triples, each identifier without the
 * language part, so both languages of an update state the same references.
 */
export function referenceTriples(
  value: string | null,
  languageSuffix?: string,
): [sender: string, identifier: string, sent: string][] {
  if (value === null) return [];
  return value
    .split(/\s+/)
    .filter((triple) => triple !== "")
    .map((triple) => {
      const parts = triple.split(",");
      if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
        throw new WarningPayloadError(
          `references entry is not sender,identifier,sent: ${triple.slice(0, 80)}`,
        );
      }
      return [parts[0], baseIdentifier(parts[1], languageSuffix), parts[2]];
    });
}

interface Shared {
  readonly categories: string[];
  readonly eventCode: string | null;
  readonly eventGroups: string[];
  readonly severity: string | null;
  readonly urgency: string | null;
  readonly certainty: string | null;
  readonly responseTypes: string[];
  readonly effectiveAt: number | null;
  readonly onsetAt: number | null;
  readonly expiresAt: number | null;
  readonly eventCodes: [string, string][];
  readonly cells: WarningCell[];
}

interface AreaParts {
  readonly cells: WarningCell[];
  readonly polygonAreas: number;
  readonly excludePolygons: number;
}

interface InfoParts extends Omit<AreaParts, "cells"> {
  readonly shared: Shared;
  readonly text: WarningText;
}

function cellOf(text: string, altitudeFt: number | null, ceilingFt: number | null): WarningCell {
  const id = /^\d{9}$/.test(text) ? Number(text) : Number.NaN;
  const kind = cellKind(id);
  if (kind === null) {
    throw new WarningPayloadError(`WARNCELLID ${text.slice(0, 20)} names no known cell layer`);
  }
  return { kind, id, altitudeFt, ceilingFt };
}

/** The warn cells of an info's areas with each area's altitude and ceiling; areas without a cell are counted. */
function readAreas(info: XmlElement): AreaParts {
  const cells = new Map<number, WarningCell>();
  let polygonAreas = 0;
  let excludePolygons = 0;
  for (const area of children(info, "area")) {
    const altitudeFt = capNumber(area, "altitude");
    const ceilingFt = capNumber(area, "ceiling");
    const geocodes = pairs(area, "geocode");
    const ids = geocodes.filter(([name]) => name === "WARNCELLID").map(([, value]) => value);
    excludePolygons += geocodes.filter(([name]) => name === "EXCLUDE_POLYGON").length;
    if (ids.length === 0) polygonAreas += 1;
    for (const cell of ids.map((text) => cellOf(text, altitudeFt, ceilingFt))) {
      const earlier = cells.get(cell.id);
      if (earlier && (earlier.altitudeFt !== altitudeFt || earlier.ceilingFt !== ceilingFt)) {
        throw new WarningPayloadError(
          `cell ${cell.id} is named twice with different altitude limits`,
        );
      }
      cells.set(cell.id, cell);
    }
  }
  return { cells: [...cells.values()].sort((a, b) => a.id - b.id), polygonAreas, excludePolygons };
}

function readInfo(info: XmlElement): InfoParts {
  const eventCodes = pairs(info, "eventCode");
  const areas = readAreas(info);
  const values = (key: string): string[] =>
    eventCodes.filter(([name]) => name === key).map(([, value]) => value);
  return {
    shared: {
      categories: children(info, "category").map((c) => own(c.text)),
      eventCode: onlyOne(values("II")),
      eventGroups: values("GROUP"),
      severity: single(info, "severity"),
      urgency: single(info, "urgency"),
      certainty: single(info, "certainty"),
      responseTypes: children(info, "responseType").map((c) => own(c.text)),
      effectiveAt: capTime(info, "effective"),
      onsetAt: capTime(info, "onset"),
      expiresAt: capTime(info, "expires"),
      eventCodes,
      cells: areas.cells,
    },
    text: {
      language: single(info, "language") ?? "en-US",
      event: single(info, "event"),
      headline: single(info, "headline"),
      description: single(info, "description"),
      instruction: single(info, "instruction"),
      senderName: single(info, "senderName"),
      web: single(info, "web"),
      contact: single(info, "contact"),
      parameters: pairs(info, "parameter"),
    },
    polygonAreas: areas.polygonAreas,
    excludePolygons: areas.excludePolygons,
  };
}

/** A message without an info states none of the info's fields; they stay missing. */
const NO_INFO: Shared = {
  categories: [],
  eventCode: null,
  eventGroups: [],
  severity: null,
  urgency: null,
  certainty: null,
  responseTypes: [],
  effectiveAt: null,
  onsetAt: null,
  expiresAt: null,
  eventCodes: [],
  cells: [],
};

function sharedOf(identifier: string, infos: readonly InfoParts[]): Shared {
  const first = infos[0]?.shared;
  if (!first) return NO_INFO;
  for (const info of infos.slice(1)) {
    if (digest16(info.shared) !== digest16(first)) {
      throw new WarningPayloadError(
        `the infos of ${identifier.slice(0, 80)} disagree beyond their texts`,
      );
    }
  }
  return first;
}

function header(alert: XmlElement): { identifier: string; msgType: string | null } {
  if (local(alert.name) !== "alert") {
    throw new WarningPayloadError(`root element is <${alert.name}>, not <alert>`);
  }
  const identifier = single(alert, "identifier");
  if (!identifier) throw new WarningPayloadError("CAP message without identifier");
  const msgType = single(alert, "msgType");
  if (msgType !== null && !MSG_TYPES.has(msgType)) {
    throw new WarningPayloadError(`msgType ${msgType.slice(0, 20)} is not a CAP message type`);
  }
  return { identifier, msgType };
}

/**
 * One CAP 1.2 message as a warning item. Texts keep every character the issuer wrote, after the XML entities are
 * decoded; the language of an info without one is CAP's default, en-US. Infos that disagree on anything but their
 * texts are refused, since a version has one set of fields.
 */
export function parseCapMessage(xml: string, languageSuffix?: string): WarningItem {
  const alert = parseXml(xml);
  const { identifier, msgType } = header(alert);
  const infos = children(alert, "info").map(readInfo);
  const shared = sharedOf(identifier, infos);
  const references = referenceTriples(single(alert, "references"), languageSuffix);
  const hasInfo = infos.length > 0;
  return {
    messageId: baseIdentifier(identifier, languageSuffix),
    msgType,
    status: single(alert, "status"),
    scope: single(alert, "scope"),
    sender: single(alert, "sender"),
    sentAt: capTime(alert, "sent"),
    effectiveAt: shared.effectiveAt,
    onsetAt: shared.onsetAt,
    startAt: null,
    expiresAt: shared.expiresAt,
    categories: hasInfo ? shared.categories : null,
    eventCode: shared.eventCode,
    eventGroups: hasInfo ? shared.eventGroups : null,
    severity: shared.severity,
    urgency: shared.urgency,
    certainty: shared.certainty,
    responseType: onlyOne(shared.responseTypes),
    referenceIds: references.map(([, id]) => id),
    geometry: null,
    fields: {
      sent: single(alert, "sent"),
      references,
      source: single(alert, "source"),
      codes: children(alert, "code").map((c) => own(c.text)),
      eventCodes: shared.eventCodes,
      responseTypes: shared.responseTypes,
      infos: infos.length,
      polygonAreas: infos.reduce((sum, info) => sum + info.polygonAreas, 0),
      excludePolygons: infos.reduce((sum, info) => sum + info.excludePolygons, 0),
    },
    cells: shared.cells,
    texts: infos.map((info) => info.text),
  };
}

/** Every message of a DWD CAP snapshot zip, in member order; one bad member fails the payload. */
export function parseCapZip(body: Buffer, languageSuffix?: string): WarningItem[] {
  return readZip(body).map((member) => {
    if (!member.name.endsWith(".xml")) {
      throw new WarningPayloadError(`zip member ${member.name} is not XML`);
    }
    if (!isUtf8(member.data)) {
      throw new WarningPayloadError(`zip member ${member.name} is not UTF-8`);
    }
    try {
      return parseCapMessage(member.data.toString("utf8"), languageSuffix);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new WarningPayloadError(`${member.name.slice(0, 120)}: ${reason}`);
    }
  });
}

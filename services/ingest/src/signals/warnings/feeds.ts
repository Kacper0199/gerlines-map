import { isUtf8 } from "node:buffer";
import { isRecord } from "../../guards.ts";
import { parseCapZip } from "./cap.ts";
import {
  MSG_TYPES,
  own,
  RECORDED_FEEDS,
  timeWithOffset,
  type WarningItem,
  WarningPayloadError,
  type WarningText,
} from "./model.ts";

/** A deep copy of parsed JSON with every string copied, so nothing kept pins the payload. */
function ownJson(value: unknown): unknown {
  if (typeof value === "string") return own(value);
  if (Array.isArray(value)) return value.map(ownJson);
  if (isRecord(value))
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [own(k), ownJson(v)]));
  return value;
}

function json(body: Buffer): unknown {
  if (!isUtf8(body)) throw new WarningPayloadError("payload is not UTF-8");
  try {
    return JSON.parse(body.toString("utf8"));
  } catch (error) {
    throw new WarningPayloadError(
      `payload is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

const emptyText = (language: string): WarningText => ({
  language,
  event: null,
  headline: null,
  description: null,
  instruction: null,
  senderName: null,
  web: null,
  contact: null,
  parameters: [],
});

/**
 * NINA `mapData.json`: one item per warning with id, version, type, severity, urgency, startDate, an optional
 * expiresDate, the event key and the title in each language NINA gives. The map data names no area and no sender:
 * those stay missing. Every field but the titles is kept in `fields` as given.
 */
export function parseNinaMapData(body: Buffer): WarningItem[] {
  const list = ownJson(json(body));
  if (!Array.isArray(list)) throw new WarningPayloadError("NINA map data is not a JSON array");
  return list.map((value, index) => {
    if (!isRecord(value)) throw new WarningPayloadError(`NINA item ${index} is not an object`);
    const id = value.id;
    if (typeof id !== "string" || id.trim() === "")
      throw new WarningPayloadError(`NINA item ${index} has no id`);
    if (!Number.isFinite(value.version))
      throw new WarningPayloadError(`NINA item ${id} has no numeric version`);
    const titles = value.i18nTitle ?? {};
    if (!isRecord(titles))
      throw new WarningPayloadError(`NINA item ${id} has titles that are not an object`);
    const texts = Object.entries(titles).map(([language, title]) => {
      if (typeof title !== "string")
        throw new WarningPayloadError(`NINA item ${id} title ${language} is not text`);
      return { ...emptyText(language), headline: title };
    });
    const { i18nTitle: _titles, ...fields } = value;
    const type = textOrNull(value.type);
    const transKeys = isRecord(value.transKeys) ? value.transKeys : {};
    return {
      messageId: id,
      msgType: type !== null && MSG_TYPES.has(type) ? type : null,
      status: null,
      scope: null,
      sender: null,
      sentAt: null,
      effectiveAt: null,
      onsetAt: null,
      startAt: timeWithOffset(value.startDate),
      expiresAt: timeWithOffset(value.expiresDate),
      categories: null,
      eventCode: textOrNull(transKeys.event),
      eventGroups: null,
      severity: textOrNull(value.severity),
      urgency: textOrNull(value.urgency),
      certainty: null,
      responseType: null,
      referenceIds: [],
      geometry: null,
      fields,
      cells: [],
      texts,
    };
  });
}

/**
 * LHP regional flood warnings as GeoJSON: one feature per alert area, its id the area id as the source gives it
 * (`BY_577`), its geometry kept as given. Properties are read from `properties`, or from the feature itself as in
 * the JSON form of the API. The headline and class name are texts in the collection's language (`und` when the
 * collection states none); the CAP block, sent only on request, is kept in `fields` and read for times that state
 * their offset. A feature without a headline gets no text, so it is never stored as an empty one; the book counts
 * it. Written from the alert example of the API description: no real alert had been recorded when it was written.
 */
export function parseLhpAlerts(body: Buffer): WarningItem[] {
  const collection = ownJson(json(body));
  if (!isRecord(collection) || collection.type !== "FeatureCollection") {
    throw new WarningPayloadError("LHP payload is not a GeoJSON FeatureCollection");
  }
  if (!Array.isArray(collection.features))
    throw new WarningPayloadError("LHP collection has no features list");
  const language = textOrNull(collection.lang) ?? "und";
  const updatedAt = timeWithOffset(collection.updated);
  return collection.features.map((feature, index) => ({
    ...lhpFeature(feature, index, language),
    sourceUpdatedAt: updatedAt,
  }));
}

function lhpId(
  feature: Record<string, unknown>,
  props: Record<string, unknown>,
  index: number,
): string {
  const rawId = feature.id ?? props.id;
  const id = typeof rawId === "string" || typeof rawId === "number" ? String(rawId) : "";
  if (id.trim() === "") throw new WarningPayloadError(`LHP feature ${index} has no id`);
  return id;
}

function lhpGeometry(geometry: unknown, id: string): string | null {
  if (geometry === null || geometry === undefined) return null;
  if (!isRecord(geometry) || typeof geometry.type !== "string") {
    throw new WarningPayloadError(`LHP feature ${id} has a geometry without a type`);
  }
  return JSON.stringify(geometry);
}

const knownType = (value: unknown): string | null => {
  const type = textOrNull(value);
  return type !== null && MSG_TYPES.has(type) ? type : null;
};

const classOf = (value: unknown): string | null =>
  typeof value === "string" || typeof value === "number" ? String(value) : null;

function lhpTexts(props: Record<string, unknown>, language: string): WarningText[] {
  const headline = textOrNull(props.alertHeadline);
  if (headline === null) return [];
  return [
    {
      ...emptyText(language),
      event: textOrNull(props.lhpClassName),
      headline,
      web: textOrNull(props.alertLink),
    },
  ];
}

function lhpFeature(feature: unknown, index: number, language: string): WarningItem {
  if (!isRecord(feature)) throw new WarningPayloadError(`LHP feature ${index} is not an object`);
  const { type: _type, geometry, properties, id: _id, ...flat } = feature;
  const props = { ...flat, ...(isRecord(properties) ? properties : {}) };
  const messageId = lhpId(feature, props, index);
  const cap = isRecord(props.cap) ? props.cap : {};
  const info = isRecord(cap.info) ? cap.info : {};
  return {
    messageId,
    msgType: knownType(cap.msgType),
    status: textOrNull(cap.status),
    scope: textOrNull(cap.scope),
    sender: textOrNull(cap.sender),
    sentAt: timeWithOffset(cap.sent),
    effectiveAt: timeWithOffset(info.effective),
    onsetAt: timeWithOffset(info.onset),
    startAt: null,
    expiresAt: timeWithOffset(info.expires),
    categories: typeof info.category === "string" ? [info.category] : null,
    eventCode: classOf(props.lhpClass),
    eventGroups: null,
    severity: textOrNull(info.severity),
    urgency: textOrNull(info.urgency),
    certainty: textOrNull(info.certainty),
    responseType: textOrNull(info.responseType),
    referenceIds: [],
    geometry: lhpGeometry(geometry, messageId),
    fields: props,
    cells: [],
    texts: lhpTexts(props, language),
  };
}

/** The warning items of one recorded payload of `sourceId`; a payload that does not read throws. */
export function parseWarningPayload(sourceId: string, body: Buffer): WarningItem[] {
  const recorded = RECORDED_FEEDS[sourceId];
  if (!recorded) throw new WarningPayloadError(`${sourceId} is not a warning source`);
  if (recorded.format === "cap_zip") return parseCapZip(body, recorded.capLanguage);
  if (recorded.format === "nina_map") return parseNinaMapData(body);
  return parseLhpAlerts(body);
}

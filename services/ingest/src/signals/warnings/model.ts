import { createHash } from "node:crypto";

export const WARNING_PRODUCER = "signals.warnings@1";

export type Feed = "dwd_cap" | "nina_mowas" | "nina_police" | "lhp_alert";

export type AreaKind = "municipality" | "county" | "land" | "coast" | "lake";

export type Display = "show" | "facts_link" | "model_only";

export const MSG_TYPES: ReadonlySet<string> = new Set([
  "Alert",
  "Update",
  "Cancel",
  "Ack",
  "Error",
]);

export class WarningPayloadError extends Error {}

/** One language of a warning, every field exactly as the issuer wrote it (null where it wrote nothing). */
export interface WarningText {
  readonly language: string;
  readonly event: string | null;
  readonly headline: string | null;
  readonly description: string | null;
  readonly instruction: string | null;
  readonly senderName: string | null;
  readonly web: string | null;
  readonly contact: string | null;
  /** CAP parameters as name and value pairs in document order. */
  readonly parameters: readonly (readonly [string, string])[];
}

export interface WarningCell {
  readonly kind: AreaKind;
  readonly id: number;
  readonly altitudeFt: number | null;
  readonly ceilingFt: number | null;
}

/** A warning message as one payload states it; language independent apart from `texts`. Times in epoch ms. */
export interface WarningItem {
  readonly messageId: string;
  readonly msgType: string | null;
  readonly status: string | null;
  readonly scope: string | null;
  readonly sender: string | null;
  readonly sentAt: number | null;
  readonly effectiveAt: number | null;
  readonly onsetAt: number | null;
  readonly startAt: number | null;
  readonly expiresAt: number | null;
  readonly categories: readonly string[] | null;
  readonly eventCode: string | null;
  readonly eventGroups: readonly string[] | null;
  readonly severity: string | null;
  readonly urgency: string | null;
  readonly certainty: string | null;
  readonly responseType: string | null;
  readonly referenceIds: readonly string[];
  /** GeoJSON geometry text as the source gives it (LHP only). */
  readonly geometry: string | null;
  /** LHP: the collection's own `updated` time, which changes every few minutes and is not part of the variant. */
  readonly sourceUpdatedAt?: number | null;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly cells: readonly WarningCell[];
  readonly texts: readonly WarningText[];
}

export interface FeedSpec {
  readonly feed: Feed;
  /** The `source` row the versions are written under (a fold source for the two DWD languages). */
  readonly versionSource: string;
  readonly display: Display;
  readonly licence: string;
  readonly attribution: string;
  readonly police: boolean;
}

/** DWD asks for this wording beside its information, the English text included. */
const DWD_LINE = "Quelle: Deutscher Wetterdienst";
const NINA_LINE =
  "Quelle: Warn-App NINA, Bundesamt für Bevölkerungsschutz und Katastrophenhilfe (BBK)";
const NINA_LICENCE = "LicenseRef-amtliche-Warnmeldung-UrhG-5-2";
const LHP_LINE = "Datenquelle: www.hochwasserzentralen.de";

export const DWD_FOLD_SOURCE = "dwd-cap-warnings";

/**
 * Display class, licence and attribution by feed, from the source table of docs/signals.md section 3. The
 * attribution is the line shown beside every text of the source, in every language.
 */
export const FEEDS: Readonly<Record<Feed, FeedSpec>> = {
  dwd_cap: {
    feed: "dwd_cap",
    versionSource: DWD_FOLD_SOURCE,
    display: "show",
    licence: "CC-BY-4.0",
    attribution: DWD_LINE,
    police: false,
  },
  nina_mowas: {
    feed: "nina_mowas",
    versionSource: "nina-mowas-map",
    display: "show",
    licence: NINA_LICENCE,
    attribution: NINA_LINE,
    police: false,
  },
  nina_police: {
    feed: "nina_police",
    versionSource: "nina-police-map",
    display: "facts_link",
    licence: NINA_LICENCE,
    attribution: NINA_LINE,
    police: true,
  },
  lhp_alert: {
    feed: "lhp_alert",
    versionSource: "lhp-flood-alerts",
    display: "show",
    licence: "CC-BY-4.0",
    attribution: LHP_LINE,
    police: false,
  },
};

/** The recorded sources this package reads, with the feed and the payload format of each. */
export const RECORDED_FEEDS: Readonly<
  Record<
    string,
    {
      readonly feed: Feed;
      readonly format: "cap_zip" | "nina_map" | "lhp_geojson";
      readonly capLanguage?: string;
      /** The source whose fields a version takes when a feed has several (German for DWD). */
      readonly reference?: boolean;
    }
  >
> = {
  "dwd-cap-warnings-de": {
    feed: "dwd_cap",
    format: "cap_zip",
    capLanguage: "DEU",
    reference: true,
  },
  "dwd-cap-warnings-en": { feed: "dwd_cap", format: "cap_zip", capLanguage: "ENG" },
  "nina-mowas-map": { feed: "nina_mowas", format: "nina_map", reference: true },
  "nina-police-map": { feed: "nina_police", format: "nina_map", reference: true },
  "lhp-flood-alerts": { feed: "lhp_alert", format: "lhp_geojson", reference: true },
};

/** How long a police text is kept at most (docs/signals.md section 13: police raw text 30 days at most). */
export const POLICE_TEXT_DAYS = 30;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

export const digest16 = (value: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex")
    .slice(0, 16);

/** The hash of everything a payload states about a version except its texts. */
export function itemVariant(item: WarningItem): string {
  const { texts: _texts, sourceUpdatedAt: _updated, ...rest } = item;
  return digest16({
    ...rest,
    cells: [...item.cells].sort((a, b) => a.kind.localeCompare(b.kind) || a.id - b.id),
  });
}

export const textVariant = (text: WarningText): string => digest16(text);

const NAMESPACE = Buffer.from("6d1f3f0e9c2a4b7e8f1d2c3b4a596877", "hex");

/** A UUIDv5 (RFC 9562) of `name` in this package's namespace, so a repeated write is the same row. */
export function uuidv5(name: string): string {
  const hash = createHash("sha1").update(NAMESPACE).update(name, "utf8").digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const versionIdOf = (feed: Feed, messageId: string, variant: string): string =>
  uuidv5(`${feed}|${messageId}|${variant}`);

/** The kind of a DWD warn cell by its id, as migration 0099 checks it; null for an id no layer uses. */
export function cellKind(id: number): AreaKind | null {
  if (!Number.isInteger(id) || id < 100_000_000 || id > 999_999_999) return null;
  const head = Math.floor(id / 100_000_000);
  if (head === 7 || head === 8) return "municipality";
  if (head === 1) return "county";
  if (head === 9) return id % 1_000_000 === 0 ? "land" : "county";
  if (head === 5) return "coast";
  if (head === 2) return "lake";
  return null;
}

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

/** Epoch ms of a time that states its offset; null for a missing value or one without an offset (never guessed). */
export function timeWithOffset(value: unknown): number | null {
  if (typeof value !== "string" || !ISO_WITH_OFFSET.test(value)) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

/**
 * A fresh copy of a string, so a kept value never pins the whole payload it was sliced from. UTF-16 code units are
 * copied one for one, so the copy equals the original even where it holds a lone surrogate.
 */
export const own = (value: string): string => Buffer.from(value, "utf16le").toString("utf16le");

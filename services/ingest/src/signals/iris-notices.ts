import { createHash, createHmac } from "node:crypto";
import { sameTrack } from "@gerlines/schema/platform";
import type { IrisEvent, IrisMessage, IrisStop } from "../db-apis/iris.ts";
import {
  IRIS_EVA_ALIASES,
  IrisPlans,
  type IrisStopKey,
  ownString,
  parseIrisStopId,
} from "../realtime/iris.ts";
import { isNeutral, lookupCause, NEUTRAL_CAUSE } from "./causes.ts";

export const NOTICE_PRODUCER = "signals.iris-notices@1";

export type NoticeKind =
  | "neutral"
  | "delay_cause"
  | "quality"
  | "him"
  | "free"
  | "ibis"
  | "other_message"
  | "platform_change"
  | "path_change"
  | "cancelled"
  | "added"
  | "planned_cancelled";

const KIND_OF_TYPE: Readonly<Record<string, NoticeKind>> = {
  d: "delay_cause",
  q: "quality",
  h: "him",
  f: "free",
  i: "ibis",
};

export type Side = "arrival" | "departure";

/** One distinct notice at one stop, as `train_notice` stores it. Times are epoch milliseconds. */
export interface NoticeRow {
  readonly serviceDate: string;
  readonly stopKey: string;
  readonly noticeKey: string;
  readonly kind: NoticeKind;
  readonly stationEva: number;
  readonly eva: number;
  readonly trainCategory: string | null;
  readonly trainNumber: string | null;
  readonly trainLine: string | null;
  readonly trainFilter: string | null;
  readonly scheduledAt: number | null;
  readonly code: number | null;
  readonly category: string | null;
  readonly priority: number | null;
  readonly validFrom: number | null;
  readonly validTo: number | null;
  readonly issuedAt: number | null;
  readonly causeCode: string | null;
  readonly detail: Readonly<Record<string, string | null>>;
  readonly firstObservedAt: number;
  readonly lastObservedAt: number;
  readonly deletedAt: number | null;
  readonly withdrawnAt: number | null;
  /** For the one `free` row of a stop: the most distinct free messages without a cause one run saw there. */
  readonly messageCount: number | null;
  /**
   * For a message notice that is not neutral, the keyed hash of its id: the writer stores the row under it when
   * the database already holds the message at this stop under its hash.
   */
  readonly hashedKey: string | null;
  /** Version of a message's code, category and validity ('' for other kinds); a new version closes the old. */
  readonly variant: string;
  readonly supersededAt: number | null;
  readonly firstRawObjectId: string;
}

interface Attributes {
  causeCode: string | null;
  code: number | null;
  category: string | null;
  priority: number | null;
  validFrom: number | null;
  validTo: number | null;
  issuedAt: number | null;
  detail: Record<string, string | null>;
}

interface Entry {
  readonly key: IrisStopKey;
  readonly stopKey: string;
  /** The notice's identity in the book: a message's keyed hash (its id without a key), else the change key. */
  readonly noticeKey: string;
  /** A message's own id, null for changes and the free count. */
  readonly messageId: string | null;
  readonly variant: string;
  readonly kind: NoticeKind;
  readonly side: Side | null;
  readonly stationEva: number;
  readonly eva: number;
  attributes: Attributes;
  first: number;
  last: number;
  deleted: number | null;
  withdrawn: number | null;
  superseded: number | null;
  /** Distinct free message ids of the stop, for its one count row. */
  freeIds?: Set<string>;
  firstRawObjectId: string;
}

export interface RawCounts {
  readonly messageIdsByType: Readonly<Record<string, number>>;
  readonly stopMessages: number;
  readonly platformEvents: number;
  readonly pathEvents: number;
  readonly nonEmptyPathEvents: number;
  readonly cancelledEvents: number;
  readonly addedEvents: number;
  readonly plannedCancelledEvents: number;
}

/** A stored current notice of the hours before a run, so the run can close it when its stop no longer holds it. */
export interface SeedRow {
  readonly serviceDate: string;
  readonly stopKey: string;
  readonly kind: string;
  readonly noticeKey: string;
  readonly variant: string;
  readonly lastObservedAt: number;
}

/** A stored notice under its new key, after a message at a stop turned neutral. */
export interface Rewrite {
  readonly serviceDate: string;
  readonly stopKey: string;
  readonly plainKey: string;
  readonly hashedKey: string;
}

/** A stop and keyed hash at which the run saw a message in the neutral class. */
export interface NeutralKey {
  readonly serviceDate: string;
  readonly stopKey: string;
  readonly hashedKey: string;
}

/** A stored notice an answer of this run closed: withdrawn, or superseded by a new version. */
export interface Closure {
  readonly serviceDate: string;
  readonly stopKey: string;
  readonly noticeKey: string;
  readonly variant: string;
  readonly how: "withdrawn" | "superseded";
  readonly at: number;
}

/** What one answer held, before any plan comparison: the counts `signal_payload` keeps. */
export interface AnswerCounts {
  readonly stops: number;
  readonly messages: number;
  readonly platforms: number;
  readonly paths: number;
  readonly cancelled: number;
  readonly added: number;
  readonly plannedCancelled: number;
}

const toMs = (iso: string | null): number | null => (iso === null ? null : Date.parse(iso));

const pathHash = (path: readonly string[]): string =>
  createHash("sha256").update(path.join("|")).digest("hex").slice(0, 16);

const SIDES: readonly (readonly [Side, (stop: IrisStop) => IrisEvent | null])[] = [
  ["arrival", (stop) => stop.arrival],
  ["departure", (stop) => stop.departure],
];

/** Strings kept beyond one answer are copied out of it (`ownString`: a kept slice holds the whole answer). */
const own = ownString;

function ownMessage(message: IrisMessage): IrisMessage {
  return {
    ...message,
    id: own(message.id),
    category: message.category === null ? null : own(message.category),
  };
}

function ownEvent(event: IrisEvent | null): IrisEvent | null {
  return event && { ...event, messages: event.messages.map(ownMessage) };
}

/** The strings of a stop that books keep, copied out of the answer. */
function ownStop(stop: IrisStop): IrisStop {
  return {
    ...stop,
    id: own(stop.id),
    messages: stop.messages.map(ownMessage),
    arrival: ownEvent(stop.arrival),
    departure: ownEvent(stop.departure),
  };
}

/** Messages of a stop and its two events, each id once; a copy marked deleted marks the message deleted. */
function stopMessages(stop: IrisStop): { message: IrisMessage; deleted: boolean }[] {
  const byId = new Map<string, { message: IrisMessage; deleted: boolean }>();
  for (const message of [
    ...stop.messages,
    ...(stop.arrival?.messages ?? []),
    ...(stop.departure?.messages ?? []),
  ]) {
    const known = byId.get(message.id);
    byId.set(message.id, {
      message: known?.message ?? message,
      deleted: (known?.deleted ?? false) || message.deleted,
    });
  }
  return [...byId.values()];
}

/**
 * The cause of a message and whether its source value is in the map at all. A HIM category or a delay or quality
 * code the map does not hold is a cause not known to involve no person, so it takes the neutral class (rule 1, deny
 * by default): the notice is stored as kind neutral under the keyed hash with its fields nulled.
 * A code the map sends to the neutral class makes any message neutral, a HIM message too, and so does a HIM category
 * outside those the map holds as a cause that involves no person, on a message of any type: the notice views, the
 * API and the guard of the database judge a stored row so, whatever its kind.
 */
export function messageCause(message: IrisMessage): { causeCode: string | null; mapped: boolean } {
  if (message.code !== null) {
    const byCode = lookupCause("iris_code", message.code);
    if (byCode.mapped && isNeutral(byCode.causeCode))
      return { causeCode: NEUTRAL_CAUSE, mapped: true };
  }
  if (message.category !== null) {
    const found = lookupCause("iris_him_category", message.category);
    if (!found.mapped || found.causeCode === null || isNeutral(found.causeCode))
      return { causeCode: NEUTRAL_CAUSE, mapped: found.mapped };
    if (message.type === "h") return { causeCode: found.causeCode, mapped: true };
  } else if (message.type === "h") return { causeCode: null, mapped: true };
  if (message.code === null) return { causeCode: null, mapped: true };
  const found = lookupCause("iris_code", message.code);
  if (found.mapped) return { causeCode: found.causeCode, mapped: true };
  return { causeCode: CAUSE_TYPES.has(message.type ?? "") ? NEUTRAL_CAUSE : null, mapped: false };
}

/** Message types whose codes or categories are cause vocabularies; a value missing from their map is counted. */
const CAUSE_TYPES: ReadonlySet<string> = new Set(["d", "q", "h"]);

function messageAttributes(message: IrisMessage, kind: NoticeKind): Attributes {
  return {
    causeCode: messageCause(message).causeCode,
    code: message.code,
    category: message.category,
    priority: message.priority,
    validFrom: toMs(message.validFrom),
    validTo: toMs(message.validTo),
    issuedAt: toMs(message.timestamp),
    detail: kind === "other_message" ? { type: message.type } : {},
  };
}

/** One stop of one answer while it is folded: who it is and the notice keys it names. */
interface StopFold {
  readonly identity: Pick<Entry, "key" | "stopKey" | "stationEva" | "eva">;
  readonly present: Set<string>;
  readonly observedAt: number;
  readonly rawObjectId: string;
}

const baseId = (stopKey: string, noticeKey: string): string => `${stopKey}|${noticeKey}`;

const HASHED = /^[0-9a-f]{64}$/;

/** Kinds whose notice key is a message id (or, once neutral at the stop, its keyed hash). */
const MESSAGE_KINDS: ReadonlySet<string> = new Set([
  "neutral",
  "delay_cause",
  "quality",
  "him",
  "free",
  "ibis",
  "other_message",
]);

/**
 * The notice key of a stop's one row for free messages that name no cause: IRIS sends no text with them, so a
 * row per message would hold only an id and a time. A free message whose code maps to a cause keeps
 * its own row.
 */
export const FREE_KEY = "free";

const VERSIONED: ReadonlySet<NoticeKind> = new Set([
  "delay_cause",
  "quality",
  "him",
  "ibis",
  "other_message",
]);

/** The version of a message: its code, category and validity; a change of any of them is a new row. */
function variantOf(kind: NoticeKind, attributes: Attributes): string {
  if (!VERSIONED.has(kind)) return "";
  const { code, category, validFrom, validTo } = attributes;
  return createHash("sha256")
    .update(JSON.stringify([code, category, validFrom, validTo]))
    .digest("hex")
    .slice(0, 12);
}

/**
 * The notices of IRIS answers folded in observation order: every distinct message at a stop (delay causes,
 * quality notes, HIM categories with validity, free and other messages, which carry no text), and each
 * platform, path and cancellation change of a stop's arrival or departure. A notice keeps the first and last
 * answer that named it, when the source first marked it deleted, and when an answer that named its stop no
 * longer held it. Plan answers only feed the planned book (train label, planned time, platform and path),
 * which the rows read when they are taken, so a later plan never depends on the order answers arrived in.
 */
/**
 * The key of the keyed hash that replaces the message id of a notice whose cause is the neutral class, so a stored
 * row cannot be followed back to the message and its code. From `SIGNALS_NOTICE_KEY`.
 */
export const NEUTRAL_KEY_MIN_LENGTH = 32;

export function neutralKey(value: string | undefined): Buffer | null {
  const text = value?.trim() ?? "";
  if (text.length < NEUTRAL_KEY_MIN_LENGTH) return null;
  return Buffer.from(text, "utf8");
}

const FINGERPRINT_LABEL = "gerlines signals notice key fingerprint v1";

/** What a database stores to recognise the key without holding it: an HMAC of a fixed label. */
export const keyFingerprint = (key: Buffer): string =>
  createHmac("sha256", key).update(FINGERPRINT_LABEL).digest("hex");

export class NoticeBook {
  readonly plans = new IrisPlans();
  private readonly neutralKey: Buffer | null;
  private readonly neutralNotWritten = new Set<string>();
  private readonly entries = new Map<string, Entry>();
  /** Per stop and notice key, the entry of its current version. */
  private readonly current = new Map<string, string>();
  private readonly seeds = new Map<string, SeedRow & { readonly message: boolean }>();
  private readonly closed: (SeedRow & {
    readonly how: "withdrawn" | "superseded";
    readonly at: number;
  })[] = [];
  /** Messages (stop and keyed hash) that were neutral at the stop, in this run or a stored one. */
  private readonly neutralized = new Set<string>();
  /** The plain ids known for each message (stop and keyed hash), to rewrite stored rows when it turns neutral. */
  private readonly plainIds = new Map<
    string,
    { serviceDate: string; stopKey: string; ids: Set<string> }
  >();
  private readonly active = new Map<string, Set<string>>();
  private readonly plannedPaths = new Map<string, string>();
  private readonly lines = new Map<string, string>();
  private readonly unmappedIds = new Map<string, Set<string>>();
  private readonly idsByType = new Map<string, Set<string>>();

  /**
   * `key` hashes the message ids of neutral notices; without one such notices are not kept at all (and counted),
   * since storing the message id would lead back to the code.
   */
  constructor(options: { readonly neutralKey: Buffer | null }) {
    this.neutralKey = options.neutralKey;
  }

  /**
   * Takes stored current notices of the hours before this run as the state its first answers continue: a stop
   * named again without one of them closes it, as if the earlier run had gone on.
   */
  seed(rows: readonly SeedRow[]): void {
    for (const row of rows) {
      const message = MESSAGE_KINDS.has(row.kind) && row.noticeKey !== FREE_KEY;
      let identity = row.noticeKey;
      if (message && HASHED.test(row.noticeKey))
        this.neutralized.add(baseId(row.stopKey, identity));
      else if (message) {
        identity = this.hashOf(row.noticeKey) ?? row.noticeKey;
        this.notePlain(row.serviceDate, row.stopKey, identity, row.noticeKey);
      }
      const base = baseId(row.stopKey, identity);
      const id = `${base}|${row.variant}`;
      if (this.entries.has(id) || this.current.has(base)) continue;
      this.seeds.set(id, { ...row, message });
      this.current.set(base, id);
      const active = this.active.get(row.stopKey) ?? new Set<string>();
      active.add(base);
      this.active.set(row.stopKey, active);
    }
  }

  /**
   * Stored notices this run closed, under the key they have once this run's rewrites are applied: the keyed hash
   * for a message that is neutral at the stop.
   */
  closures(): Closure[] {
    return this.closed.map(({ serviceDate, stopKey, noticeKey, variant, how, at }) => {
      const hashed = HASHED.test(noticeKey) ? noticeKey : this.hashOf(noticeKey);
      const neutral = hashed !== null && this.neutralized.has(baseId(stopKey, hashed));
      return { serviceDate, stopKey, noticeKey: neutral ? hashed : noticeKey, variant, how, at };
    });
  }

  /**
   * Stored rows of messages that turned neutral at their stop in this run, from their plain id to the keyed hash:
   * once a message is neutral at a stop, no row of it there carries its plain id.
   */
  rewrites(): Rewrite[] {
    return [...this.plainIds].flatMap(([base, known]) => {
      if (!this.neutralized.has(base)) return [];
      const hashedKey = base.slice(known.stopKey.length + 1);
      return [...known.ids].map((plainKey) => ({
        serviceDate: known.serviceDate,
        stopKey: known.stopKey,
        plainKey,
        hashedKey,
      }));
    });
  }

  /** Every stop and keyed hash at which this run saw a message in the neutral class. */
  neutralKeys(): NeutralKey[] {
    return [...this.entries.values()].flatMap((entry) =>
      entry.kind === "neutral"
        ? [{ serviceDate: entry.key.startDate, stopKey: entry.stopKey, hashedKey: entry.noticeKey }]
        : [],
    );
  }

  /** Distinct neutral messages left out because no key was given. */
  get neutralSkipped(): number {
    return this.neutralNotWritten.size;
  }

  /** Folds one answer. `stationEva` is the station it was asked for; `observedAt` epoch ms. */
  add(
    endpoint: "plan" | "fchg" | "rchg",
    answerStops: readonly IrisStop[],
    stationEva: number,
    observedAt: number,
    rawObjectId: string,
  ): AnswerCounts {
    const stops = answerStops.map(ownStop);
    this.plans.add(stops, observedAt);
    const counts = {
      stops: stops.length,
      messages: 0,
      platforms: 0,
      paths: 0,
      cancelled: 0,
      added: 0,
      plannedCancelled: 0,
    };
    const station = IRIS_EVA_ALIASES.get(stationEva) ?? stationEva;
    for (const stop of stops) {
      this.notePlanned(stop);
      const key = parseIrisStopId(stop.id);
      if (endpoint === "plan" || !key || stop.eva === null) continue;
      const fold: StopFold = {
        identity: { key, stopKey: stop.id, stationEva: station, eva: stop.eva },
        present: new Set(),
        observedAt,
        rawObjectId,
      };
      counts.messages += this.addMessages(stop, fold);
      for (const [side, eventOf] of SIDES) {
        const event = eventOf(stop);
        if (event) this.addChanges(event, side, fold, counts);
      }
      this.settle(stop.id, fold.present, observedAt);
    }
    return counts;
  }

  /** Source values of cause vocabularies the map does not hold, with the number of distinct messages. */
  unmapped(): Record<string, number> {
    return Object.fromEntries(
      [...this.unmappedIds].map(([value, ids]) => [value, ids.size] as const).sort(),
    );
  }

  get size(): number {
    return this.entries.size;
  }

  /**
   * Counts as the answers hold them, before any plan comparison: distinct message ids by IRIS type, and
   * the arrivals and departures that carried a changed platform, a changed path (and a non-empty one) or a
   * cancellation at least once.
   */
  rawCounts(): RawCounts {
    const events = (kind: NoticeKind, keep: (entry: Entry) => boolean = () => true) =>
      new Set(
        [...this.entries.values()]
          .filter((entry) => entry.kind === kind && keep(entry))
          .map((entry) => `${entry.stopKey}|${entry.side}`),
      ).size;
    return {
      messageIdsByType: Object.fromEntries(
        [...this.idsByType].map(([type, ids]) => [type, ids.size] as const).sort(),
      ),
      stopMessages: [...this.entries.values()]
        .filter((entry) => entry.side === null)
        .reduce((sum, entry) => sum + (entry.freeIds?.size ?? 1), 0),
      platformEvents: events("platform_change"),
      pathEvents: events("path_change"),
      nonEmptyPathEvents: events("path_change", (entry) => entry.attributes.detail.path !== ""),
      cancelledEvents: events("cancelled"),
      addedEvents: events("added"),
      plannedCancelledEvents: events("planned_cancelled"),
    };
  }

  /**
   * Every notice as a row, with the train label, line and planned time known at the end of the fold. A
   * platform or path the planned book names for that event is no change and gives no row. A notice whose
   * cause is the neutral class is stored under a keyed hash of its message id, as kind `neutral`, without code,
   * category, priority, validity, issue time or detail.
   */
  *rows(): Generator<NoticeRow> {
    for (const entry of this.entries.values()) {
      const row = this.rowOf(entry);
      if (row) yield row;
    }
  }

  private addMessages(stop: IrisStop, fold: StopFold): number {
    const messages = stopMessages(stop);
    for (const { message, deleted } of messages) {
      this.noteId(message);
      const kind = KIND_OF_TYPE[message.type ?? ""] ?? "other_message";
      const attributes = messageAttributes(message, kind);
      let entry: Entry;
      const hashed = this.hashOf(message.id);
      const neutral = isNeutral(attributes.causeCode);
      if (neutral && hashed === null) {
        this.neutralNotWritten.add(message.id);
        continue;
      }
      if (kind === "free" && attributes.causeCode === null) {
        const count = this.touch(fold, FREE_KEY, "free", null, EMPTY);
        count.freeIds ??= new Set<string>();
        count.freeIds.add(message.id);
        continue;
      }
      const identity = hashed ?? message.id;
      this.notePlain(fold.identity.key.startDate, stop.id, identity, message.id);
      if (neutral) {
        this.neutralized.add(baseId(stop.id, identity));
        entry = this.touch(
          fold,
          identity,
          "neutral",
          null,
          {
            ...EMPTY,
            causeCode: attributes.causeCode,
          },
          message.id,
        );
      } else entry = this.touch(fold, identity, kind, null, attributes, message.id);
      if (deleted && entry.deleted === null) entry.deleted = fold.observedAt;
    }
    return messages.length;
  }

  private addChanges(
    event: IrisEvent,
    side: Side,
    fold: StopFold,
    counts: {
      platforms: number;
      paths: number;
      cancelled: number;
      added: number;
      plannedCancelled: number;
    },
  ): void {
    if (event.changedPlatform !== null) {
      counts.platforms += 1;
      this.touch(fold, `platform:${side}:${event.changedPlatform}`, "platform_change", side, {
        ...EMPTY,
        detail: { platform: own(event.changedPlatform) },
      });
    }
    const cancelledEvent =
      event.changedStatus === "cancelled" || event.plannedStatus === "cancelled";
    if (event.changedPath !== null && !(event.changedPath.length === 0 && cancelledEvent)) {
      counts.paths += 1;
      this.touch(fold, `path:${side}:${pathHash(event.changedPath)}`, "path_change", side, {
        ...EMPTY,
        detail: { path: own(event.changedPath.join("|")) },
      });
    }
    if (event.changedStatus === "cancelled") {
      counts.cancelled += 1;
      this.touch(fold, `cancelled:${side}`, "cancelled", side, {
        ...EMPTY,
        issuedAt: toMs(event.cancellationTime),
      });
    }
    if (event.changedStatus === "added" || event.plannedStatus === "added") {
      counts.added += 1;
      this.touch(fold, `added:${side}`, "added", side, EMPTY);
    }
    if (event.plannedStatus === "cancelled") {
      counts.plannedCancelled += 1;
      this.touch(fold, `planned_cancelled:${side}`, "planned_cancelled", side, EMPTY);
    }
  }

  /** The planned event a notice belongs to: its side, or for a message the departure, else the arrival. */
  private plannedEvent(entry: Entry) {
    const planned = this.plans.get(entry.stopKey);
    if (entry.side === "arrival") return planned?.arrival ?? null;
    if (entry.side === "departure") return planned?.departure ?? null;
    return planned?.departure ?? planned?.arrival ?? null;
  }

  /** The detail of a notice; for a change, against the planned book, or null when the plan says the same. */
  private detailOf(entry: Entry): Record<string, string | null> | null {
    const detail: Record<string, string | null> = { ...entry.attributes.detail };
    if (entry.side === null) return detail;
    detail.side = entry.side;
    if (entry.kind === "platform_change") {
      const planned = this.plannedEvent(entry)?.platform ?? null;
      if (sameTrack(planned, detail.platform ?? null)) return null;
      detail.planned = planned;
    }
    if (entry.kind === "path_change") {
      const planned = this.plannedPaths.get(`${entry.stopKey}|${entry.side}`) ?? null;
      if (planned === detail.path) return null;
      detail.planned = planned;
    }
    return detail;
  }

  private rowOf(entry: Entry): NoticeRow | null {
    const detail = this.detailOf(entry);
    if (detail === null) return null;
    const cause = entry.attributes.causeCode;
    const label = this.plans.labelOf(entry.key.tripId);
    const scheduled = this.plannedEvent(entry)?.time ?? null;
    return {
      serviceDate: entry.key.startDate,
      stopKey: entry.stopKey,
      noticeKey: this.outputKey(entry),
      kind: entry.kind,
      stationEva: entry.stationEva,
      eva: entry.eva,
      trainCategory: label?.category ?? null,
      trainNumber: label?.number ?? null,
      trainLine: this.lines.get(entry.stopKey) ?? null,
      trainFilter: label?.filter ?? null,
      scheduledAt: scheduled === null ? null : scheduled * 1000,
      code: entry.attributes.code,
      category: entry.attributes.category,
      priority: entry.attributes.priority,
      validFrom: entry.attributes.validFrom,
      validTo: entry.attributes.validTo,
      issuedAt: entry.attributes.issuedAt,
      causeCode: cause,
      detail,
      firstObservedAt: entry.first,
      lastObservedAt: entry.last,
      deletedAt: entry.deleted,
      withdrawnAt: entry.withdrawn,
      messageCount: entry.freeIds?.size ?? null,
      hashedKey:
        entry.messageId !== null && entry.kind !== "neutral" && HASHED.test(entry.noticeKey)
          ? entry.noticeKey
          : null,
      variant: entry.variant,
      supersededAt: entry.superseded,
      firstRawObjectId: entry.firstRawObjectId,
    };
  }

  /** A message's keyed hash, null without a key. */
  private hashOf(messageId: string): string | null {
    return this.neutralKey === null
      ? null
      : createHmac("sha256", this.neutralKey).update(messageId).digest("hex");
  }

  /** The stored key of a row: a message's plain id until it is neutral at the stop, its keyed hash from then on. */
  private outputKey(entry: Entry): string {
    if (entry.messageId === null || entry.kind === "neutral") return entry.noticeKey;
    return this.neutralized.has(baseId(entry.stopKey, entry.noticeKey))
      ? entry.noticeKey
      : entry.messageId;
  }

  private notePlain(serviceDate: string, stopKey: string, identity: string, plain: string): void {
    if (identity === plain) return;
    const base = baseId(stopKey, identity);
    const known = this.plainIds.get(base) ?? { serviceDate, stopKey, ids: new Set<string>() };
    known.ids.add(plain);
    this.plainIds.set(base, known);
  }

  private noteId(message: IrisMessage): void {
    const type = message.type ?? "";
    const ids = this.idsByType.get(type) ?? new Set<string>();
    ids.add(message.id);
    this.idsByType.set(type, ids);
    if (!CAUSE_TYPES.has(type) || messageCause(message).mapped) return;
    const categoryUnknown =
      message.category !== null && !lookupCause("iris_him_category", message.category).mapped;
    const value =
      type === "h" || categoryUnknown
        ? `iris_him_category:${message.category}`
        : `iris_code:${type}:${message.code}`;
    const unmapped = this.unmappedIds.get(value) ?? new Set<string>();
    unmapped.add(message.id);
    this.unmappedIds.set(value, unmapped);
  }

  private notePlanned(stop: IrisStop): void {
    for (const [side, eventOf] of SIDES) {
      const event = eventOf(stop);
      if (event?.plannedPath)
        this.plannedPaths.set(`${stop.id}|${side}`, own(event.plannedPath.join("|")));
      if (event?.line) this.lines.set(stop.id, own(event.line));
    }
  }

  /**
   * Records one sighting of a notice. A message whose code, category or validity differ from its current version
   * starts a new version, and the old one is closed at this sighting (`superseded`).
   */
  private touch(
    fold: StopFold,
    noticeKey: string,
    kind: NoticeKind,
    side: Side | null,
    attributes: Attributes,
    messageId: string | null = null,
  ): Entry {
    const base = baseId(fold.identity.stopKey, noticeKey);
    fold.present.add(base);
    const variant = variantOf(kind, attributes);
    const id = `${base}|${variant}`;
    const currentId = this.current.get(base);
    if (currentId !== undefined && currentId !== id)
      this.close(currentId, "superseded", fold.observedAt);
    this.current.set(base, id);
    this.seeds.delete(id);
    const known = this.entries.get(id);
    if (known) {
      known.attributes = attributes;
      known.last = Math.max(known.last, fold.observedAt);
      known.withdrawn = null;
      known.superseded = null;
      return known;
    }
    const entry: Entry = {
      ...fold.identity,
      noticeKey,
      messageId,
      variant,
      kind,
      side,
      attributes,
      first: fold.observedAt,
      last: fold.observedAt,
      deleted: null,
      withdrawn: null,
      superseded: null,
      firstRawObjectId: fold.rawObjectId,
    };
    this.entries.set(id, entry);
    return entry;
  }

  /** Closes the version `id` as withdrawn or superseded at `at`, once. */
  private close(id: string, how: "withdrawn" | "superseded", at: number): void {
    const entry = this.entries.get(id);
    if (entry && entry.withdrawn === null && entry.superseded === null) entry[how] = at;
    const seed = this.seeds.get(id);
    if (!entry && seed && at > seed.lastObservedAt) {
      this.closed.push({ ...seed, how, at });
      this.seeds.delete(id);
    }
  }

  /** Notices the stop held at its previous answer and no longer holds are withdrawn at this one. */
  private settle(stopKey: string, present: Set<string>, observedAt: number): void {
    for (const base of this.active.get(stopKey) ?? []) {
      if (present.has(base)) continue;
      const id = this.current.get(base);
      if (id !== undefined) this.close(id, "withdrawn", observedAt);
    }
    this.active.set(stopKey, present);
  }
}

const EMPTY: Attributes = {
  causeCode: null,
  code: null,
  category: null,
  priority: null,
  validFrom: null,
  validTo: null,
  issuedAt: null,
  detail: {},
};

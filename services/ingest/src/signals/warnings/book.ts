import {
  FEEDS,
  type Feed,
  itemVariant,
  POLICE_TEXT_DAYS,
  RECORDED_FEEDS,
  textVariant,
  versionIdOf,
  type WarningItem,
  WarningPayloadError,
  type WarningText,
} from "./model.ts";

const DAY_MS = 86_400_000;

/**
 * A snapshot is not believed at once when it drops more than half of the messages its source carried (and that
 * source carried at least five), without an update or cancel that references them and before their expiry. In
 * the first recorded window no snapshot dropped more than one message that way (1 of 34, 3 %), while an empty or
 * cut archive drops all of them. A real mass ending of warnings without updates is believed once the next fetch of
 * the same source confirms it: a not-modified or unchanged answer, or a stored snapshot that carries none of the
 * messages the refused one dropped (new messages beside them do not count against it). A next snapshot that carries
 * one of the dropped messages again supersedes the refusal, which stays a payload error.
 */
export const IMPLAUSIBLE_SHARE = 0.5;
export const IMPLAUSIBLE_MIN_OPEN = 5;

/**
 * A source of a feed carried by two sources (the German and the English DWD feed) no longer holds a message open
 * for the other once the other has gone on without it for this long: when the payload of the other source before
 * its present one is this much later than the source's own last payload. Judged on the payload before, so a gap in
 * which the recorder stored neither feed never counts. Measured from 2026-11-12 19:01 to 2026-11-14 21:41 (578
 * payloads of the two feeds): one feed followed the other within 872 s at most, apart from one gap of 4.4 hours
 * in which the recorder stored neither.
 */
export const STALE_SOURCE_MS = 3_600_000;

export type ClosedReason = "cancelled" | "updated" | "changed" | "expired" | "vanished";

/** Earlier wins; on the same instant the more specific reason wins. */
export const CLOSED_REASON_ORDER: readonly ClosedReason[] = [
  "cancelled",
  "updated",
  "changed",
  "expired",
  "vanished",
];

export interface VersionRow {
  readonly id: string;
  readonly feed: Feed;
  readonly sourceId: string;
  readonly variant: string;
  readonly item: WarningItem;
  knownAt: number;
  lastSeenAt: number;
  firstRawObjectId: string;
  sourceUpdatedAt: number | null;
}

export interface TextRow {
  readonly versionId: string;
  readonly textVariant: string;
  readonly sourceId: string;
  readonly text: WarningText;
  readonly police: boolean;
  readonly expiresAt: number | null;
  knownAt: number;
  lastSeenAt: number;
  firstRawObjectId: string;
}

export interface AreaRow {
  readonly versionId: string;
  readonly kind: string;
  readonly id: number;
  readonly altitudeFt: number | null;
  readonly ceilingFt: number | null;
}

export interface Closure {
  readonly versionId: string;
  readonly at: number;
  readonly reason: ClosedReason;
  readonly by: string | null;
}

export interface TextClosure {
  readonly versionId: string;
  readonly language: string;
  readonly textVariant: string;
  readonly at: number;
}

/** A time a version had left every source that carried it and then came back. */
export interface Gap {
  readonly versionId: string;
  readonly closedAt: number;
  readonly reopenedAt: number;
  readonly reason: "expired" | "vanished";
}

interface Sighting {
  readonly sourceId: string;
  readonly feed: Feed;
  readonly at: number;
  readonly rawObjectId: string;
}

interface Current {
  readonly versionId: string;
  readonly variant: string;
  readonly fromReference: boolean;
  readonly item: WarningItem;
}

interface Carried {
  readonly versionId: string;
  readonly variant: string;
  readonly expiresAt: number | null;
  readonly texts: ReadonlyMap<string, string>;
}

interface Absence {
  readonly versionId: string;
  readonly since: number;
  readonly reason: "expired" | "vanished";
}

interface Rejected {
  readonly items: readonly WarningItem[];
  readonly rawObjectId: string;
  readonly confirmAt: number | null;
  /** The open messages the refused snapshot dropped without update, cancel or expiry. */
  readonly dropped: readonly string[];
}

export interface PayloadCounts {
  readonly items: number;
  /** Messages the source's snapshot before this one did not carry. */
  readonly added: number;
  /** Messages this source no longer carries. */
  readonly dropped: number;
  /** Messages that left every source that carried them with this snapshot. */
  readonly vanished: number;
  /** Messages carried again after they had left. */
  readonly returned: number;
  readonly changed: number;
  /** Items of a second source (English for DWD) whose fields differ from the version of the reference source. */
  readonly mismatched: number;
  readonly cells: number;
  readonly texts: number;
  /** Items that carried no text at all (an LHP feature without a headline). */
  readonly withoutText: number;
  /** Messages another source no longer holds because its last payload is far older than this one (`STALE_SOURCE_MS`). */
  readonly staleReleased: number;
}

/** Refused snapshots of a run, and refusals the next fetch confirmed or superseded. */
export interface Implausible {
  readonly refused: number;
  readonly confirmed: number;
  readonly superseded: number;
}

/** A refused payload the next fetch confirmed: the instant it was believed, and what it changed then. */
export interface Confirmation {
  readonly at: number;
  /** The counts of the refused snapshot, applied at `at`. */
  readonly counts: PayloadCounts;
}

export interface AddOptions {
  /** The next fetch of the source, when it returned this same content without storing it (not modified). */
  readonly confirmAt?: number | null;
}

export class ImplausibleSnapshot extends WarningPayloadError {}

const earlier = (a: Closure, b: Closure): boolean =>
  a.at !== b.at
    ? a.at < b.at
    : a.reason !== b.reason
      ? CLOSED_REASON_ORDER.indexOf(a.reason) < CLOSED_REASON_ORDER.indexOf(b.reason)
      : (a.by ?? "") < (b.by ?? "");

/** The instant after which a police text is deleted: with its warning's expiry, and at most 30 days after it was seen. */
export const policeDeleteAfter = (knownAt: number, expiresAt: number | null): number =>
  Math.min(expiresAt ?? Number.POSITIVE_INFINITY, knownAt + POLICE_TEXT_DAYS * DAY_MS);

const messageKey = (feed: Feed, messageId: string): string => `${feed}|${messageId}`;

/**
 * Folds warning payloads, each a full snapshot of its source, in observation order. A message is one version per
 * variant of its reference source (German for DWD), known from the first payload that carried it; a text is one
 * row per version, language and wording. A message leaves only when every source that carried it has dropped it
 * (both languages for DWD): it is closed there, expired when past its expiry, else vanished; when a later snapshot
 * carries it again the closing becomes a gap and the version is open again. A snapshot that drops more than half of
 * its source's messages without update, cancel or expiry is refused; the next fetch of the source confirms it when
 * it saw the same content or stored a snapshot that carries none of the dropped messages, and supersedes it when it
 * carries one of them again.
 * Payloads before `emitFrom` only set the state the run starts from; rows, closings and gaps come from the others.
 */
export class WarningBook {
  private readonly versions = new Map<string, VersionRow>();
  private readonly texts = new Map<string, TextRow>();
  private readonly areas = new Map<string, AreaRow>();
  private readonly versionClosures = new Map<string, Closure>();
  private readonly textClosureRows = new Map<string, TextClosure>();
  private readonly gapRows = new Map<string, Gap>();
  private readonly carried = new Map<string, Map<string, Carried>>();
  private readonly holders = new Map<string, Set<string>>();
  private readonly absent = new Map<string, Absence>();
  private readonly rejected = new Map<string, Rejected>();
  private readonly touched = new Map<Feed, Set<string>>();
  private readonly current = new Map<string, Current>();
  private readonly lastApplied = new Map<string, number>();
  private readonly confirmedPayloads = new Map<string, Confirmation>();
  private readonly supersededPayloads = new Map<string, number>();
  private mismatches = 0;
  private refused = 0;
  private confirmed = 0;
  private superseded = 0;
  private readonly emitFrom: number;

  constructor(emitFrom = Number.NEGATIVE_INFINITY) {
    this.emitFrom = emitFrom;
  }

  /**
   * Folds one snapshot of `sourceId` observed at `at`. A refusal pending for the source is settled first: when this
   * snapshot carries none of the messages the refused one dropped, the refused snapshot is believed and applied at
   * `at` (new messages here do not count against it); when it carries one of them again, the refusal is superseded
   * and stays a payload error. Then this snapshot is judged against what the source carries now: one that drops too
   * much throws `ImplausibleSnapshot` and changes nothing but the pending refusal, any other is applied.
   */
  add(
    sourceId: string,
    items: readonly WarningItem[],
    at: number,
    rawObjectId: string,
    options: AddOptions = {},
  ): PayloadCounts {
    this.confirmDue(at);
    const feed = feedOf(sourceId);
    const list = unique(items);
    const pending = this.rejected.get(sourceId);
    this.rejected.delete(sourceId);
    if (pending && lacksAll(list, pending.dropped)) this.confirm(sourceId, pending, at);
    else if (pending) this.supersede(pending, at);
    const before = this.carried.get(sourceId) ?? new Map<string, Carried>();
    const dropped = unexplainedDrops(before, list, at);
    if (tooMany(dropped, before.size)) {
      this.rejected.set(sourceId, {
        items: list,
        rawObjectId,
        confirmAt: options.confirmAt ?? null,
        dropped,
      });
      if (at >= this.emitFrom) this.refused += 1;
      throw new ImplausibleSnapshot(
        `implausible snapshot: it drops ${dropped.length} of ${before.size} open messages without update, cancel or expiry; nothing is closed unless the next fetch of ${sourceId} carries none of them`,
      );
    }
    return this.apply({ sourceId, feed, at, rawObjectId }, list, before);
  }

  /** Believes a refused snapshot from `at` on: its content is applied then, and the confirmation is recorded. */
  private confirm(sourceId: string, rejected: Rejected, at: number): void {
    const feed = feedOf(sourceId);
    const before = this.carried.get(sourceId) ?? new Map<string, Carried>();
    const counts = this.apply(
      { sourceId, feed, at, rawObjectId: rejected.rawObjectId },
      rejected.items,
      before,
    );
    if (at < this.emitFrom) return;
    this.confirmed += 1;
    this.confirmedPayloads.set(rejected.rawObjectId, { at, counts });
  }

  private supersede(pending: Rejected, at: number): void {
    if (at < this.emitFrom) return;
    this.superseded += 1;
    this.supersededPayloads.set(pending.rawObjectId, at);
  }

  /**
   * Applies refused snapshots whose source's next fetch, at or before `at`, returned the same content: the drop is
   * believed from that fetch on.
   */
  confirmDue(at: number): void {
    const due = [...this.rejected.entries()]
      .filter(([, rejected]) => rejected.confirmAt !== null && rejected.confirmAt <= at)
      .sort((a, b) => (a[1].confirmAt ?? 0) - (b[1].confirmAt ?? 0));
    for (const [sourceId, rejected] of due) {
      this.rejected.delete(sourceId);
      this.confirm(sourceId, rejected, rejected.confirmAt as number);
    }
  }

  /**
   * Refused payloads that a later fetch confirmed from the run's start on, by raw object id; a payload refused
   * before the start is named too when its confirmation falls inside the run.
   */
  confirmations(): ReadonlyMap<string, Confirmation> {
    return this.confirmedPayloads;
  }

  /**
   * Refused payloads whose source's next fetch, from the run's start on, did not confirm them, by raw object id, with
   * the instant of that fetch; a payload refused before the start is named too when the fetch falls inside the run.
   */
  supersessions(): ReadonlyMap<string, number> {
    return this.supersededPayloads;
  }

  private apply(
    sighting: Sighting,
    list: readonly WarningItem[],
    before: ReadonlyMap<string, Carried>,
  ): PayloadCounts {
    const { feed, at } = sighting;
    const now = new Map<string, Carried>();
    const touched = this.touchedOf(feed);
    const tally = { added: 0, changed: 0, mismatched: 0, returned: 0 };
    for (const item of list) {
      touched.add(item.messageId);
      for (const reference of item.referenceIds) touched.add(reference);
      const variant = itemVariant(item);
      const versionId = this.versionFor(sighting, item, variant, tally);
      const wordings = this.recordTexts(sighting, item, versionId);
      const previous = before.get(item.messageId);
      if (!previous) tally.added += 1;
      if (previous?.versionId === versionId) this.closeReworded(previous, wordings, versionId, at);
      now.set(item.messageId, { versionId, variant, expiresAt: item.expiresAt, texts: wordings });
      if (this.hold(feed, item.messageId, sighting.sourceId, versionId, at)) tally.returned += 1;
    }
    let dropped = 0;
    let vanished = 0;
    for (const [messageId, previous] of before) {
      if (now.has(messageId)) continue;
      dropped += 1;
      touched.add(messageId);
      if (this.release(feed, messageId, sighting.sourceId, previous, at)) vanished += 1;
    }
    const staleReleased = this.releaseStale(sighting, now);
    vanished += staleReleased;
    this.carried.set(sighting.sourceId, now);
    this.lastApplied.set(sighting.sourceId, at);
    if (at >= this.emitFrom) this.mismatches += tally.mismatched;
    return {
      items: list.length,
      added: tally.added,
      dropped,
      vanished,
      returned: tally.returned,
      changed: tally.changed,
      mismatched: tally.mismatched,
      cells: list.reduce((sum, item) => sum + item.cells.length, 0),
      texts: list.reduce((sum, item) => sum + item.texts.length, 0),
      withoutText: list.filter((item) => item.texts.length === 0).length,
      staleReleased,
    };
  }

  /**
   * Stops counting another source of the feed as carrying the messages this snapshot does not carry, when this
   * source's payload before the present one is at least `STALE_SOURCE_MS` later than that source's last payload;
   * a message no source carries any longer is closed at this payload. Returns how many were closed so.
   */
  private releaseStale(sighting: Sighting, now: ReadonlyMap<string, Carried>): number {
    const previous = this.lastApplied.get(sighting.sourceId);
    if (previous === undefined) return 0;
    let released = 0;
    for (const [other, carried] of this.carried) {
      if (other === sighting.sourceId || RECORDED_FEEDS[other]?.feed !== sighting.feed) continue;
      const last = this.lastApplied.get(other);
      if (last === undefined || previous - last < STALE_SOURCE_MS) continue;
      released += this.releaseAllBut(other, carried, sighting, now);
    }
    return released;
  }

  /** Drops what `other` carries and this snapshot does not; returns how many messages no source carries now. */
  private releaseAllBut(
    other: string,
    carried: Map<string, Carried>,
    sighting: Sighting,
    now: ReadonlyMap<string, Carried>,
  ): number {
    let released = 0;
    for (const [messageId, held] of carried) {
      if (now.has(messageId)) continue;
      carried.delete(messageId);
      this.touchedOf(sighting.feed).add(messageId);
      if (this.release(sighting.feed, messageId, other, held, sighting.at)) released += 1;
    }
    return released;
  }

  /** Marks the message carried by the source; true when it comes back after it had left. */
  private hold(
    feed: Feed,
    messageId: string,
    sourceId: string,
    versionId: string,
    at: number,
  ): boolean {
    const key = messageKey(feed, messageId);
    const holders = this.holders.get(key) ?? new Set<string>();
    holders.add(sourceId);
    this.holders.set(key, holders);
    const absence = this.absent.get(key);
    if (!absence) return false;
    this.absent.delete(key);
    if (absence.versionId !== versionId || at < this.emitFrom) return false;
    if (absence.since >= this.emitFrom) {
      const held = this.versionClosures.get(versionId);
      if (held && held.at === absence.since && held.reason === absence.reason) {
        this.versionClosures.delete(versionId);
      }
      this.gapRows.set(`${versionId}|${absence.since}`, {
        versionId,
        closedAt: absence.since,
        reopenedAt: at,
        reason: absence.reason,
      });
    }
    return true;
  }

  /** Marks the message dropped by the source; true when no source carries it any longer. */
  private release(
    feed: Feed,
    messageId: string,
    sourceId: string,
    previous: Carried,
    at: number,
  ): boolean {
    const key = messageKey(feed, messageId);
    const holders = this.holders.get(key);
    holders?.delete(sourceId);
    if (holders && holders.size > 0) return false;
    const reason = previous.expiresAt !== null && previous.expiresAt <= at ? "expired" : "vanished";
    const versionId = this.current.get(key)?.versionId ?? previous.versionId;
    this.absent.set(key, { versionId, since: at, reason });
    this.closeVersion({ versionId, at, reason, by: null });
    return true;
  }

  /**
   * The version an item belongs to. The reference source of a feed (German for DWD, the only source otherwise)
   * decides a message's fields: another variant from it closes the earlier version (changed). An item of another
   * source joins the message's current version, and a difference in its fields is counted, not a new version (the
   * English message only sets the fields while no German one has been read; the German one then replaces it).
   */
  private versionFor(
    sighting: Sighting,
    item: WarningItem,
    variant: string,
    tally: { changed: number; mismatched: number },
  ): string {
    const key = messageKey(sighting.feed, item.messageId);
    const current = this.current.get(key);
    const reference = RECORDED_FEEDS[sighting.sourceId]?.reference === true;
    if (current && !reference) {
      if (current.variant !== variant) tally.mismatched += 1;
      this.recordVersion(sighting, current.item, current.variant, current.versionId);
      return current.versionId;
    }
    const versionId = versionIdOf(sighting.feed, item.messageId, variant);
    this.recordVersion(sighting, item, variant, versionId);
    if (current && current.variant !== variant) {
      if (current.fromReference) tally.changed += 1;
      else tally.mismatched += 1;
      this.closeVersion({
        versionId: current.versionId,
        at: sighting.at,
        reason: "changed",
        by: variant,
      });
    }
    if (!current || current.variant !== variant || reference) {
      this.current.set(key, {
        versionId,
        variant,
        fromReference: reference,
        item: { ...item, texts: [] },
      });
    }
    return versionId;
  }

  /** Items of a second source whose fields differed from the reference version, over the payloads of the run. */
  get languageMismatches(): number {
    return this.mismatches;
  }

  /** Snapshots of the run refused as implausible, and refusals the next fetch confirmed or superseded. */
  get implausible(): Implausible {
    return { refused: this.refused, confirmed: this.confirmed, superseded: this.superseded };
  }

  private touchedOf(feed: Feed): Set<string> {
    const touched = this.touched.get(feed) ?? new Set<string>();
    this.touched.set(feed, touched);
    return touched;
  }

  /** Adds the version or merges this sighting into it; sightings before the run only set state. */
  private recordVersion(
    sighting: Sighting,
    item: WarningItem,
    variant: string,
    versionId: string,
  ): void {
    if (sighting.at < this.emitFrom) return;
    const version = this.versions.get(versionId);
    if (version) {
      if (sighting.at < version.knownAt) {
        version.knownAt = sighting.at;
        version.firstRawObjectId = sighting.rawObjectId;
      }
      if (sighting.at >= version.lastSeenAt) {
        version.lastSeenAt = sighting.at;
        version.sourceUpdatedAt = item.sourceUpdatedAt ?? null;
      }
      return;
    }
    this.versions.set(versionId, {
      id: versionId,
      feed: sighting.feed,
      sourceId: FEEDS[sighting.feed].versionSource,
      variant,
      item: { ...item, texts: [] },
      knownAt: sighting.at,
      lastSeenAt: sighting.at,
      firstRawObjectId: sighting.rawObjectId,
      sourceUpdatedAt: item.sourceUpdatedAt ?? null,
    });
    for (const cell of item.cells) {
      this.areas.set(`${versionId}|${cell.kind}|${cell.id}`, { versionId, ...cell });
    }
  }

  /** Adds or merges the texts of a version; returns the wording of each language. */
  private recordTexts(
    sighting: Sighting,
    item: WarningItem,
    versionId: string,
  ): Map<string, string> {
    const spec = FEEDS[sighting.feed];
    const wordings = new Map<string, string>();
    for (const text of item.texts) {
      const wording = textVariant(text);
      wordings.set(text.language, wording);
      if (sighting.at < this.emitFrom) continue;
      const key = `${versionId}|${text.language}|${wording}`;
      const row = this.texts.get(key);
      if (!row) {
        this.texts.set(key, {
          versionId,
          textVariant: wording,
          sourceId: sighting.sourceId,
          text,
          police: spec.police,
          expiresAt: item.expiresAt,
          knownAt: sighting.at,
          lastSeenAt: sighting.at,
          firstRawObjectId: sighting.rawObjectId,
        });
        continue;
      }
      if (sighting.at < row.knownAt) {
        row.knownAt = sighting.at;
        row.firstRawObjectId = sighting.rawObjectId;
      }
      row.lastSeenAt = Math.max(row.lastSeenAt, sighting.at);
    }
    return wordings;
  }

  private closeReworded(
    previous: Carried,
    wordings: ReadonlyMap<string, string>,
    versionId: string,
    at: number,
  ): void {
    for (const [language, wording] of previous.texts) {
      const current = wordings.get(language);
      if (current !== undefined && current !== wording) {
        this.closeText({ versionId, language, textVariant: wording, at });
      }
    }
  }

  versionRows(): VersionRow[] {
    return [...this.versions.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  textRows(): TextRow[] {
    return [...this.texts.values()];
  }

  areaRows(): AreaRow[] {
    return [...this.areas.values()];
  }

  closures(): Closure[] {
    return [...this.versionClosures.values()];
  }

  textClosures(): TextClosure[] {
    return [...this.textClosureRows.values()];
  }

  gaps(): Gap[] {
    return [...this.gapRows.values()];
  }

  /** Versions whose closings and gaps the run re-derives from `emitFrom` on. */
  derivedVersions(): string[] {
    return [
      ...new Set([
        ...this.versions.keys(),
        ...this.versionClosures.keys(),
        ...[...this.gapRows.values()].map((gap) => gap.versionId),
      ]),
    ];
  }

  /** Message ids the run saw or referenced, by feed: the stored chains the store re-reads for closures. */
  touchedMessages(): ReadonlyMap<Feed, ReadonlySet<string>> {
    return this.touched;
  }

  private closeVersion(closure: Closure): void {
    if (closure.at < this.emitFrom) return;
    const held = this.versionClosures.get(closure.versionId);
    if (!held || earlier(closure, held)) this.versionClosures.set(closure.versionId, closure);
  }

  private closeText(closure: TextClosure): void {
    if (closure.at < this.emitFrom) return;
    const key = `${closure.versionId}|${closure.language}|${closure.textVariant}`;
    const held = this.textClosureRows.get(key);
    if (!held || closure.at < held.at) this.textClosureRows.set(key, closure);
  }
}

/** Whether two snapshots of a source carry the same message ids. */
/** Whether a snapshot carries none of the messages a refused one dropped without explanation. */
function lacksAll(list: readonly WarningItem[], dropped: readonly string[]): boolean {
  const present = new Set(list.map((item) => item.messageId));
  return dropped.every((messageId) => !present.has(messageId));
}

/** The open messages a snapshot drops without an update or cancel that references them and before their expiry. */
function unexplainedDrops(
  before: ReadonlyMap<string, Carried>,
  list: readonly WarningItem[],
  at: number,
): string[] {
  const present = new Set(list.map((item) => item.messageId));
  const referenced = new Set(list.flatMap((item) => item.referenceIds));
  const dropped: string[] = [];
  for (const [messageId, carried] of before) {
    if (present.has(messageId) || referenced.has(messageId)) continue;
    if (carried.expiresAt !== null && carried.expiresAt <= at) continue;
    dropped.push(messageId);
  }
  return dropped;
}

/** Whether a snapshot drops too much of what its source carried (more than half of at least five open messages). */
const tooMany = (dropped: readonly string[], open: number): boolean =>
  open >= IMPLAUSIBLE_MIN_OPEN && dropped.length > IMPLAUSIBLE_SHARE * open;

function feedOf(sourceId: string): Feed {
  const recorded = RECORDED_FEEDS[sourceId];
  if (!recorded) throw new WarningPayloadError(`${sourceId} is not a warning source`);
  return recorded.feed;
}

/** The items of one snapshot by message id; the same id twice with different content makes the snapshot unreadable. */
function unique(items: readonly WarningItem[]): WarningItem[] {
  const byId = new Map<string, { item: WarningItem; variant: string; texts: string }>();
  for (const item of items) {
    const variant = itemVariant(item);
    const texts = item.texts.map(textVariant).join(",");
    const held = byId.get(item.messageId);
    if (held && (held.variant !== variant || held.texts !== texts)) {
      throw new WarningPayloadError(
        `message ${item.messageId.slice(0, 80)} appears twice with different content`,
      );
    }
    if (!held) byId.set(item.messageId, { item, variant, texts });
  }
  return [...byId.values()].map((entry) => entry.item);
}

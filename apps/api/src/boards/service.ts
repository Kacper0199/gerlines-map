import { localDate } from "@gerlines/schema/service-day";
import type { SignalNotice } from "@gerlines/schema/signals";
import {
  BOARD_LATE_MINUTES,
  type BoardDirection,
  type BoardNoticeState,
  type StationBoard,
} from "@gerlines/schema/station-board";
import type { LineCatalogues } from "../lines/catalogue.ts";
import { monotonicNow } from "../monotonic.ts";
import { TIMETABLE_SOURCE } from "../search/timetable-source.ts";
import type { SignalsService } from "../signals/service.ts";
import { NOTICE_AHEAD_MAX_MINUTES } from "../signals/service.ts";
import type { SourceCatalog, SourceUse } from "../stats/source-catalog.ts";
import { throttledLog } from "../throttled-log.ts";
import { type AddedTrain, type AddedTrains, addedCalls } from "./added.ts";
import {
  type BoardCallState,
  boardCallAt,
  boardRow,
  compareCalls,
  type HeldCall,
  inWindow,
  rowKey,
} from "./assemble.ts";
import { RefusedRequestError } from "./http.ts";
import type { RealtimeReader } from "./realtime-reader.ts";
import {
  Memo,
  type PatternStop,
  type PlannedCall,
  type StationFamily,
  serviceDaysOf,
  type TimetableReader,
} from "./timetable.ts";

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
/** A train that arrives in the window may leave after it. */
const DWELL_MS = HOUR_MS;
/** Hours of a station kept: 24 hours of a hundred stations. */
const BLOCKS_MAX = 2_400;
/** A finished hour is read again after this long; a feed may be parsed again. */
export const PAST_BLOCK_TTL_MS = 10 * MINUTE_MS;
/** Hours realtime still changes are read again this soon. */
export const LIVE_BLOCK_TTL_MS = 20_000;
/** Realtime of a call is settled this long after its scheduled time. */
const SETTLED_MS = 12 * HOUR_MS;
/** The board waits this long for the notices, then goes without causes. */
export const NOTICE_DEADLINE_MS = 1_500;
const FRESH_S = 600;
const IRIS = "db-iris";

export interface BoardQuery {
  readonly stationId: string;
  readonly at: number;
  readonly direction: BoardDirection;
  readonly minutes: number;
  readonly limit: number;
  readonly cursor: string | null;
  /** Start of the window where it is not `at`. */
  readonly from?: number;
}

export interface BoardServiceDependencies {
  readonly timetable: TimetableReader;
  readonly realtime: Pick<RealtimeReader, "histories">;
  readonly added?: Pick<AddedTrains, "of"> | undefined;
  readonly catalog: Pick<SourceCatalog, "block">;
  readonly notices?: Pick<SignalsService, "stationNotices"> | undefined;
  /** The line of a route, when the line catalogue of the day is loaded. */
  readonly lines?: Pick<LineCatalogues, "lineIdOf" | "prepare"> | undefined;
  readonly now?: () => number;
  readonly elapsed?: () => number;
  readonly logger: { error(line: string): void };
  readonly noticeDeadlineMs?: number;
}

interface Cursor {
  readonly time: number;
  readonly key: string;
}

export function encodeCursor(call: BoardCallState): string {
  return Buffer.from(`${call.scheduled}|${rowKey(call)}`).toString("base64url");
}

export function decodeCursor(cursor: string): Cursor {
  const match = /^(\d{1,15})\|([0-9a-f-]{36}:\d{1,5})$/.exec(
    Buffer.from(cursor, "base64url").toString("utf8"),
  );
  if (!match) throw new RefusedRequestError("cursor", "not a cursor of this board");
  return { time: Number(match[1]), key: match[2] ?? "" };
}

const after = (call: BoardCallState, cursor: Cursor) =>
  call.scheduled > cursor.time || (call.scheduled === cursor.time && rowKey(call) > cursor.key);

interface Notices {
  readonly state: BoardNoticeState;
  readonly list: readonly SignalNotice[];
}

const numberOf = (value: string | null) => value?.replace(/^0+(?=\d)/, "") ?? null;

/**
 * The causes noticed at a call: an ordinary notice by its link to the trip, or by train number and planned time; a
 * neutral one by train number and planned time only, as the train notices route shows it (rule 1).
 */
export function causesOf(call: BoardCallState, notices: readonly SignalNotice[]): string[] {
  const { plan } = call;
  const times = [plan.arrival, plan.departure].filter((time) => time !== null);
  const causes = new Set<string>();
  for (const notice of notices) {
    if (notice.causeCode === null || notice.causeCode.startsWith("quality.")) continue;
    if (!notice.neutral && notice.endedAt !== null) continue;
    const linked =
      !notice.neutral &&
      notice.tripInstanceId === plan.tripInstanceId &&
      notice.stopIndex === plan.stopIndex;
    const scheduled = notice.scheduledAt === null ? null : Date.parse(notice.scheduledAt);
    const named =
      plan.train.trainNumber !== null &&
      numberOf(notice.train.number) === plan.train.trainNumber &&
      scheduled !== null &&
      times.some((time) => Math.abs(time - scheduled) <= MINUTE_MS);
    if (linked || named) causes.add(notice.causeCode);
  }
  return [...causes].sort().slice(0, 20);
}

function contiguous(hours: readonly number[]): { from: number; to: number }[] {
  const spans: { from: number; to: number }[] = [];
  for (const hour of hours) {
    const last = spans.at(-1);
    if (last && last.to === hour) spans[spans.length - 1] = { from: last.from, to: hour + HOUR_MS };
    else spans.push({ from: hour, to: hour + HOUR_MS });
  }
  return spans;
}

interface Block {
  readonly loadedAt: number;
  readonly calls: readonly HeldCall[];
}

/**
 * Station boards as known at an instant. The calls of a station are read in blocks of one scheduled hour with their
 * whole recorded history and kept, so the next poll, the other direction, a later page and playback across the same
 * hours are answered from memory; only the first view of an hour reads the database.
 */
export class BoardService {
  private readonly deps: BoardServiceDependencies;
  private readonly now: () => number;
  private readonly elapsed: () => number;
  private readonly blocks: Map<string, Promise<Block>> = new Map();
  private readonly notices: Memo<Notices>;
  private readonly log: (line: string) => void;

  constructor(deps: BoardServiceDependencies) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.elapsed = deps.elapsed ?? monotonicNow;
    this.notices = new Memo(500, this.elapsed);
    this.log = throttledLog((line) => deps.logger.error(line), this.elapsed);
  }

  async board(query: BoardQuery): Promise<StationBoard | null> {
    const cursor = query.cursor === null ? null : decodeCursor(query.cursor);
    const day = localDate(query.at);
    const version = await this.deps.timetable.version(day);
    const family = await this.deps.timetable.family(version.id, query.stationId);
    if (family === null) return null;
    this.deps.lines?.prepare(query.at);
    const from = query.from ?? query.at;
    const to = from + query.minutes * MINUTE_MS;
    const [held, notices] = await Promise.all([
      this.calls(
        family,
        from - BOARD_LATE_MINUTES * MINUTE_MS,
        query.direction === "arrivals" ? to + DWELL_MS : to,
      ),
      this.noticesOf(
        query.stationId,
        query.at,
        Math.max(1, Math.ceil((to - query.at) / MINUTE_MS)),
      ),
    ]);
    const calls = held
      .flatMap((call) => boardCallAt(call, query.direction, query.at) ?? [])
      .filter((call) => inWindow(call, from, to))
      .sort(compareCalls);
    const rest = cursor === null ? calls : calls.filter((call) => after(call, cursor));
    const page = rest.slice(0, query.limit);
    const last = page.at(-1);
    const stops = await this.stopsOf(page);
    const withRealtime = calls.filter((call) => call.state.sourceId !== null);
    const knownAt = withRealtime.reduce<number | null>(
      (newest, call) => Math.max(newest ?? 0, call.state.knownAt ?? 0),
      null,
    );
    const ageSeconds =
      knownAt === null ? null : Math.max(0, Math.round((query.at - knownAt) / 1000));
    return {
      station: {
        id: family.id,
        name: family.name,
        eva: family.eva,
        stopPlaceIds: [...family.stopPlaceIds],
      },
      provider: "timetable",
      direction: query.direction,
      at: new Date(query.at).toISOString(),
      window: {
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
        minutes: query.minutes,
      },
      total: calls.length,
      unnamedAdded: await this.unnamedAdded(family, query.direction, query.at, from, to),
      rows: page.map((call) =>
        boardRow(call, {
          at: query.at,
          direction: query.direction,
          stops: stops.get(`${call.plan.version}:${call.plan.patternId}`) ?? [],
          lineId: this.deps.lines?.lineIdOf(call.plan.version, call.plan.routeKey) ?? null,
          causes: causesOf(call, notices.list),
        }),
      ),
      nextCursor: last && rest.length > page.length ? encodeCursor(last) : null,
      realtime: {
        state: ageSeconds === null ? "none" : ageSeconds <= FRESH_S ? "current" : "stale",
        knownAt: knownAt === null ? null : new Date(knownAt).toISOString(),
        ageSeconds,
        rows: withRealtime.length,
      },
      notices: notices.state,
      timetableVersion: version.label,
      ...(await this.sources(page, version.label, day, notices)),
    };
  }

  /** Calls of added trains in the window that were known at `from` and that the feed gives no name. */
  private async unnamedAdded(
    family: StationFamily,
    direction: BoardDirection,
    at: number,
    from: number,
    to: number,
  ): Promise<number> {
    const trains = await this.addedOf(serviceDaysOf(from, to));
    const known = trains.filter(({ knownAt }) => knownAt <= at);
    return addedCalls(known, new Set(family.stopPlaceIds)).unnamed.filter((call) => {
      const time = direction === "departures" ? call.departure : call.arrival;
      return time !== null && time >= from && time < to;
    }).length;
  }

  /** The stops of each row's train: its pattern's, or the ones the feed named for an added train. */
  private async stopsOf(
    page: readonly BoardCallState[],
  ): Promise<ReadonlyMap<string, readonly PatternStop[]>> {
    const added = page.filter(({ plan }) => plan.added);
    const stops = new Map(
      await this.deps.timetable.patternStops(
        page.filter(({ plan }) => !plan.added).map(({ plan }) => plan),
      ),
    );
    for (const date of new Set(added.map(({ plan }) => plan.serviceDate))) {
      for (const train of await this.addedOf([date])) {
        stops.set(`0:${train.tripInstanceId}`, train.stops);
      }
    }
    return stops;
  }

  private async addedOf(dates: readonly string[]): Promise<readonly AddedTrain[]> {
    const { added } = this.deps;
    return added ? (await Promise.all(dates.map((date) => added.of(date)))).flat() : [];
  }

  private async sources(
    page: readonly BoardCallState[],
    version: string,
    day: string,
    notices: Notices,
  ): Promise<Pick<StationBoard, "sources">> {
    const uses: SourceUse[] = [
      { id: TIMETABLE_SOURCE, role: "timetable", version, from: day, to: day },
      ...[
        ...new Set([
          ...page.flatMap(({ state }) => state.sourceId ?? []),
          ...(notices.list.length > 0 ? [IRIS] : []),
        ]),
      ].map((id) => ({ id, role: "observations" as const, from: day, to: day })),
    ];
    try {
      return { sources: await this.deps.catalog.block(uses) };
    } catch (error) {
      this.log(`board sources failed: ${error instanceof Error ? error.message : String(error)}`);
      return {};
    }
  }

  private async noticesOf(stationId: string, at: number, minutes: number): Promise<Notices> {
    const { notices, noticeDeadlineMs = NOTICE_DEADLINE_MS } = this.deps;
    if (!notices) return { state: "unavailable", list: [] };
    const minute = Math.floor(at / MINUTE_MS) * MINUTE_MS;
    const ahead = Math.min(minutes + 1, NOTICE_AHEAD_MAX_MINUTES);
    const read = this.notices.get(`${stationId}:${minute}:${ahead}`, MINUTE_MS, async () => {
      const answer = await notices.stationNotices(stationId, new Date(minute), ahead);
      const list = answer?.notices ?? [];
      const recorded = list.length > 0 || answer?.coverage.reason === null;
      return { state: recorded ? "included" : "not_recorded", list };
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Notices>((resolve) => {
      timer = setTimeout(() => resolve({ state: "unavailable", list: [] }), noticeDeadlineMs);
    });
    try {
      return await Promise.race([read, late]);
    } catch (error) {
      this.log(`board notices failed: ${error instanceof Error ? error.name : "Error"}`);
      return { state: "unavailable", list: [] };
    } finally {
      clearTimeout(timer);
    }
  }

  private async calls(family: StationFamily, from: number, to: number): Promise<HeldCall[]> {
    const hours: number[] = [];
    for (let hour = Math.floor(from / HOUR_MS) * HOUR_MS; hour < to; hour += HOUR_MS) {
      hours.push(hour);
    }
    const missing: number[] = [];
    const now = this.now();
    const elapsed = this.elapsed();
    const held = await Promise.all(
      hours.map(async (hour) => {
        const block = await this.blocks.get(`${family.id}:${hour}`)?.catch(() => undefined);
        if (block && elapsed - block.loadedAt < this.ttlOf(hour, now)) return block;
        missing.push(hour);
        return null;
      }),
    );
    missing.sort((a, b) => a - b);
    const read = await Promise.all(contiguous(missing).map((span) => this.load(family, span)));
    return [...held, ...read.flat()].flatMap((block) => block?.calls ?? []);
  }

  private ttlOf(hour: number, now: number): number {
    return hour + SETTLED_MS < now ? PAST_BLOCK_TTL_MS : LIVE_BLOCK_TTL_MS;
  }

  private load(
    family: StationFamily,
    span: { readonly from: number; readonly to: number },
  ): Promise<Block[]> {
    const hours = Array.from(
      { length: (span.to - span.from) / HOUR_MS },
      (_, index) => span.from + index * HOUR_MS,
    );
    const blocks = this.read(family, span);
    const entries = hours.map((hour, index) => {
      const key = `${family.id}:${hour}`;
      const block = blocks.then(
        (read) => read[index] ?? { loadedAt: Number.NEGATIVE_INFINITY, calls: [] },
      );
      this.blocks.delete(key);
      this.blocks.set(key, block);
      block.catch(() => {
        if (this.blocks.get(key) === block) this.blocks.delete(key);
      });
      return block;
    });
    while (this.blocks.size > BLOCKS_MAX) {
      const oldest = this.blocks.keys().next().value;
      if (oldest === undefined) break;
      this.blocks.delete(oldest);
    }
    return Promise.all(entries);
  }

  private async read(
    family: StationFamily,
    span: { readonly from: number; readonly to: number },
  ): Promise<Block[]> {
    const loadedAt = this.elapsed();
    const [planned, added] = await Promise.all([
      this.deps.timetable.calls(family.stopPlaceIds, span.from, span.to),
      this.addedOf(serviceDaysOf(span.from, span.to)),
    ]);
    const extra = addedCalls(added, new Set(family.stopPlaceIds));
    const within = ({ departure, arrival }: PlannedCall) => {
      const time = departure ?? arrival;
      return time !== null && time >= span.from && time < span.to;
    };
    const plans = [...planned, ...extra.named.filter(within)];
    const histories = await this.deps.realtime.histories(plans, span.from, span.to);
    const blocks = Array.from({ length: (span.to - span.from) / HOUR_MS }, () => ({
      loadedAt,
      calls: [] as HeldCall[],
    }));
    plans.forEach((plan: PlannedCall, position) => {
      const time = plan.departure ?? plan.arrival;
      const history = histories[position];
      if (time === null || !history) return;
      blocks[Math.floor((time - span.from) / HOUR_MS)]?.calls.push({ plan, history });
    });
    return blocks;
  }
}

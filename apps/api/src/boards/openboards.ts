import type { TrainCategory } from "@gerlines/schema";
import { type Board, type BoardRow, OPENBOARDS_BOARD_SOURCE } from "@gerlines/schema";
import { normalizeTrainNumber } from "@gerlines/schema/ids";
import type { AnswerSource } from "@gerlines/schema/sources";
import {
  BOARD_LATE_MINUTES,
  BOARD_MINUTES_DEFAULT,
  type StationBoard,
  type StationBoardRow,
} from "@gerlines/schema/station-board";
import { httpsLink } from "../stats/source-catalog.ts";
import { throttledLog } from "../throttled-log.ts";
import { sameCall } from "./identity.ts";
import { pageOf } from "./page.ts";
import type { BoardQuery, BoardService } from "./service.ts";
import { Memo } from "./timetable.ts";

/** A live answer is asked for an instant this close to now; any other is answered from the database. */
export const LIVE_WITHIN_MS = 2 * 60_000;
export const LIVE_TTL_MS = 60_000;
/** The board waits this long for OpenBoards, then answers from the database. */
export const LIVE_DEADLINE_MS = 4_000;
/** The longest window answered live, the one a board opens with; a longer one comes from the database. */
export const LIVE_MINUTES_MAX = BOARD_MINUTES_DEFAULT;
/** What is asked of OpenBoards, whatever the request: every window a live answer may have, seen from this minute. */
const LIVE_BEFORE_MS = LIVE_WITHIN_MS;
const LIVE_FETCH_MINUTES = LIVE_MINUTES_MAX + (2 * LIVE_WITHIN_MS) / 60_000 + 1;
const BOARDS_HELD_MAX = 500;
const MINUTE_MS = 60_000;

const CATEGORIES: ReadonlyMap<string, TrainCategory> = new Map([
  ...["ICE", "TGV", "RJX", "ECE", "EST"].map((code) => [code, "hsr"] as const),
  ...["IC", "EC", "RJ", "FLX", "D"].map((code) => [code, "ld"] as const),
  ...["NJ", "EN", "ES"].map((code) => [code, "night"] as const),
  ...["RE", "IRE", "MEX", "FEX", "REX"].map((code) => [code, "rfast"] as const),
  ...["RB", "R", "HLB", "BOB"].map((code) => [code, "reg"] as const),
  ["S", "sbahn"],
  ["BUS", "bus"],
]);

/** Reads the live board of one EVA number; the answer holds cause codes and no text (services/ingest). */
export type ReadLiveBoard = (request: {
  readonly eva: number;
  readonly from: number;
  readonly minutes: number;
}) => Promise<Board>;

const timeOf = (time: string | null) => (time === null ? null : Date.parse(time));

const sameTrain = (live: BoardRow, row: StationBoardRow) =>
  sameCall(
    { trainNumber: live.train.number, scheduled: timeOf(live.scheduledTime) },
    { trainNumber: row.train.trainNumber, scheduled: timeOf(row.scheduledTime) },
  );

function trainOf(live: BoardRow, day: string): StationBoardRow["train"] {
  const { category, number, line } = live.train;
  const named = [category, number].filter((part) => part !== null).join(" ");
  return {
    tripInstanceId: null,
    serviceDate: day,
    title: line ?? (named || "-"),
    productName: category,
    line,
    lineId: null,
    trainNumber: normalizeTrainNumber(number),
    category: CATEGORIES.get(category?.toUpperCase() ?? "") ?? "other",
    foreign: false,
    operator: null,
  };
}

/** The rule of the board: the scheduled or the predicted time lies in the window. */
const inLiveWindow = (row: BoardRow, from: number, to: number) =>
  [row.scheduledTime, row.predictedTime].some((time) => {
    const at = time === null ? Number.NaN : Date.parse(time);
    return at >= from && at < to;
  });

/**
 * One OpenBoards row as a row of our board: its times, platforms and state, with the train of the timetable row of the
 * same number and planned time, so a click opens the train. No cause is taken over: an OpenBoards disruption keeps a
 * named cause unless its text matches a word list, which is not strict enough for this route (ADR-0016).
 */
export function liveRow(
  live: BoardRow,
  known: StationBoardRow | undefined,
  day: string,
): StationBoardRow {
  const via = live.calls.map(({ name, state }) => ({
    stopPlaceId: known?.via.find((call) => call.name === name)?.stopPlaceId ?? null,
    name,
    state: state ?? ("scheduled" as const),
  }));
  return {
    key: known?.key ?? live.stopId,
    train: known?.train ?? trainOf(live, day),
    stopIndex: known?.stopIndex ?? 0,
    stopPlaceId: known?.stopPlaceId ?? null,
    scheduledTime: live.scheduledTime,
    predictedTime: live.predictedTime,
    timeKind:
      live.predictedTime === null ? "none" : live.timeSource === "real" ? "happened" : "predicted",
    delaySeconds: live.delaySeconds,
    platform: live.platform,
    state: live.state,
    cancelledScope: live.state === "cancelled" ? (live.cancelledScope ?? "stop") : null,
    end: known?.end?.name === live.destinationOrOrigin ? known.end : null,
    ...(live.destinationOrOrigin === null ? {} : { endName: live.destinationOrOrigin }),
    plannedEnd: null,
    via,
    causes: [],
    sourceId: OPENBOARDS_BOARD_SOURCE.id,
    knownAt: live.knownAt,
  };
}

function sourceOf(day: string): AnswerSource {
  const { id, name, attribution, holders, licence } = OPENBOARDS_BOARD_SOURCE;
  return {
    id,
    role: "observations",
    name,
    attribution,
    licence,
    link: httpsLink(holders[0]?.url),
    version: null,
    from: day,
    to: day,
  };
}

/**
 * Boards of the present from DB OpenBoards over the timetable's own, off unless the server turns it on
 * (`BOARDS_OPENBOARDS=1`): one request per station and minute for everybody, and the database board whenever the
 * instant is not now, the station has no EVA number, or DB does not answer in time.
 */
export class LiveBoards implements Pick<BoardService, "board"> {
  private readonly deps: {
    readonly boards: Pick<BoardService, "board">;
    readonly read: ReadLiveBoard;
    readonly logger: { error(line: string): void };
    readonly now?: () => number;
    readonly elapsed?: () => number;
    readonly deadlineMs?: number;
  };
  private readonly now: () => number;
  private readonly held: Memo<Board>;
  private readonly log: (line: string) => void;

  constructor(deps: LiveBoards["deps"]) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.held = new Memo(BOARDS_HELD_MAX, deps.elapsed);
    this.log = throttledLog((line) => deps.logger.error(line), deps.elapsed);
  }

  async board(query: BoardQuery): Promise<StationBoard | null> {
    const { boards } = this.deps;
    const live =
      query.from === undefined &&
      Math.abs(query.at - this.now()) <= LIVE_WITHIN_MS &&
      query.minutes <= LIVE_MINUTES_MAX;
    if (!live) return boards.board(query);
    const late = BOARD_LATE_MINUTES * MINUTE_MS;
    const [base, around] = await Promise.all([
      boards.board({ ...query, cursor: null, limit: 1 }),
      boards.board({
        ...query,
        cursor: null,
        limit: Number.MAX_SAFE_INTEGER,
        from: query.at - late,
        minutes: query.minutes + BOARD_LATE_MINUTES,
      }),
    ]);
    const eva = base?.station.eva ?? null;
    const found = eva === null ? null : await this.read(eva);
    if (!base || !found) return boards.board(query);
    const day = base.sources?.[0]?.from ?? base.at.slice(0, 10);
    const to = query.at + query.minutes * MINUTE_MS;
    const rows = found[query.direction]
      .filter((row) => inLiveWindow(row, Math.floor(query.at / MINUTE_MS) * MINUTE_MS, to))
      .map((row) =>
        liveRow(
          row,
          around?.rows.find((known) => sameTrain(row, known)),
          day,
        ),
      );
    const list = { station: query.stationId, direction: query.direction, provider: "openboards" };
    const page = pageOf(rows, ({ key }) => key, list, query.cursor ?? undefined, query.limit);
    const withTime = rows.filter(
      ({ predictedTime, state }) => predictedTime !== null || state === "cancelled",
    );
    const { knownAt, ageSeconds } = found.realtime;
    return {
      ...base,
      provider: "openboards",
      total: rows.length,
      unnamedAdded: 0,
      rows: [...page.items],
      nextCursor: page.nextCursor,
      realtime: {
        state: found.realtime.state,
        knownAt,
        ageSeconds,
        rows: withTime.length,
      },
      notices: "unavailable",
      sources: [
        ...(base.sources ?? []).filter(({ role }) => role !== "observations"),
        sourceOf(day),
      ],
    };
  }

  private async read(eva: number): Promise<Board | null> {
    const minute = Math.floor(this.now() / MINUTE_MS) * MINUTE_MS;
    const read = this.held.get(`${eva}:${minute}`, LIVE_TTL_MS, () =>
      this.deps.read({ eva, from: minute - LIVE_BEFORE_MS, minutes: LIVE_FETCH_MINUTES }),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), this.deps.deadlineMs ?? LIVE_DEADLINE_MS);
    });
    try {
      const board = await Promise.race([read, late]);
      if (!board || board.coverage.state === "none") return null;
      return board.coverage.reasons.includes("answer_missing") ? null : board;
    } catch (error) {
      this.log(`OpenBoards failed: ${error instanceof Error ? error.name : "Error"}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

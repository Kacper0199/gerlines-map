import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { Board } from "@gerlines/schema";
import {
  OPENBOARDS_MAX_WINDOW_MINUTES,
  type OpenBoardsClient,
} from "../../db-apis/openboards/client.ts";
import { assembleBoard } from "./assemble.ts";
import { type BoardComparison, compareBoards, sumComparisons } from "./compare.ts";
import {
  BoardContractError,
  liveOpenBoardsBoard,
  NoSavedAnswer,
  OPENBOARDS_BOARD_CALLS,
  openBoardsClientFromEnv,
  savedOpenBoardsBoard,
} from "./live-openboards.ts";
import { type BoardRequest, recordedBoardInput } from "./recorded.ts";
import { saveDirOf } from "./save-dir.ts";

export const BOARD_USAGE = `  board --eva EVA --at INSTANT [--from INSTANT] [--window MINUTES]
      the arrivals and departures of a recorded station as known at INSTANT (ISO 8601 with a zone), from the
      DB Timetables plan and change answers in RECORDINGS_DIR fetched at or before it; the window starts at
      --from (default --at) and lasts --window minutes (default 60, at most 1440); prints the board as JSON
  board --source openboards --eva EVA [--at INSTANT] [--from INSTANT] [--window MINUTES] [--save-dir DIR]
      the same board from a live DB OpenBoards call per list (K1 keys; private use only, nothing of it may be
      published); --at is now or omitted, the window lasts at most 480 minutes; --save-dir (absolute, outside the
      repository) keeps each answer as it came
  board-compare --evas EVA,EVA,... [--from INSTANT] [--window MINUTES] [--save-dir DIR | --replay DIR] [--max-calls N]
      per station, the OpenBoards board from a live call and the IRIS board from RECORDINGS_DIR as known at the
      same instant (the newest change answer recorded by then) over the same window, from --from (default the
      current minute; a later start reaches plan hours the recorder holds); prints
      the counts of rows only on one side and, for rows matched by train number and scheduled time, the agreement of
      predicted time (within a minute), track and cancellation, per station and in total; at most --max-calls
      OpenBoards requests (default 6 per station); --replay reads the answers a run saved with --save-dir instead
      of calling, and the IRIS side is the recordings as known at each answer's saved fetch time`;

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** How far `--at` of a live board may lie from now: the source answers only as of the moment it is asked. */
export const LIVE_AT_TOLERANCE_MS = 120_000;

function instant(name: string, value: string | undefined): number {
  const at = value === undefined ? Number.NaN : Date.parse(value);
  if (!INSTANT.test(value ?? "") || Number.isNaN(at)) {
    throw new Error(
      `--${name} takes an ISO 8601 instant with its zone, such as 2026-11-12T18:48:00+01:00`,
    );
  }
  return at;
}

function windowMinutes(value: string | undefined, max: number): number {
  const window = value ?? "60";
  const minutes = /^\d{1,4}$/.test(window) ? Number(window) : Number.NaN;
  if (!(minutes >= 1 && minutes <= max)) throw new Error(`--window takes 1 to ${max} minutes`);
  return minutes;
}

export type BoardSourceName = "iris" | "openboards";

export interface BoardOptions {
  readonly source: BoardSourceName;
  readonly root: string;
  readonly eva: number;
  readonly at: number;
  readonly from: number;
  readonly minutes: number;
  readonly saveDir?: string;
}

interface BoardArgs {
  readonly eva: number;
  readonly at?: string;
  readonly from?: string;
  readonly window?: string;
  readonly saveDir?: string;
}

function irisOptions(args: BoardArgs, root: string): BoardOptions {
  if (!isAbsolute(root)) throw new Error("RECORDINGS_DIR must be an absolute path");
  if (args.saveDir !== undefined) throw new Error("--save-dir is for --source openboards");
  const at = instant("at", args.at);
  return {
    source: "iris",
    root,
    eva: args.eva,
    at,
    from: args.from === undefined ? at : instant("from", args.from),
    minutes: windowMinutes(args.window, 1440),
  };
}

function openBoardsOptions(args: BoardArgs, root: string, now: number): BoardOptions {
  const at = args.at === undefined ? now : instant("at", args.at);
  if (Math.abs(at - now) > LIVE_AT_TOLERANCE_MS) {
    throw new Error("--source openboards answers live: --at must be now (or left out)");
  }
  return {
    source: "openboards",
    root,
    eva: args.eva,
    at,
    from: args.from === undefined ? at : instant("from", args.from),
    minutes: windowMinutes(args.window, OPENBOARDS_MAX_WINDOW_MINUTES),
    ...(args.saveDir === undefined ? {} : { saveDir: saveDirOf(args.saveDir) }),
  };
}

export function boardOptions(args: string[], root: string, now = Date.now()): BoardOptions {
  const { values } = parseArgs({
    args,
    options: {
      source: { type: "string" },
      eva: { type: "string" },
      at: { type: "string" },
      from: { type: "string" },
      window: { type: "string" },
      "save-dir": { type: "string" },
    },
  });
  const source = values.source ?? "iris";
  if (source !== "iris" && source !== "openboards") {
    throw new Error("--source takes iris or openboards");
  }
  if (!/^\d{7}$/.test(values.eva ?? "")) throw new Error("--eva takes a seven-digit EVA number");
  const parsed: BoardArgs = {
    eva: Number(values.eva),
    ...(values.at === undefined ? {} : { at: values.at }),
    ...(values.from === undefined ? {} : { from: values.from }),
    ...(values.window === undefined ? {} : { window: values.window }),
    ...(values["save-dir"] === undefined ? {} : { saveDir: values["save-dir"] }),
  };
  return source === "iris" ? irisOptions(parsed, root) : openBoardsOptions(parsed, root, now);
}

/** The board as the command prints it, checked against the contract before it leaves. */
export async function boardFromRecordings(options: BoardRequest): Promise<Board> {
  return Board.parse(assembleBoard(await recordedBoardInput(options)));
}

export async function commandBoard(args: string[]): Promise<number> {
  const options = boardOptions(args, process.env.RECORDINGS_DIR?.trim() ?? "");
  if (options.source === "iris") {
    process.stdout.write(`${JSON.stringify(await boardFromRecordings(options), null, 2)}\n`);
    return 0;
  }
  const client = openBoardsClientFromEnv(process.env, OPENBOARDS_BOARD_CALLS);
  const { board, errors } = await liveOpenBoardsBoard(client, options);
  for (const { list, error } of errors) process.stderr.write(`OpenBoards ${list}: ${error}\n`);
  process.stdout.write(`${JSON.stringify(board, null, 2)}\n`);
  return errors.length === 0 ? 0 : 1;
}

export interface CompareOptions {
  readonly root: string;
  readonly evas: readonly number[];
  readonly minutes: number;
  readonly saveDir?: string;
  readonly maxCalls: number;
  /** The window's start (epoch ms); absent: the minute the station's turn comes. */
  readonly from?: number;
  /** A folder of answers a live run saved: the compare reads them instead of calling (no key, no call). */
  readonly replay?: string;
}

export function compareOptions(args: string[], root: string): CompareOptions {
  const { values } = parseArgs({
    args,
    options: {
      evas: { type: "string" },
      window: { type: "string" },
      "save-dir": { type: "string" },
      "max-calls": { type: "string" },
      from: { type: "string" },
      replay: { type: "string" },
    },
  });
  if (values.replay !== undefined && !isAbsolute(values.replay)) {
    throw new Error("--replay must be an absolute path");
  }
  if (values.replay !== undefined && values["save-dir"] !== undefined) {
    throw new Error("--replay reads saved answers; --save-dir is for live runs");
  }
  if (values.replay !== undefined && values.from === undefined) {
    throw new Error(
      "--replay needs --from: the saved answers cover the window they were asked for, not this minute",
    );
  }
  if (!isAbsolute(root)) throw new Error("RECORDINGS_DIR must be an absolute path");
  const evas = (values.evas ?? "").split(",").map((value) => {
    if (!/^\d{7}$/.test(value))
      throw new Error(`--evas takes seven-digit EVA numbers, not ${value}`);
    return Number(value);
  });
  const maxCalls =
    values["max-calls"] === undefined
      ? evas.length * OPENBOARDS_BOARD_CALLS
      : Number(values["max-calls"]);
  if (!Number.isInteger(maxCalls) || maxCalls < 1)
    throw new Error("--max-calls takes a positive whole number");
  return {
    root,
    evas: [...new Set(evas)],
    minutes: windowMinutes(values.window, OPENBOARDS_MAX_WINDOW_MINUTES),
    maxCalls,
    ...(values.from === undefined ? {} : { from: instant("from", values.from) }),
    ...(values["save-dir"] === undefined ? {} : { saveDir: saveDirOf(values["save-dir"]) }),
    ...(values.replay === undefined ? {} : { replay: values.replay }),
  };
}

const MINUTE = 60_000;

/** A station whose compare failed: its error text, which names paths and codes, never a value of an answer. */
/**
 * Why a station failed, in a fixed vocabulary: the kept compare output holds this word and the error's class, never
 * its message, which could carry a path or a parser's snippet; the message goes to stderr only.
 */
export function failureKind(error: unknown): string {
  if (error instanceof NoSavedAnswer) return "no_saved_answer";
  if (error instanceof BoardContractError) return "board_contract";
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("no DB Timetables recordings")) return "no_recordings";
  if (/answer is not JSON|answer breaks the contract/.test(message)) return "answer_contract";
  return "other";
}

const failedStation = (
  eva: number,
  error: unknown,
  log: (line: string) => void,
): StationComparison => {
  const kind = failureKind(error);
  const name = error instanceof Error ? error.constructor.name : "unknown";
  log(`station ${eva} failed (${kind}): ${error instanceof Error ? error.message : String(error)}`);
  return { summary: { eva, error: { class: name, kind } }, comparison: null, failed: true };
};

interface StationComparison {
  readonly summary: Record<string, unknown>;
  readonly comparison: BoardComparison | null;
  readonly failed: boolean;
}

/**
 * One station: the OpenBoards board from a live call (or from the answers a live run saved) over the window that
 * starts at the current minute or `--from`, then the IRIS board from the recordings as known at the instant the
 * OpenBoards answers arrived, over the same window.
 */
async function compareStation(
  client: OpenBoardsClient | null,
  options: CompareOptions,
  eva: number,
): Promise<StationComparison> {
  const from = options.from ?? Math.floor(Date.now() / MINUTE) * MINUTE;
  const request = {
    eva,
    from,
    minutes: options.minutes,
    ...(options.saveDir ? { saveDir: options.saveDir } : {}),
  };
  const live =
    client === null
      ? await savedOpenBoardsBoard(options.replay ?? "", request)
      : await liveOpenBoardsBoard(client, request);
  const iris = await boardFromRecordings({
    root: options.root,
    eva,
    at: Date.parse(live.board.at),
    from,
    minutes: options.minutes,
  });
  const comparison = compareBoards(iris, live.board);
  const answers = (live.board.sourceAnswers ?? []).map(
    ({
      list,
      status,
      entries,
      truncatedTransportTypes,
      nonRailEntries,
      nonEvaEntries,
      invalidEntries,
    }) => ({
      list,
      status,
      entries,
      truncatedTransportTypes,
      nonRailEntries,
      nonEvaEntries,
      invalidEntries,
    }),
  );
  const summary = {
    eva,
    name: live.board.station.name ?? iris.station.name,
    at: live.board.at,
    window: live.board.window,
    iris: {
      evas: iris.station.evas,
      realtime: iris.realtime.state,
      ageSeconds: iris.realtime.ageSeconds,
      coverage: iris.coverage.state,
      coverageReasons: iris.coverage.reasons,
      rowsWithoutPlan: [...iris.departures, ...iris.arrivals].filter((row) => row.planMissing)
        .length,
    },
    openBoards: { coverage: live.board.coverage, answers, errors: live.errors },
    departures: comparison.departures,
    arrivals: comparison.arrivals,
    mismatches: comparison.mismatches,
  };
  return { summary, comparison, failed: live.errors.length > 0 };
}

/** Every station in turn; a station that fails is recorded and the next one goes on. */
export async function compareStations(
  options: CompareOptions,
  client: OpenBoardsClient | null,
  log: (line: string) => void,
) {
  const stations: Record<string, unknown>[] = [];
  const comparisons: BoardComparison[] = [];
  let failures = 0;
  for (const eva of options.evas) {
    const result = await compareStation(client, options, eva).catch((error: unknown) =>
      failedStation(eva, error, log),
    );
    stations.push(result.summary);
    if (result.failed || result.comparison === null) failures += 1;
    else comparisons.push(result.comparison);
  }
  const total = {
    stations: comparisons.length,
    failedStations: failures,
    openBoardsCalls: client?.calls ?? 0,
    departures: sumComparisons(comparisons.map((item) => item.departures)),
    arrivals: sumComparisons(comparisons.map((item) => item.arrivals)),
  };
  return { total, stations };
}

export async function commandBoardCompare(args: string[]): Promise<number> {
  const options = compareOptions(args, process.env.RECORDINGS_DIR?.trim() ?? "");
  const client =
    options.replay === undefined ? openBoardsClientFromEnv(process.env, options.maxCalls) : null;
  const result = await compareStations(options, client, (line) =>
    process.stderr.write(`${line}\n`),
  );
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result.total.failedStations === 0 ? 0 : 1;
}

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Board } from "@gerlines/schema";
import { systemClock } from "../../clock.ts";
import { loadDbCredentials } from "../../db-apis/client.ts";
import { liveUserAgent } from "../../db-apis/live.ts";
import { parseOpenBoardsAnswer } from "../../db-apis/openboards/answer.ts";
import {
  OPENBOARDS_DEFAULT_VIA_STOPS,
  OPENBOARDS_MAX_ENTRIES,
  OpenBoardsClient,
  type OpenBoardsList,
  type OpenBoardsResponse,
  openBoardsBody,
} from "../../db-apis/openboards/client.ts";
import { assembleOpenBoardsBoard, type OpenBoardsListInput } from "./openboards.ts";

/** Calls one live board may make in this process: two lists, three attempts each. */
export const OPENBOARDS_BOARD_CALLS = 6;

export function openBoardsClientFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  maxCalls: number,
  callsEveryMs?: number,
): OpenBoardsClient {
  const credentials = loadDbCredentials(env);
  if (!credentials) throw new Error("DB_CLIENT_ID and DB_API_KEY are required (K1, docs/KEYS.md)");
  return new OpenBoardsClient({
    credentials,
    userAgent: liveUserAgent(env),
    clock: systemClock,
    maxCalls,
    ...(callsEveryMs === undefined ? {} : { callsEveryMs }),
    maxRetryPauseMs: 30_000,
  });
}

export interface LiveBoardRequest {
  readonly eva: number;
  readonly from: number;
  readonly minutes: number;
  /** An absolute folder that keeps each answer as it came (private: never inside the repository). */
  readonly saveDir?: string;
}

const stamp = (at: number): string =>
  new Date(at)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");

/** What a request asked that tells how to read its answer. */
export interface RequestLimits {
  readonly maxViaStops: number;
  readonly maxEntriesPerTransportType: number;
}

const LIVE_LIMITS: RequestLimits = {
  maxViaStops: OPENBOARDS_DEFAULT_VIA_STOPS,
  maxEntriesPerTransportType: OPENBOARDS_MAX_ENTRIES,
};

/**
 * The list's input; an answer that breaks the contract counts as missing, with the paths that broke it. A saved
 * answer is written with the request body beside it (`<stamp>-<list>-<eva>.request.json`), so a replay reads it with
 * the limits it was asked with.
 */
async function listInput(
  response: OpenBoardsResponse,
  request: LiveBoardRequest,
  limits: RequestLimits,
): Promise<{ input: OpenBoardsListInput; error: string | null }> {
  const base = { list: response.list, status: response.status, ...limits };
  if (!response.body || response.fetchedAt === null) {
    return { input: { ...base, fetchedAt: null, answer: null }, error: response.error };
  }
  if (request.saveDir) {
    await mkdir(request.saveDir, { recursive: true });
    const name = `${stamp(response.fetchedAt)}-${response.list}-${request.eva}`;
    await writeFile(join(request.saveDir, `${name}.json`), response.body);
    const body = openBoardsBody({ eva: request.eva, from: request.from, minutes: request.minutes });
    await writeFile(join(request.saveDir, `${name}.request.json`), `${JSON.stringify(body)}\n`);
  }
  try {
    const answer = parseOpenBoardsAnswer(response.list, response.body);
    return { input: { ...base, fetchedAt: response.fetchedAt, answer }, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { input: { ...base, fetchedAt: null, answer: null }, error: message };
  }
}

/** What a live board call did, beside the board: the errors of lists that failed, redacted. */
export interface LiveBoard {
  readonly board: Board;
  readonly errors: readonly { readonly list: OpenBoardsList; readonly error: string }[];
}

/** Fetches the departures and the arrivals of one station and builds its board as known when the last arrived. */
export async function liveOpenBoardsBoard(
  client: OpenBoardsClient,
  request: LiveBoardRequest,
): Promise<LiveBoard> {
  const ask = { eva: request.eva, from: request.from, minutes: request.minutes };
  const departures = await client.board("departures", ask);
  const arrivals = await client.board("arrivals", ask);
  return boardFromResponses(departures, arrivals, request, LIVE_LIMITS, LIVE_LIMITS);
}

const limit = (value: unknown, max: number, fallback: number): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max
    ? value
    : fallback;

/** The limits a saved request body names; the live defaults for an answer saved without one. */
export function savedLimits(path: string): RequestLimits {
  if (!existsSync(path)) return LIVE_LIMITS;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return LIVE_LIMITS;
  }
  return {
    maxViaStops: limit(body.maxViaStops, 200, LIVE_LIMITS.maxViaStops),
    maxEntriesPerTransportType: limit(
      body.maxEntriesPerTransportType,
      OPENBOARDS_MAX_ENTRIES,
      LIVE_LIMITS.maxEntriesPerTransportType,
    ),
  };
}

const SAVED = /^(\d{8}T\d{6}Z)-(departures|arrivals)-(\d{7})\.json$/;

const stampTime = (stamp: string): number =>
  Date.parse(
    `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`,
  );

/**
 * The board from the answers a live call saved (`--save-dir`), with no new call: per list the newest saved answer of
 * the EVA, its fetch time read from the file name (to the second). Saving is off on replay.
 */
export async function savedOpenBoardsBoard(
  dir: string,
  request: LiveBoardRequest,
): Promise<LiveBoard> {
  const saved = (list: OpenBoardsList): { response: OpenBoardsResponse; limits: RequestLimits } => {
    const name = readdirSync(dir)
      .filter(
        (file) => SAVED.exec(file)?.[2] === list && SAVED.exec(file)?.[3] === String(request.eva),
      )
      .sort()
      .at(-1);
    if (!name) throw new NoSavedAnswer(`no saved ${list} answer of ${request.eva}`);
    const fetchedAt = stampTime(SAVED.exec(name)?.[1] ?? "");
    const response = {
      list,
      url: "",
      status: 200,
      body: readFileSync(join(dir, name)),
      startedAt: fetchedAt,
      fetchedAt,
      attempts: 1,
      error: null,
    };
    return { response, limits: savedLimits(join(dir, name.replace(/\.json$/, ".request.json"))) };
  };
  const { saveDir: _unused, ...replay } = request;
  const departures = saved("departures");
  const arrivals = saved("arrivals");
  return boardFromResponses(
    departures.response,
    arrivals.response,
    replay,
    departures.limits,
    arrivals.limits,
  );
}

/** A replay found no saved answer for a station and list. */
export class NoSavedAnswer extends Error {}

/** The OpenBoards board broke the `Board` contract (paths and codes only in the message). */
export class BoardContractError extends Error {}

async function boardFromResponses(
  departures: OpenBoardsResponse,
  arrivals: OpenBoardsResponse,
  request: LiveBoardRequest,
  departureLimits: RequestLimits,
  arrivalLimits: RequestLimits,
): Promise<LiveBoard> {
  const lists = [
    await listInput(departures, request, departureLimits),
    await listInput(arrivals, request, arrivalLimits),
  ] as const;
  const errors = lists.flatMap(({ input, error }) =>
    error === null ? [] : [{ list: input.list, error }],
  );
  const at = Math.max(
    departures.fetchedAt ?? departures.startedAt,
    arrivals.fetchedAt ?? arrivals.startedAt,
  );
  const board = assembleOpenBoardsBoard({
    eva: request.eva,
    at,
    from: request.from,
    minutes: request.minutes,
    departures: lists[0].input,
    arrivals: lists[1].input,
  });
  const checked = Board.safeParse(board);
  if (!checked.success) {
    const paths = checked.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".")} ${issue.code}`);
    throw new BoardContractError(
      `the OpenBoards board breaks the Board contract: ${paths.join("; ")}`,
    );
  }
  return { board: checked.data, errors };
}

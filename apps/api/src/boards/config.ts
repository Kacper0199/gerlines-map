import { createDatabase, type DatabaseOptions } from "@gerlines/db";
import { localDate } from "@gerlines/schema/service-day";
import { ConfigurationError } from "../config.ts";
import { JourneyRealtime } from "../journeys/realtime.ts";
import { LineCatalogues } from "../lines/catalogue.ts";
import { LineRunsService } from "../lines/runs-service.ts";
import { LinesService } from "../lines/service.ts";
import { RibbonService } from "../ribbon/service.ts";
import { RibbonStore } from "../ribbon/store.ts";
import type { SignalsService } from "../signals/service.ts";
import { READ_WAIT_MS, type ReadGate, readGate } from "../stats/reads.ts";
import { databaseSourceRows, SourceCatalog } from "../stats/source-catalog.ts";
import { type RecordedTrainReader, recordedTrainsOver } from "../trains/recorded.ts";
import { AddedTrains } from "./added.ts";
import { backgroundBuilds } from "./background.ts";
import { DayTrips } from "./day-trips.ts";
import { BOARD_READS_MAX } from "./http.ts";
import { LiveBoards, type ReadLiveBoard } from "./openboards.ts";
import { PickerService } from "./pickers.ts";
import { RealtimeReader } from "./realtime-reader.ts";
import { BoardService } from "./service.ts";
import { TimetableReader } from "./timetable.ts";

type Environment = Readonly<Record<string, string | undefined>>;

/** A board reads its calls in up to six statements side by side; two boards fill the pool. */
export const BOARDS_MAX_CONNECTIONS = 10;
export const BOARDS_STATEMENT_TIMEOUT_MS = 20_000;
/** The days before today whose History ribbon is kept read. */
export const RIBBON_PAST_DAYS_WARM = 7;
export const BOARDS_CONNECTION_TIMEOUT_MS = 5_000;

/**
 * HTTP requests to DB OpenBoards a minute for everybody, retries included: the boards of 60 stations, a fifth of the
 * Free plan's 10 a second. Past it a board comes from the database.
 */
export const OPENBOARDS_CALLS_PER_MINUTE = 120;

const DATABASE_VARIABLES = [
  "BOARDS_DATABASE_URL",
  "SEARCH_DATABASE_URL",
  "STATS_DATABASE_URL",
] as const;

/**
 * Every transaction read only and without just-in-time compilation, which takes longer than these short reads over
 * many chunks; settings the URL itself carries are kept.
 */
export function withSettings(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  const own = url.searchParams.get("options");
  const settings = [own, "-c default_transaction_read_only=on", "-c jit=off"];
  url.searchParams.set("options", settings.filter((setting) => setting !== null).join(" "));
  return url.href.replace(/\+/g, "%20");
}

/**
 * The pool of the board, line and picker reads: `BOARDS_DATABASE_URL` (a read-only role is enough), else the search or
 * statistics database; undefined when none is set and the routes answer 503 not_configured. Every transaction is read
 * only.
 */
export function boardsDatabaseOptions(
  env: Environment,
  logger: { error(line: string): void },
): DatabaseOptions | undefined {
  const variable = DATABASE_VARIABLES.find((name) => env[name]?.trim());
  const databaseUrl = variable && env[variable]?.trim();
  if (!variable || !databaseUrl) return undefined;
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new ConfigurationError(`${variable} must be a postgres:// URL`);
  }
  return {
    databaseUrl: withSettings(databaseUrl),
    applicationName: "gerlines-api-boards",
    maxConnections: BOARDS_MAX_CONNECTIONS,
    statementTimeoutMs: BOARDS_STATEMENT_TIMEOUT_MS,
    queryTimeoutMs: BOARDS_STATEMENT_TIMEOUT_MS + 2_000,
    connectionTimeoutMs: BOARDS_CONNECTION_TIMEOUT_MS,
    readOnly: true,
    onPoolError: (error) => logger.error(`boards database connection failed: ${error.name}`),
  };
}

/**
 * The instant the first answers are prepared for at start: `BOARDS_WARM_AT` (the start of a recorded day shown as if
 * live), else now.
 */
export function warmInstant(env: Environment, now: number): number {
  const text = env.BOARDS_WARM_AT?.trim();
  if (!text) return now;
  const at = /^\d{4}-\d{2}-\d{2}T/.test(text) ? Date.parse(text) : Number.NaN;
  if (Number.isNaN(at)) {
    throw new ConfigurationError(
      "BOARDS_WARM_AT must be an ISO 8601 instant, such as 2026-11-13T16:00:00Z",
    );
  }
  return at;
}

export interface BoardServices {
  readonly boards: Pick<BoardService, "board">;
  readonly lines: LinesService;
  readonly journeyRealtime?: JourneyRealtime;
  readonly lineRuns: LineRunsService;
  readonly pickers: PickerService;
  readonly ribbon?: RibbonService;
  /** Train details as the recorded history knew them at a past instant. */
  readonly recorded?: RecordedTrainReader;
  /** The gate the requests and the builds in the background share. */
  readonly reads?: ReadGate;
  readonly holdsDay?: (at: number) => boolean;
}

/**
 * The reader of DB OpenBoards with `BOARDS_OPENBOARDS=1` (and `DB_CLIENT_ID`, `DB_API_KEY`, `APP_NAME`,
 * `APP_CONTACT`); undefined without it. The client is loaded with the first board, so an API without the switch needs
 * none of it.
 */
export function liveReadOf(env: Environment): ReadLiveBoard | undefined {
  const text = env.BOARDS_OPENBOARDS?.trim();
  if (!text) return undefined;
  if (text !== "1") throw new ConfigurationError("BOARDS_OPENBOARDS must be 1 or empty");
  for (const name of ["DB_CLIENT_ID", "DB_API_KEY", "APP_NAME", "APP_CONTACT"]) {
    if (!env[name]?.trim()) throw new ConfigurationError(`BOARDS_OPENBOARDS needs ${name}`);
  }
  const loaded = import("@gerlines/ingest/openboards").then((module) => ({
    module,
    client: module.openBoardsClientFromEnv(env, OPENBOARDS_CALLS_PER_MINUTE, 60_000),
  }));
  loaded.catch(() => undefined);
  return async (request) => {
    const { module, client } = await loaded;
    return (await module.liveOpenBoardsBoard(client, request)).board;
  };
}

/** The board and line services over one pool, or undefined when no database is set. */
export function boardsFromEnv(
  env: Environment,
  logger: { error(line: string): void },
  notices: Pick<SignalsService, "stationNotices"> | undefined,
): BoardServices | undefined {
  const options = boardsDatabaseOptions(env, logger);
  if (!options) return undefined;
  const db = createDatabase(options);
  const timetable = new TimetableReader(db);
  const catalog = new SourceCatalog(databaseSourceRows(db));
  const days = new DayTrips(timetable);
  const reads = readGate(BOARD_READS_MAX, { waitMs: READ_WAIT_MS });
  const background = backgroundBuilds(reads, logger);
  const catalogues = new LineCatalogues(timetable, days, background);
  const lines = new LinesService({ timetable, catalogues, catalog, logger });
  const pickers = new PickerService({
    timetable,
    days,
    catalog,
    lines: catalogues,
    background,
    logger,
  });
  const warmAt = warmInstant(env, Date.now());
  pickers.warm(warmAt);
  pickers.keepWarm();
  const ribbon = new RibbonService({
    store: new RibbonStore(db),
    timetable,
    catalog,
    logger,
    background,
    idle: () => reads.inFlight() === 0 && reads.waiting() === 0,
  });
  ribbon.keepWarm(warmAt);
  ribbon.keepPastWarm(RIBBON_PAST_DAYS_WARM);
  const realtime = new RealtimeReader(db);
  const added = new AddedTrains(db);
  const boards = new BoardService({
    timetable,
    realtime,
    added,
    catalog,
    notices,
    lines: catalogues,
    logger,
  });
  const read = liveReadOf(env);
  return {
    boards: read ? new LiveBoards({ boards, read, logger }) : boards,
    journeyRealtime: new JourneyRealtime({ timetable, realtime, added, catalog }),
    lines,
    lineRuns: new LineRunsService({ timetable, lines, days }),
    pickers,
    ribbon,
    recorded: recordedTrainsOver(db, days),
    reads,
    holdsDay: (at) => days.holds(localDate(at)),
  };
}

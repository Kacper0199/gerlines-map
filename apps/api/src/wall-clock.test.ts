import {
  type AstNode,
  type ClockRead,
  clockReadsOf,
  type Parse,
  sourceFiles,
  unlistedReads,
} from "@gerlines/config/wall-clock-reads";
import { describe, expect, it } from "vitest";
import { parseAst } from "vitest/node";

const parseWithLang = parseAst as unknown as (code: string, options: { lang: string }) => AstNode;
const parse: Parse = (file, code) => ({
  program: parseWithLang(code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" }),
});

const SRC = new URL(".", import.meta.url).pathname;

interface Listed extends ClockRead {
  readonly why: string;
}

/**
 * The API's clock is the present of the service: real time in production, and in the local world the replay's time,
 * which `scripts/world/clock-preload.mjs` reads again every few seconds. It is not the instant a visitor's map shows
 * during a playback: every read whose answer depends on that instant takes the `at` the web sends, and a read of the
 * clock here names the service's own present (the default of a read without `at`, the newest service day, what has
 * settled, what to evict). Durations, cache lifetimes and limits take `monotonicNow`. Every read is listed with why.
 */
const DEFAULT_AT = "the service's present, the instant of a read that names no `at`";
const LISTED: readonly Listed[] = [
  {
    file: "app.ts",
    within: "createApp > now",
    read: "Date.now",
    why: "the service's present, handed to every route",
  },
  {
    file: "boards/config.ts",
    within: "boardsFromEnv > warmAt",
    read: "Date.now",
    why: "the instant the pickers warm up for unless the environment names one",
  },
  { file: "boards/http.ts", within: "boardHttp > now", read: "Date.now", why: DEFAULT_AT },
  {
    file: "boards/openboards.ts",
    within: "LiveBoards > constructor",
    read: "Date.now",
    why: "whether a board asks for the present, which only the live source has",
  },
  {
    file: "boards/pickers.ts",
    within: "PickerService > keepWarm > now",
    read: "Date.now",
    why: "the minute the running list is kept warm for",
  },
  {
    file: "boards/service.ts",
    within: "BoardService > constructor",
    read: "Date.now",
    why: DEFAULT_AT,
  },
  {
    file: "forecasts/routes.ts",
    within: "registerForecastRoutes > now",
    read: "Date.now",
    why: DEFAULT_AT,
  },
  {
    file: "journeys/routes.ts",
    within: "registerJourneyRoutes > now",
    read: "Date.now",
    why: "a journey asked at the present or before it, never after",
  },
  {
    file: "ribbon/service.ts",
    within: "RibbonService > constructor",
    read: "Date.now",
    why: "the quarter of the present a day is held up to",
  },
  {
    file: "search/foreign-places-fetch.ts",
    within: "ask > meta > fetched_at",
    read: "new Date()",
    why: "when a source file was fetched, in its provenance",
  },
  {
    file: "search/routes.ts",
    within: "registerSearchRoutes > now",
    read: "Date.now",
    why: DEFAULT_AT,
  },
  {
    file: "search/service.ts",
    within: "SearchService > constructor",
    read: "Date.now",
    why: "the service day of the present, for the index",
  },
  {
    file: "signals/freshness.ts",
    within: "withSignalFreshness",
    read: "Date.now",
    why: "the present a signal table is judged fresh against",
  },
  { file: "signals/http.ts", within: "signalHttp > now", read: "Date.now", why: DEFAULT_AT },
  {
    file: "signals/service.ts",
    within: "SignalsService > constructor",
    read: "Date.now",
    why: "an answer never reaches past the present",
  },
  {
    file: "stats/config.ts",
    within: "statsFromEnv",
    read: "Date.now",
    why: "the present, handed to the statistics service",
  },
  {
    file: "stats/routes.ts",
    within: "registerStatsRoutes > now",
    read: "Date.now",
    why: DEFAULT_AT,
  },
  {
    file: "stats/service.ts",
    within: "DatabaseStatsReader > constructor",
    read: "Date.now",
    why: "the present the open service day is counted to",
  },
  {
    file: "stats/service.ts",
    within: "StatsService > constructor",
    read: "Date.now",
    why: "when an answer was generated, in its body",
  },
  {
    file: "stats/sources.ts",
    within: "ObservationSources > constructor > now",
    read: "Date.now",
    why: "which days have settled",
  },
  {
    file: "status/service.ts",
    within: "StatusService > constructor > now",
    read: "Date.now",
    why: "the present the data status is judged against",
  },
  {
    file: "trains/routes.ts",
    within: "registerTrainRoutes > now",
    read: "Date.now",
    why: "how far back a recorded `at` may lie",
  },
  {
    file: "vehicle/vehicle-sequence.ts",
    within: "VehicleSequenceClient > constructor",
    read: "Date.now",
    why: "evicts sequences of days before the present",
  },
  {
    file: "weather/mosmix-client.ts",
    within: "MosmixClient > constructor",
    read: "Date.now",
    why: "whether DWD has issued a newer forecast by the present",
  },
];

describe("reads of the process clock", () => {
  it("happen only where listed, each with its reason", () => {
    const found = sourceFiles(SRC).flatMap((file) => clockReadsOf(file.name, file.code, parse));
    expect(unlistedReads(found, LISTED)).toEqual({ unlisted: [], gone: [] });
    for (const read of LISTED) expect(read.why.length, read.file).toBeGreaterThan(8);
  });
});

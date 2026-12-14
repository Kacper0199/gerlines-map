import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createApp,
  fixedWindowLimiter,
  predictionsFromEnv,
  type RouterClient,
  RouterRejectedError,
  type SearchService,
  searchFromEnv,
  statsFromEnv,
  type TrainDetailReader,
} from "../../../apps/api/src/index.ts";
import type { FetchLike } from "../src/api-client.ts";
import { ApiClient } from "../src/api-client.ts";
import { IdLedger } from "../src/ledger.ts";
import { resultText } from "../src/result.ts";
import { trainStatus } from "../src/tools/train-status.ts";
import { CONVERSATIONS, type Conversation, type SeedEntry, type Target } from "../test/cases.ts";
import {
  BASE_URL,
  type Exchange,
  FIXTURE_DIRECTORY,
  type Fixture,
  runConversation,
} from "../test/conversation.ts";

const USAGE = `Usage (from packages/assistant-tools, Node 24):
  RECORD_DATABASE_URL=<read-only postgres URL> API_CLOCK_AT=<ISO instant>
  APP_NAME=... APP_CONTACT=... pnpm record [conversation ids]
  and for gerlines_test32 also RECORD_DETAILS_DIR=<dir of rendered details>
  PREDICTION_TABLE=<absolute path of a B1 table> SEARCH_PLACES_FILE=<absolute path of places-de.tsv>

Records the conversations of test/cases.ts whose database is the one of RECORD_DATABASE_URL.
gerlines_test32 (one full day, clock 2026-10-25T16:00:00Z): the API process twice (ports RECORD_PORT
and RECORD_PORT+1, the second with the real clock for the data status), and the API's own train and
journeys routes in this process (createApp) over the rendered live details and the recorded MOTIS
answers of apps/api/test/fixtures; it prints the size distribution of train_status over every
rendered train. gerlines_test72 and gerlines_test71 (rollups of November 2025, clock
2025-11-30T20:00:00Z): one API process for the statistics routes, without search.
Writes test/fixtures/<conversation>.json, minified.
`;

const DATABASE_NAME = /\/([a-z0-9_]+)(\?|$)/;
/** A recording waits for every sources block, so each recorded answer holds the block its route gives. */
const RECORDED_WAIT_MS = 60_000;
const FULL_DAY = "gerlines_test32";
const SERVICE_DAYS: Record<string, string> = {
  gerlines_test32: "2026-10-25",
  gerlines_test72: "2025-11-01 to 2025-11-30",
  gerlines_test71: "2025-11-04, 05, 06, 29 and 30",
};

function setting(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  return value;
}

const databaseUrl = setting("RECORD_DATABASE_URL");
const clockAt = setting("API_CLOCK_AT");
const appName = setting("APP_NAME");
const appContact = setting("APP_CONTACT");
const port = Number(process.env.RECORD_PORT ?? "8797");
const only = new Set(process.argv.slice(2));
const databaseName = DATABASE_NAME.exec(new URL(databaseUrl).pathname)?.[1] ?? "unknown";
const fullDay = databaseName === FULL_DAY;
const placesFile = fullDay ? setting("SEARCH_PLACES_FILE") : null;

const apiDirectory = fileURLToPath(new URL("../../../apps/api/", import.meta.url));
const serverEntry = fileURLToPath(new URL("../../../apps/api/src/server.ts", import.meta.url));
const clockModule = pathToFileURL(fileURLToPath(new URL("./api-clock.ts", import.meta.url))).href;
const motisDirectory = new URL("../../../apps/api/test/fixtures/", import.meta.url);
const logger = {
  error: (line: string) =>
    void process.stderr.write(`api: ${line.replace(/postgres\S+/g, "<url>")}\n`),
};

/** This process runs on the API clock; the real time comes from the monotonic clock's origin. */
function realNow(): string {
  return new Date(Math.round(performance.timeOrigin + performance.now())).toISOString();
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ready(listenOn: number): Promise<boolean> {
  const probe = fullDay ? "/api/v1/search?q=Berlin" : "/api/health";
  const answer = await fetch(`http://127.0.0.1:${listenOn}${probe}`).catch(() => null);
  return answer?.status === 200;
}

async function startServer(listenOn: number, clock: string | null): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [...(clock ? ["--import", clockModule] : []), serverEntry],
    {
      cwd: apiDirectory,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        API_PORT: String(listenOn),
        ...(placesFile ? { SEARCH_DATABASE_URL: databaseUrl, SEARCH_PLACES_FILE: placesFile } : {}),
        STATS_DATABASE_URL: databaseUrl,
        STATUS_DATABASE_URL: databaseUrl,
        STATS_SOURCES_GRACE_MS: String(RECORDED_WAIT_MS),
        STATS_SOURCES_DEADLINE_MS: String(RECORDED_WAIT_MS),
        APP_NAME: appName,
        APP_CONTACT: appContact,
        ...(clock ? { API_CLOCK_AT: clock } : {}),
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  child.stderr?.on("data", (chunk: Buffer) => logger.error(chunk.toString("utf8").trim()));
  for (let attempt = 0; attempt < 120; attempt += 1) {
    await wait(500);
    if (await ready(listenOn)) return child;
  }
  child.kill();
  throw new Error(`the API on port ${listenOn} did not get ready`);
}

type Handler = (path: string, init: RequestInit) => Promise<Response>;
type App = ReturnType<typeof createApp>;

function overHttp(listenOn: number): Handler {
  return (path, init) => fetch(`http://127.0.0.1:${listenOn}${path}`, init);
}

function inProcess(app: App): Handler {
  return async (path, init) => app.request(path, { headers: init.headers ?? {} });
}

function recording(
  route: (path: string) => Handler,
  log: Exchange[],
  clock: () => string,
): FetchLike {
  return async (url, init) => {
    const path = `${url.pathname}${url.search}`;
    const response = await route(path)(path, init);
    const text = await response.text();
    log.push({
      at: clock(),
      path,
      status: response.status,
      retryAfter: response.headers.get("retry-after"),
      body: text === "" ? null : JSON.parse(text),
    });
    return new Response(text, { status: response.status, headers: response.headers });
  };
}

function motisClient(file: string): RouterClient {
  if (file === "reject-404") {
    return {
      plan: async () => {
        throw new RouterRejectedError(404, "stop not found");
      },
      health: async () => ({ ok: true, latencyMs: 1 }),
    };
  }
  const recorded = JSON.parse(readFileSync(new URL(file, motisDirectory), "utf8")) as {
    response: Awaited<ReturnType<RouterClient["plan"]>>;
  };
  return { plan: async () => recorded.response, health: async () => ({ ok: true, latencyMs: 1 }) };
}

interface DaySetup {
  readonly search: SearchService;
  readonly trainsApp: App;
  readonly details: ReadonlyMap<string, string>;
  readonly predictionTable: string;
}

/** The live details, search and train route of the full day, in this process. */
async function daySetup(): Promise<DaySetup> {
  const detailsDir = setting("RECORD_DETAILS_DIR");
  const predictionTable = setting("PREDICTION_TABLE");
  const details = new Map<string, string>();
  for (const file of readdirSync(detailsDir)) {
    if (file.endsWith(".json")) {
      details.set(file.slice(0, -5), readFileSync(`${detailsDir}/${file}`, "utf8"));
    }
  }
  const search = searchFromEnv(
    { SEARCH_DATABASE_URL: databaseUrl, SEARCH_PLACES_FILE: placesFile ?? undefined },
    logger,
  );
  if (!search) throw new Error("no search service");
  await search.ready();
  const predictions = predictionsFromEnv({ PREDICTION_TABLE: predictionTable }, () => {
    const index = search.current();
    if (!index) return null;
    return (stopPlaceId: string) => {
      const eva = index.station(stopPlaceId)?.eva;
      return eva ? Number(eva) : null;
    };
  });
  const reader: TrainDetailReader = {
    async train(id) {
      return {
        detail: details.get(id) ?? null,
        confirmed: new Date().toISOString(),
        left: null,
        feeds: {},
      };
    },
    async instanceOfKey() {
      return null;
    },
  };
  const trainsApp = createApp({
    trains: reader,
    predictions,
    search,
    logger,
    trainDetailLimiter: fixedWindowLimiter({ limit: 1_000_000, windowMs: 60_000 }),
  });
  return { search, trainsApp, details, predictionTable };
}

async function measureTrains(day: DaySetup): Promise<{
  typical: string;
  worst: string;
  report: Record<string, unknown>;
}> {
  const sizes: { id: string; window: number; widest: number }[] = [];
  const api = new ApiClient({
    baseUrl: BASE_URL,
    fetch: (url, init) => inProcess(day.trainsApp)(`${url.pathname}${url.search}`, init),
  });
  let failures = 0;
  for (const id of day.details.keys()) {
    const measured: number[] = [];
    for (const input of [{ train: "T1" }, { train: "T1", stopsLimit: 20 }]) {
      const ledger = new IdLedger();
      ledger.register({ kind: "train", id, label: id });
      const result = await trainStatus.execute(input, { api, ledger });
      if (!result.ok) failures += 1;
      measured.push(resultText(result).length);
    }
    sizes.push({ id, window: measured[0] ?? 0, widest: measured[1] ?? 0 });
  }
  const byWindow = [...sizes].sort((a, b) => a.window - b.window);
  const byWidest = [...sizes].sort((a, b) => a.widest - b.widest);
  const at = (list: typeof sizes, share: number, key: "window" | "widest") =>
    list[Math.min(list.length - 1, Math.floor(share * list.length))]?.[key] ?? 0;
  const typical = byWindow[Math.floor(byWindow.length / 2)];
  const worst = byWidest.at(-1);
  if (!typical || !worst) throw new Error("no rendered details");
  const quantiles = (list: typeof sizes, key: "window" | "widest") => ({
    p50: at(list, 0.5, key),
    p90: at(list, 0.9, key),
    p99: at(list, 0.99, key),
    max: at(list, 1, key),
  });
  return {
    typical: typical.id,
    worst: worst.id,
    report: {
      trains: sizes.length,
      failures,
      defaultWindowChars: quantiles(byWindow, "window"),
      widestWindowChars: quantiles(byWidest, "widest"),
    },
  };
}

function seedOf(
  conversation: Conversation,
  chosen: { typical: string; worst: string } | null,
): SeedEntry[] {
  const seed = conversation.seed;
  if (seed === undefined) return [];
  if (typeof seed !== "string") return [...seed];
  const label = "train the viewer has open";
  if (seed === "train-unknown") return [{ kind: "train", id: randomUUID(), label }];
  if (chosen === null) throw new Error(`${conversation.id} needs the rendered details`);
  return [{ kind: "train", id: seed === "train-typical" ? chosen.typical : chosen.worst, label }];
}

function answeredByOf(target: Target, day: DaySetup | null): string {
  if (target === "server") {
    return `apps/api server process on ${databaseName} (read only), its clock at ${clockAt}`;
  }
  if (target === "server-now") {
    return `apps/api server process on ${databaseName} (read only), real clock`;
  }
  if (target === "trains") {
    return `apps/api train route (createApp) over details rendered by services/live (render --mode history) from ${databaseName} at ${clockAt}, forecast from the B1 table ${day?.predictionTable.split("/").at(-1)}; other routes the server process`;
  }
  const file = target.slice("journeys:".length);
  const router =
    file === "reject-404"
      ? "a router answering 404"
      : `the recorded MOTIS answer apps/api/test/fixtures/${file}`;
  return `apps/api journeys route (createApp) over ${router}, stop names, runs and reliability from ${databaseName}; other routes the server process`;
}

const wanted = CONVERSATIONS.filter(
  (conversation) =>
    (conversation.database ?? FULL_DAY) === databaseName &&
    (only.size === 0 || only.has(conversation.id)),
);
const servers: ChildProcess[] = [];
try {
  const day = fullDay ? await daySetup() : null;
  const stats = statsFromEnv(
    {
      STATS_DATABASE_URL: databaseUrl,
      STATS_SOURCES_GRACE_MS: String(RECORDED_WAIT_MS),
      STATS_SOURCES_DEADLINE_MS: String(RECORDED_WAIT_MS),
    },
    logger,
  );
  servers.push(await startServer(port, clockAt));
  if (fullDay) servers.push(await startServer(port + 1, null));
  const atClock = overHttp(port);
  const atNow = overHttp(port + 1);

  const routeFor =
    (target: Target) =>
    (path: string): Handler => {
      if (target === "server-now") return atNow;
      if (target === "trains" && day && path.startsWith("/api/v1/trains/")) {
        return inProcess(day.trainsApp);
      }
      if (target.startsWith("journeys:") && day && path.split("?")[0] === "/api/v1/journeys") {
        const app = createApp({
          router: { client: motisClient(target.slice("journeys:".length)), datasetTag: "de-DELFI" },
          search: day.search,
          stats,
          logger,
        });
        return inProcess(app);
      }
      return atClock;
    };

  const measured =
    day && wanted.some((c) => c.seed === "train-typical" || c.seed === "train-worst")
      ? await measureTrains(day)
      : null;
  if (measured) {
    process.stdout.write(
      `${JSON.stringify({ trainStatus: measured.report, chosen: { typical: measured.typical, worst: measured.worst } }, null, 2)}\n`,
    );
  }

  mkdirSync(FIXTURE_DIRECTORY, { recursive: true });
  for (const conversation of wanted) {
    const exchanges: Exchange[] = [];
    const seed = seedOf(conversation, measured);
    const run = await runConversation(
      conversation,
      recording(routeFor(conversation.target), exchanges, () =>
        conversation.target === "server-now" ? realNow() : new Date().toISOString(),
      ),
      seed,
      Date.now,
      (tool, error) => logger.error(`${tool} internal error: ${String(error)}`),
    );
    const fixture: Fixture = {
      conversation: conversation.id,
      note: conversation.note,
      recorded: {
        at: realNow(),
        apiClock: conversation.target === "server-now" ? realNow() : clockAt,
        database: databaseName,
        serviceDate: SERVICE_DAYS[databaseName] ?? "unknown",
        answeredBy: answeredByOf(conversation.target, day),
      },
      seed,
      exchanges,
    };
    writeFileSync(
      new URL(`${conversation.id}.json`, FIXTURE_DIRECTORY),
      `${JSON.stringify(fixture)}\n`,
    );
    const summary = run.results.map((result) =>
      result.ok ? `ok ${resultText(result).length}` : `error ${result.error.code}`,
    );
    process.stdout.write(`${conversation.id}: ${summary.join(", ")}\n`);
  }
} finally {
  for (const server of servers) server.kill();
}
process.exit(0);

import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { boardsFromEnv } from "./boards/config.ts";
import { clientClassesFromEnv } from "./client-limit.ts";
import { checkProductionSettings, readHost, readPort } from "./config.ts";
import { forecastsFromEnv } from "./forecasts/config.ts";
import { mapDataFromEnv, mapWorksFromEnv } from "./map-data/config.ts";
import { photosFromEnv } from "./photos/config.ts";
import { predictionsFromEnv } from "./predictions/config.ts";
import { readRouterConfig } from "./router/config.ts";
import { createRouterClient } from "./router/motis.ts";
import { readTrustedProxies } from "./search/client-address.ts";
import { searchFromEnv } from "./search/config.ts";
import { signalsFromEnv } from "./signals/config.ts";
import { withSignalFreshness } from "./signals/freshness.ts";
import { statsFromEnv } from "./stats/config.ts";
import { STATS_WARM_EVERY_MS } from "./stats/routes.ts";
import { statusFromEnv } from "./status/config.ts";
import { liveStoreFromEnv } from "./trains/valkey.ts";
import { identityFromEnv } from "./vehicle/config.ts";
import { mosmixFromEnv } from "./weather/mosmix-client.ts";

const VERSION = "0.0.0";
checkProductionSettings(process.env);
const port = readPort(process.env);
const hostname = readHost(process.env);
const routerConfig = readRouterConfig(process.env, VERSION);
const logger = { error: (line: string) => void process.stderr.write(`${line}\n`) };
const trains = liveStoreFromEnv(process.env, logger);
const search = searchFromEnv(process.env, logger);
const identity = identityFromEnv(process.env, VERSION, logger);
const photos = photosFromEnv(process.env, logger);
void photos?.warm();
const stats = statsFromEnv(process.env, logger);
const predictions = predictionsFromEnv(process.env, () => {
  const index = search?.current();
  if (!index) return null;
  return (stopPlaceId) => {
    const eva = index.station(stopPlaceId)?.eva;
    return eva ? Number(eva) : null;
  };
});
const signals = signalsFromEnv(process.env, logger);
const mapData = mapDataFromEnv(process.env, logger);
const mapWorks = mapWorksFromEnv(process.env, logger);
const mosmix = signals ? mosmixFromEnv(process.env, VERSION, logger) : undefined;
const boards = boardsFromEnv(process.env, logger, signals);
const forecasts = forecastsFromEnv(process.env, logger);
const status = withSignalFreshness(
  statusFromEnv(process.env, logger, trains),
  signals?.store,
  logger,
);
const trustedProxies = readTrustedProxies(process.env);
const clientClasses = clientClassesFromEnv(process.env);

const app = createApp({
  router: routerConfig && {
    client: createRouterClient(routerConfig),
    datasetTag: routerConfig.datasetTag,
    journeyOptions: routerConfig.journeyOptions,
  },
  trains,
  recordedTrains: boards?.recorded,
  recordedReads: boards?.reads,
  recordedHoldsDay: boards?.holdsDay,
  identity,
  photos,
  predictions,
  search,
  stats,
  statsWarmEveryMs: STATS_WARM_EVERY_MS,
  status,
  signals,
  mapData,
  mapWorks,
  mosmix,
  boards,
  forecasts,
  trustedProxies,
  clientClasses,
  version: VERSION,
});

serve({ fetch: app.fetch, port, hostname }, (info) => {
  process.stdout.write(`GerLines API listening on ${info.address} port ${info.port}\n`);
  if (!routerConfig) {
    process.stdout.write("ROUTER_BASE_URL is not set: journeys answer 503 not_configured\n");
  }
  if (!search) {
    process.stdout.write("SEARCH_DATABASE_URL is not set: search answers 503 not_configured\n");
  }
  if (!stats) {
    process.stdout.write("STATS_DATABASE_URL is not set: statistics answer 503 not_configured\n");
  }
  if (!status) {
    process.stdout.write(
      "No STATUS_, STATS_ or SEARCH_DATABASE_URL: data status answers 503 not_configured\n",
    );
  }
  if (!signals) {
    process.stdout.write(
      "No SIGNALS_, STATS_ or SEARCH_DATABASE_URL: signal and weather routes answer 503 not_configured\n",
    );
  }
  if (!boards) {
    process.stdout.write(
      "No BOARDS_, SEARCH_ or STATS_DATABASE_URL: boards and lines answer 503 not_configured\n",
    );
  }
  if (!forecasts.configured) {
    process.stdout.write(
      "FORECAST_ARTEFACTS_DIR is not set: weather-delay answers 503 not_configured\n",
    );
  }
  if (!photos) {
    process.stdout.write("PHOTO_DIR or VEHICLE_DATABASE_URL is not set: details keep photo null\n");
  }
  if (!predictions) {
    process.stdout.write("PREDICTION_TABLE is not set: details keep forecast null\n");
  }
  if (!trains) {
    process.stdout.write("VALKEY_URL is not set: train details answer 503 not_configured\n");
  }
});

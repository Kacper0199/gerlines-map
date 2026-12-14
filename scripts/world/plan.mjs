import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { PROVIDER_KEY_ENV } from "../../services/assistant/src/config.ts";

export const PORTS = { replay: 8798, api: 8797, assistant: 8921, web: 5950 };

const FILES = ["render", "report", "packs", "playback"];

// Reads world.json; its paths are relative to the folder it lies in.
export function parseWorld(value, folder) {
  if (!/^gerlines_world(_[a-z0-9]+)?$/.test(value.database ?? "")) {
    throw new Error("world.json must name a gerlines_world database");
  }
  if (!Number.isFinite(Date.parse(value.start ?? ""))) {
    throw new Error("world.json needs start, an ISO instant");
  }
  const paths = Object.fromEntries(
    FILES.map((key) => {
      if (typeof value[key] !== "string") throw new Error(`world.json needs ${key}`);
      return [key, resolve(folder, value[key])];
    }),
  );
  const router = value.router ?? null;
  if (router !== null && !/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(router)) {
    throw new Error("world.json's router must be an http address of 127.0.0.1");
  }
  return { database: value.database, start: value.start, router, ...paths };
}

export function databaseUrl(database, env) {
  const user = encodeURIComponent(env.POSTGRES_USER || "gerlines");
  const password = encodeURIComponent(env.POSTGRES_PASSWORD || "change-me-locally");
  return `postgres://${user}:${password}@127.0.0.1:${env.POSTGRES_PORT || "5433"}/${database}`;
}

const SHELL = ["PATH", "HOME", "USER", "TMPDIR", "LANG", "LC_ALL", "TZ"];

// What a child process gets of the shell's environment: never a key of .env.
export function shellEnv(env, more = []) {
  return Object.fromEntries(
    [...SHELL, ...more].flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])),
  );
}

const LOOPBACK = "127.0.0.1";

// Starts the services in order; one that read its clock from another at its own start is restarted with it.
export async function startInOrder(services, start) {
  const started = new Set();
  for (const service of services) {
    if (await start(service, started.has(service.clock))) started.add(service.name);
  }
}

// The processes of the world in start order: the replay is the clock the API reads at its start.
export function serviceCommands(world, { root, data, forecasts, env }) {
  const database = databaseUrl(world.database, env);
  // Database 3 of Valkey holds the world's train details, apart from a live engine's in database 0.
  const valkey = `redis://127.0.0.1:${env.VALKEY_PORT || "6379"}/3`;
  const urls = Object.fromEntries(
    Object.entries(PORTS).map(([name, port]) => [name, `http://127.0.0.1:${port}`]),
  );
  const services = [
    {
      name: "replay",
      url: urls.replay,
      health: `${urls.replay}/replay/state`,
      cwd: join(root, "services/live"),
      args: [
        ...["src/cli.ts", "replay", "--out", world.render, "--packs", world.packs],
        ...["--report", world.report, "--speed", "1", "--start", world.start],
        ...[
          "--loop",
          "--pack-sets",
          "--details",
          "--host",
          LOOPBACK,
          "--port",
          String(PORTS.replay),
          "--details-every",
          env.WORLD_DETAILS_SECONDS || "30",
        ],
      ],
      env: { DATABASE_URL: database, VALKEY_URL: valkey, LIVE_PLAYBACK_DIR: world.playback },
    },
    {
      name: "api",
      clock: "replay",
      url: urls.api,
      health: `${urls.api}/api/v1/status`,
      cwd: join(root, "apps/api"),
      args: ["--import", join(root, "scripts/world/clock-preload.mjs"), "src/server.ts"],
      env: {
        API_HOST: LOOPBACK,
        API_PORT: String(PORTS.api),
        WORLD_REPLAY_URL: urls.replay,
        SEARCH_DATABASE_URL: database,
        STATS_DATABASE_URL: database,
        STATUS_DATABASE_URL: database,
        SIGNALS_DATABASE_URL: database,
        BOARDS_DATABASE_URL: database,
        BOARDS_WARM_AT: world.start,
        BOARDS_OPENBOARDS: "",
        FORECAST_ARTEFACTS_DIR: forecasts,
        VEHICLE_DATABASE_URL: database,
        VALKEY_URL: valkey,
        ...(existsSync(join(data, "photos")) ? { PHOTO_DIR: join(data, "photos") } : {}),
        SEARCH_PLACES_FILE: join(data, "search/places-de.tsv"),
        ...(world.router === null
          ? {}
          : { ROUTER_BASE_URL: world.router, APP_NAME: "gerlines", APP_CONTACT: "local-world" }),
      },
    },
    {
      name: "assistant",
      url: urls.assistant,
      health: `${urls.assistant}/assistant/v1/capabilities`,
      cwd: join(root, "services/assistant"),
      args: ["src/main.ts"],
      // Recorded answers only: the empty key keeps a key of .env from ever being used here.
      env: {
        ASSISTANT_MODE: "recorded",
        ASSISTANT_HOST: LOOPBACK,
        ASSISTANT_PORT: String(PORTS.assistant),
        [PROVIDER_KEY_ENV]: "",
        GERLINES_API_URL: urls.api,
      },
    },
    {
      name: "web",
      url: urls.web,
      health: `${urls.web}/`,
      cwd: join(root, "apps/web"),
      args: [
        ...["node_modules/vite/bin/vite.js", "--host", LOOPBACK],
        ...["--port", String(PORTS.web), "--strictPort"],
      ],
      env: {
        LIVE_PROXY_TARGET: urls.replay,
        DETAIL_PROXY_TARGET: urls.api,
        ASSISTANT_PROXY_TARGET: urls.assistant,
      },
    },
  ];
  return services.map((service) => ({ ...service, env: { ...shellEnv(env), ...service.env } }));
}

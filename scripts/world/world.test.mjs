import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PROVIDER_KEY_ENV } from "../../services/assistant/src/config.ts";
import { syncArtefacts } from "./artefacts.mjs";
import { dateAt, followReplay, worldNow } from "./clock.mjs";
import { parseWorld, serviceCommands, startInOrder } from "./plan.mjs";

const STATE = { first: 1000, last: 1099, virtualNow: 1090, speed: 1 };

test("the world clock runs on from the instant the replay named", () => {
  assert.equal(worldNow(STATE, 5_000, 5_000), 1_090_000);
  assert.equal(worldNow(STATE, 5_000, 9_000), 1_094_000);
});

test("the world clock starts again at the first head, as a looping replay does", () => {
  assert.equal(worldNow(STATE, 0, 10_000), 1_000_000);
});

test("the world clock follows a pause, a seek and a new speed of the replay", async () => {
  let perf = 0;
  let answer = STATE;
  const follow = followReplay(
    { read: async () => answer, perf: () => perf, everyMs: 5_000, schedule: () => () => {} },
    STATE,
  );
  perf = 4_000;
  assert.equal(follow.now(), 1_094_000);
  answer = { ...STATE, virtualNow: 1020, speed: 0 };
  await follow.refresh();
  perf = 60_000;
  assert.equal(follow.now(), 1_020_000);
  answer = { ...STATE, virtualNow: 1030, speed: 2 };
  await follow.refresh();
  perf = 65_000;
  assert.equal(follow.now(), 1_040_000);
});

test("the world clock keeps its last state when the replay does not answer", async () => {
  let perf = 0;
  const follow = followReplay(
    {
      read: async () => {
        throw new Error("down");
      },
      perf: () => perf,
      everyMs: 5_000,
      schedule: () => () => {},
    },
    STATE,
  );
  await follow.refresh();
  perf = 2_000;
  assert.equal(follow.now(), 1_092_000);
});

test("the replaced Date changes only now", () => {
  const WorldDate = dateAt(() => 1_000);
  assert.equal(WorldDate.now(), 1_000);
  assert.equal(new WorldDate().getTime(), 1_000);
  assert.equal(new WorldDate("2026-11-13T16:00:00Z").toISOString(), "2026-11-13T16:00:00.000Z");
  assert.equal(WorldDate.parse("1970-01-01T00:00:01Z"), 1_000);
  assert.ok(new Date() instanceof WorldDate);
  assert.ok(new WorldDate() instanceof Date);
});

const WORLD = {
  database: "gerlines_world",
  render: "render",
  report: "render.json",
  packs: "packs",
  playback: "playback",
  start: "2026-11-13T16:00:00Z",
};

test("a world names its database, its files and a start instant", () => {
  assert.deepEqual(parseWorld(WORLD, "/data/world").render, "/data/world/render");
  assert.throws(() => parseWorld({ ...WORLD, database: "gerlines" }, "/w"), /gerlines_world/);
  assert.throws(() => parseWorld({ ...WORLD, start: "soon" }, "/w"), /start/);
  assert.equal(parseWorld(WORLD, "/w").router, null);
  assert.throws(() => parseWorld({ ...WORLD, router: "http://example.org:80" }, "/w"), /router/);
});

test("the API restarts with the replay it read its clock from, and only then", async () => {
  const services = serviceCommands(parseWorld(WORLD, "/w"), {
    root: "/repo",
    data: "/data",
    forecasts: "/f",
    env: {},
  });
  const restarted = async (ended) => {
    const list = [];
    await startInOrder(services, async ({ name }, restart) => {
      if (restart) list.push(name);
      return restart || ended.includes(name);
    });
    return list;
  };
  assert.deepEqual(await restarted(["replay"]), ["api"]);
  assert.deepEqual(await restarted(["web"]), []);
});

test("the API gets a router only when world.json names one", () => {
  const api = (router) =>
    serviceCommands(parseWorld({ ...WORLD, ...router }, "/w"), {
      root: "/repo",
      data: "/data",
      forecasts: "/f",
      env: {},
    })[1].env;
  assert.equal(api({}).ROUTER_BASE_URL, undefined);
  assert.equal(api({ router: "http://127.0.0.1:8092" }).ROUTER_BASE_URL, "http://127.0.0.1:8092");
});

test("the services use the world's database and never start the recorder", () => {
  const world = parseWorld(WORLD, "/data/world");
  const env = { POSTGRES_USER: "reader", POSTGRES_PORT: "5439" };
  const services = serviceCommands(world, { root: "/repo", data: "/data", forecasts: "/f", env });
  assert.deepEqual(
    services.map((service) => service.name),
    ["replay", "api", "assistant", "web"],
  );
  const [replay, api, assistant, web] = services;
  const database = new URL(api.env.SEARCH_DATABASE_URL);
  assert.deepEqual(
    [database.username, database.port, database.pathname],
    ["reader", "5439", "/gerlines_world"],
  );
  assert.ok(replay.args.includes("--details"));
  assert.ok(api.args.includes("--import"));
  assert.equal(web.env.LIVE_PROXY_TARGET, replay.url);
  assert.equal(web.env.DETAIL_PROXY_TARGET, api.url);
  assert.equal(api.env.BOARDS_WARM_AT, WORLD.start);
  assert.equal(assistant.env.ASSISTANT_MODE, "recorded");
  assert.equal(assistant.env[PROVIDER_KEY_ENV], "");
  assert.equal(web.env.ASSISTANT_PROXY_TARGET, assistant.url);
  assert.equal(api.env.FORECAST_ARTEFACTS_DIR, "/f");
  assert.ok(!JSON.stringify(services).includes("recorder"));
});

test("every service listens on loopback and gets no variable of the shell but the plain ones", () => {
  const env = {
    PATH: "/bin",
    HOME: "/home",
    API_HOST: "0.0.0.0",
    ASSISTANT_HOST: "0.0.0.0",
    DB_API_KEY: "key-of-db",
    API_ASSISTANT_KEY: "key-of-assistant",
    [PROVIDER_KEY_ENV]: "key-of-provider",
    NODE_OPTIONS: "--inspect=0.0.0.0",
  };
  const world = parseWorld(WORLD, "/data/world");
  const services = serviceCommands(world, { root: "/repo", data: "/data", forecasts: "/f", env });
  const [replay, api, assistant, web] = services;
  assert.equal(api.env.API_HOST, "127.0.0.1");
  assert.equal(assistant.env.ASSISTANT_HOST, "127.0.0.1");
  for (const { args } of [replay, web]) {
    assert.equal(args[args.indexOf("--host") + 1], "127.0.0.1");
  }
  for (const service of services) {
    assert.equal(service.env.PATH, "/bin");
    assert.equal(service.env.NODE_OPTIONS, undefined);
    assert.ok(!JSON.stringify(service.env).includes("key-of-"), service.name);
  }
  assert.equal(replay.env.SEARCH_DATABASE_URL, undefined);
  const start = readFileSync(new URL("./world.mjs", import.meta.url), "utf8");
  assert.ok(!start.includes("...process.env"));
});

test("only a forecast file with the registry's hash is copied, and it outlives a later change", () => {
  const folder = mkdtempSync(join(tmpdir(), "world-artefacts-"));
  const source = join(folder, "source.json");
  writeFileSync(source, "released");
  const sha256 = createHash("sha256").update("released").digest("hex");
  const registry = {
    entries: [
      { artefact: { path: "a/v1/a.json", sha256 } },
      { artefact: { path: "b/v1/b.json", sha256: "0".repeat(64) } },
      { artefact: null },
    ],
  };
  const options = { target: join(folder, "forecasts"), candidates: () => [source] };
  const expected = { held: ["a/v1/a.json"], missing: ["b/v1/b.json"] };
  assert.deepEqual(syncArtefacts(registry, options), expected);
  writeFileSync(source, "regenerated");
  assert.deepEqual(syncArtefacts(registry, options), expected);
  assert.equal(readFileSync(join(folder, "forecasts/a/v1/a.json"), "utf8"), "released");
});

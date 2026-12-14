#!/usr/bin/env node
// The local world: a recorded day shown as if live. Usage: node scripts/world/world.mjs up | status | down
// <data> is data/ of this checkout, or WORLD_DATA; the world is <data>/world/world.json, or WORLD_FILE, and its logs
// and pids lie in run/ beside that file. Never starts the recorder.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { syncArtefacts } from "./artefacts.mjs";
import { parseWorld, serviceCommands, shellEnv, startInOrder } from "./plan.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const data = resolve(process.env.WORLD_DATA || join(root, "data"));
const file = resolve(process.env.WORLD_FILE || join(data, "world/world.json"));
const folder = dirname(file);
const run = join(folder, "run");
const forecasts = join(folder, "forecasts");
const CONTAINERS = ["gerlines-db-1", "gerlines-valkey-1"];
const ROUTER_CONTAINER = "gerlines-router-1";

const pidFile = (name) => join(run, `${name}.pid`);
const say = (line) => process.stdout.write(`${line}\n`);

function docker(...args) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: shellEnv(process.env, ["DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"]),
  });
}

function dockerAnswers() {
  try {
    docker("info", "--format", "{{.ServerVersion}}");
    return true;
  } catch {
    return false;
  }
}

async function until(check, seconds, what) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(1000);
  }
  throw new Error(`${what} did not answer within ${seconds} s`);
}

async function healthy(url) {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(5000) })).status < 500;
  } catch {
    return false;
  }
}

// The pid of a service this script started, when that process still runs the same program.
function runningPid(service) {
  if (!existsSync(pidFile(service.name))) return null;
  const pid = Number(readFileSync(pidFile(service.name), "utf8"));
  if (!Number.isInteger(pid) || pid < 2) return null;
  try {
    const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    return service.args.every((arg) => command.includes(arg)) ? pid : null;
  } catch {
    return null;
  }
}

async function startContainers(router) {
  if (!dockerAnswers()) {
    say("starting Docker Desktop");
    execFileSync("open", ["-a", "Docker"]);
    await until(dockerAnswers, 180, "Docker");
  }
  docker("start", ...CONTAINERS);
  for (const name of CONTAINERS) {
    const state = () => docker("inspect", "--format", "{{.State.Health.Status}}", name).trim();
    await until(() => state() === "healthy", 120, name);
  }
  if (!router) return;
  try {
    docker("start", ROUTER_CONTAINER);
    await until(() => healthy(`${router}/api/v1/health`), 120, ROUTER_CONTAINER);
  } catch (error) {
    say(`journeys stay unavailable: ${error.message}`);
  }
}

async function stopService(service, pid) {
  process.kill(pid, "SIGTERM");
  await until(() => runningPid(service) === null, 30, `the end of ${service.name}`);
  say(`${service.name} stopped: its clock was the replay that ended`);
}

// True when the service was started, false when it ran already and `restart` is off.
async function startService(service, restart) {
  const pid = runningPid(service);
  if (pid !== null && restart) await stopService(service, pid);
  else if (pid !== null && (await healthy(service.health))) {
    say(`${service.name} already runs at ${service.url}`);
    return false;
  }
  if (await healthy(service.health)) {
    throw new Error(`${service.url} is taken by a process this script did not start`);
  }
  const log = openSync(join(run, `${service.name}.log`), "w");
  const child = spawn(process.execPath, service.args, {
    cwd: service.cwd,
    detached: true,
    stdio: ["ignore", log, log],
    env: service.env,
  });
  child.unref();
  let exited = false;
  child.on("exit", () => {
    exited = true;
  });
  writeFileSync(pidFile(service.name), String(child.pid));
  const answers = async () => {
    if (exited)
      throw new Error(`${service.name} ended at its start, see ${run}/${service.name}.log`);
    return healthy(service.health);
  };
  await until(answers, 120, `${service.name} (log ${run}/${service.name}.log)`);
  say(`${service.name} ${service.url}`);
  return true;
}

function services() {
  if (!existsSync(file))
    throw new Error(`${file} is missing: docs/runbooks/world.md builds a world`);
  const world = parseWorld(JSON.parse(readFileSync(file, "utf8")), folder);
  return serviceCommands(world, { root, forecasts, data, env: process.env });
}

function copyForecasts() {
  mkdirSync(forecasts, { recursive: true });
  const registryFile = join(root, "packages/schema/src/model-registry.json");
  const { held, missing } = syncArtefacts(JSON.parse(readFileSync(registryFile, "utf8")), {
    target: forecasts,
    candidates: (path) => [
      join(data, "predict/outlook/served", path),
      join(root, "apps/api/test/fixtures", basename(path)),
    ],
  });
  say(`forecast files: ${held.join(", ") || "none"}`);
  if (missing.length > 0) say(`no file with the registry's hash: ${missing.join(", ")}`);
}

async function up() {
  const list = services();
  mkdirSync(run, { recursive: true });
  copyForecasts();
  execFileSync("pnpm", ["--filter", "@gerlines/i18n", "compile"], {
    cwd: root,
    stdio: "inherit",
    env: shellEnv(process.env, ["PNPM_HOME"]),
  });
  await startContainers(list.find((service) => service.name === "api").env.ROUTER_BASE_URL);
  await startInOrder(list, startService);
  say(`open ${list.at(-1).url}/?replay=1`);
}

async function status() {
  let down = 0;
  for (const service of services()) {
    const ok = await healthy(service.health);
    if (!ok) down += 1;
    say(
      `${service.name} ${ok ? "up" : "down"} ${service.url} pid ${runningPid(service) ?? "none"}`,
    );
  }
  process.exitCode = down === 0 ? 0 : 1;
}

function down() {
  for (const service of services().reverse()) {
    const pid = runningPid(service);
    if (pid !== null) process.kill(pid, "SIGTERM");
    say(`${service.name} ${pid === null ? "was not running" : "stopped"}`);
  }
  say("the database and Valkey stay up");
}

const command = { up, status, down }[process.argv[2]];
if (!command) {
  say("Usage: node scripts/world/world.mjs up | status | down");
  process.exitCode = 2;
} else {
  try {
    await command();
  } catch (error) {
    process.stderr.write(`world: ${error.message}\n`);
    process.exitCode = 1;
  }
}

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Clock } from "../clock.ts";
import { silentLogger } from "../log.ts";
import { IndexSink } from "../recorder/index-sink.ts";
import { type RunnerContext, SourceRunner } from "../recorder/source-runner.ts";
import type { SourceDefinition } from "../sources.ts";
import { formatStatus, recorderStatus, sourceStatus } from "../status.ts";
import { STORAGE_FORMAT_VERSION } from "../storage/frame.ts";
import { TMP_DIR } from "../storage/paths.ts";
import { PayloadStore } from "../storage/payload-store.ts";
import { listSidecars, readFetchRecords } from "../storage/reader.ts";
import type { FetchRecord } from "../storage/sidecar.ts";
import { SITE_LIST_FORMAT, SITE_LIST_PATH } from "./observations.ts";
import { hazardSources } from "./sources.ts";
import { SharedBudget } from "./sweep.ts";
import { SweepRunner } from "./sweep-runner.ts";

const net = vi.hoisted(() => ({
  base: "",
  requested: [] as string[],
  lanes: [] as (string | undefined)[],
  slowMs: 0,
  onRequest: null as (() => void) | null,
}));

vi.mock("../fetch/http-fetch.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../fetch/http-fetch.ts")>();
  return {
    ...actual,
    fetchPayload: async (
      request: Parameters<typeof actual.fetchPayload>[0],
      clock: Parameters<typeof actual.fetchPayload>[1],
      signal?: AbortSignal,
    ) => {
      net.requested.push(request.url);
      net.onRequest?.();
      const url = new URL(request.url);
      const local = `${net.base}/${url.host}${url.pathname}${url.search}`;
      const result = await actual.fetchPayload({ ...request, url: local }, clock, signal);
      return net.slowMs > 0 ? { ...result, durationMs: net.slowMs } : result;
    },
  };
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-11-13T00:41:10Z");
const fixture = (name: string): Buffer =>
  readFileSync(new URL(`../../test/fixtures/hazards/${name}`, import.meta.url));
const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));
const sha256 = (body: Buffer) => createHash("sha256").update(body).digest("hex");

const A = "mow.DE-BW-HN-W282-20261112-001";
const B = "mow.DE-BW-HN-W282-20261112-000";
const NINA = "https://warnung.bund.de/api31/warnings/";
const DIFF = "https://opendata.dwd.de/weather/alerts/cap/COMMUNEUNION_DWD_DIFF/";

interface Reply {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body?: Buffer;
}

type Route = (path: string, request: IncomingMessage) => Reply | null;

let server: Server;
let route: Route = () => null;
const seen: { path: string; ifNoneMatch: string | undefined }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? "";
    seen.push({ path, ifNoneMatch: request.headers["if-none-match"] });
    const reply = route(path, request) ?? { status: 404 };
    response.writeHead(reply.status, reply.headers ?? {}).end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  net.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

let root = "";
let seed = "";
let now = START;
const clock: Clock = { now: () => now, sleep: async () => undefined };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-sweep-"));
  seed = await mkdtemp(join(tmpdir(), "gerlines-seed-"));
  await mkdir(join(root, TMP_DIR), { recursive: true });
  now = START;
  route = () => null;
  seen.length = 0;
  net.requested.length = 0;
  net.lanes.length = 0;
  net.slowMs = 0;
  net.onRequest = null;
});

afterEach(async () => {
  for (const created of opened.splice(0)) await created.close();
  await rm(root, { recursive: true, force: true });
  await rm(seed, { recursive: true, force: true });
});

function context(): RunnerContext {
  return {
    root,
    userAgent: "gerlines/0.1.0 (+test@example.org)",
    clock,
    random: () => 0,
    logger: silentLogger,
    index: new IndexSink(null, silentLogger),
    gate: {
      run: async (_provider, _signal, task, lane) => {
        net.lanes.push(lane);
        await task();
        return { ran: true };
      },
      pause: () => undefined,
    },
    isPaused: () => false,
    seedDir: seed,
    signal: new AbortController().signal,
  };
}

function source(id: string, change: Partial<SourceDefinition> = {}): SourceDefinition {
  const found = hazardSources({ seedDir: seed }).find((candidate) => candidate.id === id);
  if (!found) throw new Error(`no source ${id}`);
  return { ...found, ...change };
}

const opened: SweepRunner[] = [];

async function runner(id: string, change: Partial<SourceDefinition> = {}): Promise<SweepRunner> {
  const created = new SweepRunner(
    source(id, change),
    context(),
    "0199f000-0000-7000-8000-000000000002",
  );
  await created.init();
  opened.push(created);
  return created;
}

/** Writes a payload as the parent source's recorder would have stored it at `at`. */
async function recordParent(
  id: string,
  body: Buffer,
  at: number,
  url = "https://parent/",
): Promise<void> {
  const parent = source(id);
  const store = new PayloadStore({
    root,
    source: id,
    writer: "live",
    period: "day",
    contentType: parent.contentType,
  });
  const iso = new Date(at).toISOString();
  await store.storePayload(
    {
      v: STORAGE_FORMAT_VERSION,
      type: "fetch",
      source: id,
      run: "0199f000-0000-7000-8000-000000000001",
      writer: "live",
      url,
      method: "GET",
      startedAt: iso,
      observedAt: iso,
      durationMs: 5,
      status: 200,
      headers: {},
    },
    body,
    sha256(body),
    at,
  );
  await store.close();
}

async function records(id: string): Promise<FetchRecord[]> {
  return readFetchRecords(root, await listSidecars(root, id));
}

const detailReply = (id: string, ext: string): Reply =>
  ext === ".json"
    ? { status: 200, headers: { etag: `"${id}-json"` }, body: json({ identifier: id, info: [] }) }
    : {
        status: 200,
        headers: { etag: `"${id}-geo"` },
        body: json({ type: "FeatureCollection", features: [] }),
      };

function ninaRoute(overrides: Record<string, Reply> = {}): Route {
  return (path) => {
    const match = /^\/warnung\.bund\.de\/api31\/warnings\/(.+)(\.json|\.geojson)$/.exec(path);
    if (!match) return null;
    return overrides[`${match[1]}${match[2]}`] ?? detailReply(match[1] ?? "", match[2] ?? "");
  };
}

describe("NINA details follow the recorded map data", () => {
  it("fetches the detail and area of each id and version once, and nothing for a refused id", async () => {
    await recordParent(
      "nina-mowas-map",
      json([
        { id: A, version: 21 },
        { id: B, version: 21 },
        { id: "mow.a/../../../admin", version: 21 },
        { id: "mow.x?redirect=https://evil.example", version: 21 },
      ]),
      START - 2 * MINUTE,
    );
    route = ninaRoute();
    const first = await runner("nina-mowas-details");
    const outcome = await first.sweep();
    expect(outcome).toEqual({ fetched: 4, failed: 0, hostTrouble: false });
    expect(net.requested).toEqual([
      `${NINA}${A}.json`,
      `${NINA}${A}.geojson`,
      `${NINA}${B}.json`,
      `${NINA}${B}.geojson`,
    ]);
    const stored = await records("nina-mowas-details");
    expect(stored.map((record) => [record.outcome, record.provenance])).toEqual([
      ["stored", `nina-mowas-map ${A} version 21`],
      ["stored", `nina-mowas-map ${A} version 21`],
      ["stored", `nina-mowas-map ${B} version 21`],
      ["stored", `nina-mowas-map ${B} version 21`],
    ]);
    await first.sweep();
    const restarted = await runner("nina-mowas-details");
    await restarted.sweep();
    expect(net.requested).toHaveLength(4);
    const status = await sourceStatus(root, source("nina-mowas-details"), now, 1);
    expect(status.sweep).toMatchObject({ candidates: 4, done: 4, owed: 0, gaveUp: 0, refused: 2 });
    expect(status.condition).toBe("ok");
  });

  it("asks a new version of a known id conditionally and counts a 304 as done", async () => {
    await recordParent("nina-mowas-map", json([{ id: A, version: 21 }]), START - 10 * MINUTE);
    route = ninaRoute();
    await (await runner("nina-mowas-details")).sweep();
    await recordParent("nina-mowas-map", json([{ id: A, version: 22 }]), START - MINUTE);
    route = (path, request) =>
      request.headers["if-none-match"] ? { status: 304 } : ninaRoute()(path, request);
    await (await runner("nina-mowas-details")).sweep();
    expect(seen.slice(2).map((request) => request.ifNoneMatch)).toEqual([
      `"${A}-json"`,
      `"${A}-geo"`,
    ]);
    const outcomes = (await records("nina-mowas-details")).map((record) => record.outcome);
    expect(outcomes).toEqual(["stored", "stored", "not-modified", "not-modified"]);
  });

  it("keeps what it has not fetched across restarts and gives up after three failed tries", async () => {
    await recordParent("nina-mowas-map", json([{ id: A, version: 21 }]), START - MINUTE);
    route = ninaRoute({ [`${A}.json`]: { status: 500 } });
    for (let restart = 0; restart < 4; restart += 1) {
      now += 5 * MINUTE;
      await (await runner("nina-mowas-details")).sweep();
    }
    expect(net.requested).toEqual([
      `${NINA}${A}.json`,
      `${NINA}${A}.geojson`,
      `${NINA}${A}.json`,
      `${NINA}${A}.json`,
    ]);
    const status = await sourceStatus(root, source("nina-mowas-details"), now, 1);
    expect(status.sweep).toMatchObject({ done: 1, owed: 0, gaveUp: 1 });
  });

  it("never follows a redirect, whatever host it names", async () => {
    await recordParent("nina-mowas-map", json([{ id: A, version: 21 }]), START - MINUTE);
    route = ninaRoute({
      [`${A}.json`]: { status: 302, headers: { location: "https://evil.example/steal" } },
      [`${A}.geojson`]: { status: 301, headers: { location: `${net.base}/warnung.bund.de/x` } },
    });
    await (await runner("nina-mowas-details")).sweep();
    expect(net.requested).toEqual([`${NINA}${A}.json`, `${NINA}${A}.geojson`]);
    expect(seen.map((request) => request.path)).toEqual([
      `/warnung.bund.de/api31/warnings/${A}.json`,
      `/warnung.bund.de/api31/warnings/${A}.geojson`,
    ]);
    const failed = await records("nina-mowas-details");
    expect(failed.map((record) => [record.outcome, record.error])).toEqual([
      ["http-error", "HTTP 302: redirect not followed"],
      ["http-error", "HTTP 301: redirect not followed"],
    ]);
  });

  it("follows one hop only to the archive URL of the same id, as NINA answers for a cancelled warning", async () => {
    const archive = "https://warnung.bund.de/api31/archive/alerts/";
    await recordParent(
      "nina-mowas-map",
      json([
        { id: A, version: 21 },
        { id: B, version: 21 },
      ]),
      START - MINUTE,
    );
    route = (path, request) => {
      if (path === `/warnung.bund.de/api31/warnings/${A}.json`) {
        return { status: 302, headers: { location: `${archive}${A}?contentType=json` } };
      }
      if (path === `/warnung.bund.de/api31/warnings/${A}.geojson`) {
        return { status: 302, headers: { location: `${archive}${A}?contentType=geojson` } };
      }
      if (path === `/warnung.bund.de/api31/warnings/${B}.json`) {
        return { status: 302, headers: { location: `${archive}${A}?contentType=json` } };
      }
      if (path === `/warnung.bund.de/api31/archive/alerts/${A}?contentType=json`) {
        return { status: 200, body: json({ identifier: A, msgType: "Cancel", info: [] }) };
      }
      if (path === `/warnung.bund.de/api31/archive/alerts/${A}?contentType=geojson`) {
        return { status: 200, body: json({ type: "FeatureCollection", features: [] }) };
      }
      return ninaRoute()(path, request);
    };
    await (await runner("nina-mowas-details")).sweep();
    expect(net.requested).toEqual([
      `${NINA}${A}.json`,
      `${archive}${A}?contentType=json`,
      `${NINA}${A}.geojson`,
      `${archive}${A}?contentType=geojson`,
      `${NINA}${B}.json`,
      `${NINA}${B}.geojson`,
    ]);
    const outcomes = (await records("nina-mowas-details")).map((record) => record.outcome);
    expect(outcomes).toEqual([
      "redirect",
      "stored",
      "redirect",
      "stored",
      "http-error",
      "unchanged",
    ]);
    await (await runner("nina-mowas-details")).sweep();
    expect(net.requested.slice(6)).toEqual([`${NINA}${B}.json`]);
    const status = await sourceStatus(root, source("nina-mowas-details"), now, 1);
    expect(status.sweep).toMatchObject({ candidates: 4, done: 3, owed: 1 });
  });

  it("ends a sweep after three host failures in a row, while the map source keeps recording", async () => {
    const warnings = ["0", "1", "2", "3", "4"].map((n) => ({ id: `mow.DE-X-${n}`, version: 21 }));
    await recordParent("nina-mowas-map", json(warnings), START - MINUTE);
    route = (path) => {
      if (path === "/warnung.bund.de/api31/mowas/mapData.json") {
        return { status: 200, body: json(warnings) };
      }
      return path.includes("/warnings/") ? { status: 503 } : null;
    };
    const outcome = await (await runner("nina-mowas-details")).sweep();
    expect(outcome).toEqual({ fetched: 3, failed: 3, hostTrouble: true });
    const map = new SourceRunner(
      source("nina-mowas-map"),
      context(),
      "0199f000-0000-7000-8000-000000000003",
    );
    await map.init();
    await map.attempt();
    const mapRecords = await records("nina-mowas-map");
    expect(mapRecords.at(-1)?.outcome).toBe("unchanged");
  });

  it("reads only valid map payloads: an invalid one names no id", async () => {
    const parent = source("nina-mowas-map");
    const store = new PayloadStore({
      root,
      source: parent.id,
      writer: "live",
      period: "day",
      contentType: parent.contentType,
    });
    const body = json([{ id: A, version: 21 }]);
    const iso = new Date(START - MINUTE).toISOString();
    await store.storePayload(
      {
        v: STORAGE_FORMAT_VERSION,
        type: "fetch",
        source: parent.id,
        run: "0199f000-0000-7000-8000-000000000001",
        writer: "live",
        url: "https://parent/",
        method: "GET",
        startedAt: iso,
        observedAt: iso,
        durationMs: 5,
        status: 200,
        headers: {},
        outcome: "invalid",
        error: "test",
      },
      body,
      sha256(body),
      START - MINUTE,
    );
    await store.close();
    route = ninaRoute();
    await (await runner("nina-mowas-details")).sweep();
    expect(net.requested).toEqual([]);
  });

  it("calls the follower stale only when an owed fetch waits longer than its limit, never for quiet hours", async () => {
    route = ninaRoute();
    await (await runner("nina-mowas-details")).sweep();
    now += 12 * HOUR;
    const quiet = await sourceStatus(root, source("nina-mowas-details"), now, 1);
    expect(quiet.condition).toBe("ok");
    expect(quiet.openGap).toBeNull();
    await recordParent("nina-mowas-map", json([{ id: A, version: 21 }]), now - 31 * MINUTE);
    const behind = await sourceStatus(root, source("nina-mowas-details"), now, 1);
    expect(behind.condition).toBe("stale");
    expect(behind.stale).toMatch(/owed fetch has waited 1860 s/);
    expect(behind.staleAfterSeconds).toBe(1800);
  });
});

const DIFF_DE = "Z_CAP_C_EDZW_20261112233735_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_DE.zip";
const DIFF_EN = "Z_CAP_C_EDZW_20261112233736_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_EN.zip";

function diffRoute(): Route {
  return (path) => {
    if (!path.startsWith("/opendata.dwd.de/weather/alerts/cap/COMMUNEUNION_DWD_DIFF/Z_CAP"))
      return null;
    if (path.endsWith(DIFF_DE))
      return { status: 200, body: fixture("dwd-cap-diff-de-20261112233735.zip") };
    if (path.endsWith(DIFF_EN))
      return { status: 200, body: fixture("dwd-cap-diff-en-20261112233736.zip") };
    return { status: 200, body: fixture("dwd-cap-diff-de-empty-20261112235900.zip") };
  };
}

function bigListing(files: number): Buffer {
  const lines = Array.from({ length: files }, (_, n) => {
    const stamp = new Date(Date.parse("2026-11-11T00:00:00Z") + n * 1000)
      .toISOString()
      .replace(/[-:T]/g, "")
      .slice(0, 14);
    return `<a href="Z_CAP_C_EDZW_${stamp}_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_DE.zip">x</a> 11-Nov-2026 00:00:00 22`;
  });
  return Buffer.from(
    fixture("dwd-cap-diff-listing-trimmed.html")
      .toString("utf8")
      .replace("</pre>", `${lines.join("\n")}\n</pre>`),
  );
}

describe("DWD DIFF files follow the recorded folder listing", () => {
  it("fetches every German and English file of the newest listing once, oldest first", async () => {
    await recordParent(
      "dwd-cap-diff-listing",
      fixture("dwd-cap-diff-listing-trimmed.html"),
      START - MINUTE,
    );
    route = diffRoute();
    await (await runner("dwd-cap-diff")).sweep();
    expect(net.requested.map((url) => url.replace(DIFF, ""))).toEqual([
      DIFF_DE,
      DIFF_EN,
      "Z_CAP_C_EDZW_20261112235900_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_DE.zip",
      "Z_CAP_C_EDZW_20261112235901_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_EN.zip",
    ]);
    const outcomes = (await records("dwd-cap-diff")).map((record) => record.outcome);
    expect(outcomes).toEqual(["stored", "stored", "stored", "unchanged"]);
    await (await runner("dwd-cap-diff")).sweep();
    expect(net.requested).toHaveLength(4);
  });

  it("cannot fill the disk from a folder that suddenly lists 5,000 files: 120 a sweep, 1,000 a day", async () => {
    await recordParent("dwd-cap-diff-listing", bigListing(5_000), START - MINUTE);
    route = diffRoute();
    const sweeps: number[] = [];
    for (let sweep = 0; sweep < 10; sweep += 1) {
      const before = net.requested.length;
      await (await runner("dwd-cap-diff")).sweep();
      sweeps.push(net.requested.length - before);
      now += 10 * MINUTE;
    }
    expect(sweeps).toEqual([120, 120, 120, 120, 120, 120, 120, 120, 40, 0]);
    const status = await sourceStatus(root, source("dwd-cap-diff"), now, 1);
    expect(status.sweep).toMatchObject({ todayRequests: 1_000, maxPerDay: 1_000, owed: 4_004 });
  }, 60_000);

  it("stops at the daily byte cap", async () => {
    await recordParent(
      "dwd-cap-diff-listing",
      fixture("dwd-cap-diff-listing-trimmed.html"),
      START - MINUTE,
    );
    route = diffRoute();
    const capped = source("dwd-cap-diff");
    const sweep = capped.sweep;
    if (!sweep) throw new Error("no sweep");
    await (await runner("dwd-cap-diff", { sweep: { ...sweep, maxBytesPerDay: 3_000 } })).sweep();
    expect(net.requested).toHaveLength(2);
  });
});

async function writeSites(groups: Record<string, string[]>): Promise<void> {
  const path = join(seed, SITE_LIST_PATH);
  await mkdir(dirname(path), { recursive: true });
  const full = { temperature: [], precipitation: [], wind: [], gust: [], ...groups };
  await writeFile(
    path,
    JSON.stringify({
      format: SITE_LIST_FORMAT,
      producedAt: "2026-11-13T00:30:00Z",
      source: "test",
      groups: full,
    }),
  );
}

function observationRoute(overrides: Record<string, Reply> = {}): Route {
  return (path, request) => {
    const match = /10minutenwerte_TU_(\d{5})_now\.zip$/.exec(path);
    if (!match) return null;
    const site = match[1] ?? "";
    const override = overrides[site];
    if (override) return override;
    const etag = `"tu-${site}"`;
    if (request.headers["if-none-match"] === etag) return { status: 304, headers: { etag } };
    const body = Buffer.from(
      fixture("dwd-obs-tu-00433-now.zip").toString("latin1").replaceAll("00433", site),
      "latin1",
    );
    return { status: 200, headers: { etag }, body };
  };
}

describe("DWD 10-minute observations sweep the listed sites", () => {
  it("is not configured without a site list: no request, and status says so", async () => {
    route = observationRoute();
    const created = await runner("dwd-obs-temperature-now");
    expect(await created.sweep()).toEqual({ fetched: 0, failed: 0, hostTrouble: false });
    expect(net.requested).toEqual([]);
    const status = await recorderStatus(root, [source("dwd-obs-temperature-now")], now);
    expect(status.sources[0]?.condition).toBe("not-configured");
    expect(formatStatus(status)).toContain(
      `dwd-obs-temperature-now (every 21600 s, stale after 64800 s): NOT CONFIGURED, not configured: no site list at ${SITE_LIST_PATH} in the seed folder`,
    );
  });

  it("fetches each site once a slot, resumes a cut sweep after a restart, and asks conditionally in the next slot", async () => {
    await writeSites({ temperature: ["00433", "00427", "01766"] });
    route = observationRoute({ "01766": { status: 500 } });
    await (await runner("dwd-obs-temperature-now")).sweep();
    route = observationRoute();
    const restarted = await runner("dwd-obs-temperature-now");
    expect(await restarted.firstDue(now)).toBe(now);
    await restarted.sweep();
    await restarted.sweep();
    expect(net.requested.map((url) => url.split("/").at(-1))).toEqual([
      "10minutenwerte_TU_00427_now.zip",
      "10minutenwerte_TU_00433_now.zip",
      "10minutenwerte_TU_01766_now.zip",
      "10minutenwerte_TU_01766_now.zip",
    ]);
    now += 6 * HOUR;
    await (await runner("dwd-obs-temperature-now")).sweep();
    expect(seen.slice(4).map((request) => request.ifNoneMatch)).toEqual([
      '"tu-00427"',
      '"tu-00433"',
      '"tu-01766"',
    ]);
    const outcomes = (await records("dwd-obs-temperature-now")).map((record) => record.outcome);
    expect(outcomes).toEqual([
      "stored",
      "stored",
      "http-error",
      "stored",
      "not-modified",
      "not-modified",
      "not-modified",
    ]);
  });

  it("asks without conditions after an invalid body, so an error page lends no validator", async () => {
    await writeSites({ temperature: ["00433"] });
    route = observationRoute({
      "00433": {
        status: 200,
        headers: { etag: '"maintenance"' },
        body: Buffer.from("<html>maintenance</html>"),
      },
    });
    await (await runner("dwd-obs-temperature-now")).sweep();
    now += 6 * HOUR;
    route = observationRoute();
    await (await runner("dwd-obs-temperature-now")).sweep();
    expect(seen.map((request) => request.ifNoneMatch)).toEqual([undefined, undefined]);
    const outcomes = (await records("dwd-obs-temperature-now")).map((record) => record.outcome);
    expect(outcomes).toEqual(["invalid", "stored"]);
  });

  it("ends a sweep after five host failures in a row and backs off", async () => {
    await writeSites({
      temperature: ["00001", "00002", "00003", "00004", "00005", "00006", "00007"],
    });
    route = (path) => (path.includes("10minutenwerte_TU_") ? { status: 500 } : null);
    const created = await runner("dwd-obs-temperature-now");
    expect(await created.sweep()).toEqual({ fetched: 5, failed: 5, hostTrouble: true });
    expect(net.requested).toHaveLength(5);
  });

  it("loses no site when two sweeps in a row fail: the next slot asks every site again", async () => {
    const listed = ["00001", "00002", "00003"];
    await writeSites({ temperature: listed });
    route = (path) => (path.includes("10minutenwerte_TU_") ? { status: 503 } : null);
    for (let slot = 0; slot < 2; slot += 1) {
      await (await runner("dwd-obs-temperature-now")).sweep();
      now += 6 * HOUR;
    }
    route = observationRoute();
    await (await runner("dwd-obs-temperature-now")).sweep();
    const stored = (await records("dwd-obs-temperature-now")).filter(
      (record) => record.outcome === "stored",
    );
    expect(stored.map((record) => record.url.slice(-16, -8))).toEqual(
      listed.map((site) => `TU_${site}`),
    );
    const status = await sourceStatus(root, source("dwd-obs-temperature-now"), now, 2);
    expect(status.sweep).toMatchObject({ candidates: 3, done: 3, owed: 0 });
  });
});

describe("lane, slow answers, wall time, retries, budget", () => {
  it("asks every sweep request through the hazard lane", async () => {
    await recordParent("nina-mowas-map", json([{ id: A, version: 21 }]), START - MINUTE);
    route = ninaRoute();
    await (await runner("nina-mowas-details")).sweep();
    expect(net.lanes).toEqual(["hazards", "hazards"]);
  });

  it("counts answers slower than 10 s toward the failure streak, so a slow host ends the sweep", async () => {
    await writeSites({
      temperature: ["00001", "00002", "00003", "00004", "00005", "00006", "00007"],
    });
    route = observationRoute();
    net.slowMs = 10_001;
    expect(await (await runner("dwd-obs-temperature-now")).sweep()).toEqual({
      fetched: 5,
      failed: 0,
      hostTrouble: true,
    });
  });

  it("stops a sweep at its wall time; the next sweep resumes from the records", async () => {
    const lines = Array.from(
      { length: 20 },
      (_, n) =>
        `<a href="Z_CAP_C_EDZW_202611122${String(n).padStart(5, "0")}_PVW_DIFFERENCE_PREMIUMDWD_COMMUNEUNION_DE.zip">x</a>`,
    );
    const listing = fixture("dwd-cap-diff-listing-trimmed.html")
      .toString("utf8")
      .replace("</pre>", `${lines.join("\n")}\n</pre>`);
    await recordParent("dwd-cap-diff-listing", Buffer.from(listing), START - MINUTE);
    route = diffRoute();
    net.onRequest = () => {
      now += MINUTE;
    };
    await (await runner("dwd-cap-diff")).sweep();
    expect(net.requested).toHaveLength(8);
    await (await runner("dwd-cap-diff")).sweep();
    expect(new Set(net.requested).size).toBe(16);
  });

  it("asks what a slot still owes again 30 and 60 minutes later, whatever failed, then waits for the next slot", async () => {
    await writeSites({ temperature: ["00427", "00433"] });
    route = observationRoute({ "00433": { status: 404 } });
    const created = await runner("dwd-obs-temperature-now");
    const done = { fetched: 2, failed: 1, hostTrouble: false };
    await created.sweep();
    expect(await created.dueAfter(done, now)).toBe(now + 30 * MINUTE);
    now += 30 * MINUTE;
    await created.sweep();
    expect(await created.dueAfter(done, now)).toBe(now + 30 * MINUTE);
    now += 30 * MINUTE;
    await created.sweep();
    const nextSlot = Date.parse("2026-11-13T06:41:00Z");
    expect(await created.dueAfter(done, now)).toBeGreaterThanOrEqual(nextSlot);
    expect(net.requested.filter((url) => url.includes("00433"))).toHaveLength(3);
  });

  it("does not end a source whose plan fails at start: it waits for the next slot", async () => {
    const failing = source("dwd-obs-temperature-now");
    const sweep = failing.sweep;
    if (!sweep) throw new Error("no sweep");
    const created = await runner("dwd-obs-temperature-now", {
      sweep: {
        ...sweep,
        plan: async () => {
          throw new Error("parent segment unreadable");
        },
      },
    });
    const due = await created.firstDue(now);
    expect(due).toBeGreaterThan(now);
    expect(due).toBeLessThanOrEqual(Date.parse("2026-11-13T06:41:30Z"));
  });

  it("shares one daily count among the observation groups, also after the site list is replaced", async () => {
    const budget = new SharedBudget(5, ["dwd-obs-temperature-now", "dwd-obs-wind-now"]);
    const capped = (id: string) => {
      const sweep = source(id).sweep;
      if (!sweep) throw new Error("no sweep");
      return { sweep: { ...sweep, budget, maxPerDay: 5 } };
    };
    await writeSites({ temperature: ["00001", "00002", "00003"], wind: ["00001", "00002"] });
    route = (path, request) => {
      if (path.includes("10minutenwerte_wind_")) return { status: 200, body: Buffer.from("x") };
      return observationRoute()(path, request);
    };
    const temperature = await runner("dwd-obs-temperature-now", capped("dwd-obs-temperature-now"));
    const wind = await runner("dwd-obs-wind-now", capped("dwd-obs-wind-now"));
    await temperature.sweep();
    await writeSites({ temperature: [], wind: ["00001", "00002", "00003", "00004"] });
    await wind.sweep();
    expect(net.requested).toHaveLength(5);
    const fresh = new SharedBudget(5, budget.sources);
    const afterRestart = (id: string) => ({ sweep: { ...capped(id).sweep, budget: fresh } });
    await runner("dwd-obs-temperature-now", afterRestart("dwd-obs-temperature-now"));
    const restarted = await runner("dwd-obs-wind-now", afterRestart("dwd-obs-wind-now"));
    await restarted.sweep();
    expect(net.requested).toHaveLength(5);
  });

  it("counts a redirect hop when it sizes a batch", async () => {
    await recordParent(
      "nina-mowas-map",
      json([
        { id: A, version: 21 },
        { id: B, version: 21 },
      ]),
      START - MINUTE,
    );
    route = ninaRoute();
    const sweep = source("nina-mowas-details").sweep;
    if (!sweep) throw new Error("no sweep");
    await (await runner("nina-mowas-details", { sweep: { ...sweep, maxPerSweep: 3 } })).sweep();
    expect(net.requested).toEqual([`${NINA}${A}.json`]);
  });

  it("calls a periodic sweep stale when it still owes items two hours after its slot began", async () => {
    await writeSites({ temperature: ["00427", "00433"] });
    route = observationRoute({ "00433": { status: 500 } });
    await (await runner("dwd-obs-temperature-now")).sweep();
    const early = await sourceStatus(root, source("dwd-obs-temperature-now"), now, 1);
    expect(early.condition).not.toBe("stale");
    now = Date.parse("2026-11-13T02:42:00Z");
    const late = await sourceStatus(root, source("dwd-obs-temperature-now"), now, 1);
    expect(late.condition).toBe("stale");
    expect(late.stale).toBe("1 items still owed 7260 s after their slot began");
  });
});

describe("SweepRunner loop and its store", () => {
  it("keeps the error that ended the loop when closing the store fails too, and logs the close failure", async () => {
    const logged: string[] = [];
    const subject = new SweepRunner(
      source("nina-mowas-details"),
      {
        ...context(),
        clock: { now: () => START, sleep: () => Promise.reject(new Error("sleep failed")) },
        logger: { log: (_level, message) => logged.push(message) },
      },
      "0199f000-0000-7000-8000-000000000002",
    );
    await subject.init();
    const close = subject.close.bind(subject);
    subject.close = async () => {
      await close();
      throw new Error("close failed");
    };
    await expect(subject.loop()).rejects.toThrow("sleep failed");
    expect(logged).toContain("store close failed after the loop failed");
  });
});

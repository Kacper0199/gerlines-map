import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { systemClock } from "../clock.ts";
import { silentLogger } from "../log.ts";
import { IndexSink } from "../recorder/index-sink.ts";
import { type RunnerContext, SourceRunner } from "../recorder/source-runner.ts";
import type { SourceDefinition } from "../sources.ts";
import { sourceStatus } from "../status.ts";
import { TMP_DIR } from "../storage/paths.ts";
import { listSidecars, readFetchRecords, readSegmentPayloads } from "../storage/reader.ts";
import {
  heatIndexProblem,
  lhpCollectionProblem,
  ninaMapDataProblem,
  pegelonlineProblem,
  zipMemberNames,
  zipProblem,
} from "./contract.ts";
import { type HazardSourceId, hazardSources } from "./sources.ts";

type DocumentSourceId = Exclude<
  HazardSourceId,
  "nina-mowas-details" | "nina-police-details" | "dwd-cap-diff" | `dwd-obs-${string}`
>;

const FIXTURES: Readonly<Record<DocumentSourceId, string>> = {
  "dwd-cap-warnings-de": "dwd-cap-communeunion-de-2-alerts.zip",
  "dwd-cap-warnings-en": "dwd-cap-communeunion-en-2-alerts.zip",
  "nina-mowas-map": "nina-mowas-mapdata-synthetic.json",
  "nina-police-map": "nina-police-mapdata-synthetic.json",
  "lhp-flood-gauges": "lhp-stations-3-gauges.geojson",
  "lhp-flood-alerts": "lhp-alerts-empty.geojson",
  "pegelonline-water-levels": "pegelonline-stations-3-gauges.json",
  "dwd-heat-index": "dwd-heat-index-2-cities.json",
  "dwd-cap-diff-listing": "dwd-cap-diff-listing-trimmed.html",
};

/** The sources fetched one URL a slot; the sweep sources have their own tests (`sweep-runner.test.ts`). */
const documentSources = () => hazardSources().filter((source) => !source.sweep);

const fixture = (name: string): Buffer =>
  readFileSync(new URL(`../../test/fixtures/hazards/${name}`, import.meta.url));

const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));

/** Little-endian bytes of a zip end-of-central-directory record for `entries` entries. */
function endRecord(entries: number, cdSize: number, cdOffset: number): Buffer {
  const record = Buffer.alloc(22);
  record.writeUInt32LE(0x06054b50, 0);
  record.writeUInt16LE(entries, 8);
  record.writeUInt16LE(entries, 10);
  record.writeUInt32LE(cdSize, 12);
  record.writeUInt32LE(cdOffset, 16);
  return record;
}

describe("zipProblem", () => {
  const de = fixture(FIXTURES["dwd-cap-warnings-de"]);

  it("accepts the recorded CAP snapshots in German and English and an empty archive", () => {
    expect(zipProblem(de, ".xml")).toBeNull();
    expect(zipProblem(fixture(FIXTURES["dwd-cap-warnings-en"]), ".xml")).toBeNull();
    expect(zipProblem(endRecord(0, 0, 0), ".xml")).toBeNull();
  });

  it("names the members of an archive it accepts, and none of one it refuses", () => {
    expect(zipMemberNames(de)).toHaveLength(2);
    expect(zipMemberNames(endRecord(0, 0, 0))).toEqual([]);
    expect(zipMemberNames(de.subarray(0, 600))).toEqual([]);
  });

  it("rejects an error page, a cut download and a foreign member", () => {
    expect(zipProblem(Buffer.from("<html><title>404 Not Found</title></html>"), ".xml")).toMatch(
      /not a zip archive/,
    );
    expect(zipProblem(de.subarray(0, de.length - 30), ".xml")).toMatch(/end of central directory/);
    expect(zipProblem(de.subarray(0, 600), ".xml")).toMatch(/end of central directory/);
    expect(zipProblem(de, ".json")).toMatch(/member .*\.DEU\.xml does not end with \.json/);
    const lying = Buffer.concat([de.subarray(0, de.length - 22), endRecord(5, 400, 10)]);
    expect(zipProblem(lying, ".xml")).toMatch(/central directory/);
  });
});

describe("ninaMapDataProblem", () => {
  it("accepts the map data shape and an empty list", () => {
    expect(ninaMapDataProblem(fixture(FIXTURES["nina-mowas-map"]))).toBeNull();
    expect(ninaMapDataProblem(fixture(FIXTURES["nina-police-map"]))).toBeNull();
    expect(ninaMapDataProblem(json([]))).toBeNull();
  });

  it("rejects anything but a list of warnings with id and version", () => {
    expect(ninaMapDataProblem(json({ warnings: [] }))).toMatch(/not a JSON array/);
    expect(ninaMapDataProblem(json([{ id: "mow.x" }]))).toMatch(/item 0 .*version/);
    expect(ninaMapDataProblem(json([{ id: "", version: 1 }]))).toMatch(/item 0 .*id/);
    expect(ninaMapDataProblem(Buffer.from("[{"))).toMatch(/not JSON/);
  });
});

describe("lhpCollectionProblem", () => {
  it("accepts the gauge and alert collections with their update time", () => {
    expect(lhpCollectionProblem(fixture(FIXTURES["lhp-flood-gauges"]))).toBeNull();
    expect(lhpCollectionProblem(fixture(FIXTURES["lhp-flood-alerts"]))).toBeNull();
  });

  it("rejects an error status and a collection without the time the attribution needs", () => {
    const gauges = JSON.parse(fixture(FIXTURES["lhp-flood-gauges"]).toString("utf8"));
    expect(lhpCollectionProblem(json({ ...gauges, status: "error" }))).toMatch(/status error/);
    expect(lhpCollectionProblem(json({ ...gauges, updated: undefined }))).toMatch(/updated/);
    expect(lhpCollectionProblem(json({ ...gauges, features: null }))).toMatch(/features/);
    expect(lhpCollectionProblem(json([]))).toMatch(/FeatureCollection/);
  });
});

describe("pegelonlineProblem", () => {
  const stations = JSON.parse(fixture(FIXTURES["pegelonline-water-levels"]).toString("utf8"));

  it("accepts gauges that carry their current water level", () => {
    expect(pegelonlineProblem(fixture(FIXTURES["pegelonline-water-levels"]))).toBeNull();
  });

  it("rejects the station list without time series that the A2 URL returned, and an empty list", () => {
    const bare = stations.map(({ timeseries: _, ...station }: Record<string, unknown>) => station);
    expect(pegelonlineProblem(json(bare))).toMatch(/no station carries a current measurement/);
    expect(pegelonlineProblem(json([]))).toMatch(/no stations/);
    expect(pegelonlineProblem(json({ stations }))).toMatch(/not a JSON array/);
    expect(pegelonlineProblem(json([{ ...stations[0], uuid: 7 }]))).toMatch(/item 0 .*uuid/);
  });
});

describe("heatIndexProblem", () => {
  it("accepts the thermal hazard index", () => {
    expect(heatIndexProblem(fixture(FIXTURES["dwd-heat-index"]))).toBeNull();
  });

  it("rejects a document without its update time or city list", () => {
    const heat = JSON.parse(fixture(FIXTURES["dwd-heat-index"]).toString("utf8"));
    expect(heatIndexProblem(json({ ...heat, content: undefined }))).toMatch(/content/);
    expect(heatIndexProblem(json({ ...heat, last_update: 5 }))).toMatch(/last_update/);
    expect(heatIndexProblem(json([heat]))).toMatch(/not a JSON object/);
  });
});

describe("hazard feeds through the recorder", () => {
  let server: Server;
  let base = "";
  let root = "";
  const created: SourceRunner[] = [];
  let mode: "fixture" | "no-etag" | "maintenance" | "maintenance-etag" = "fixture";
  const ifNoneMatch: (string | undefined)[] = [];

  const etagOf = (id: string) => (id.startsWith("lhp-") ? `lhp${id.length}` : `"${id}-1"`);

  function answer(request: IncomingMessage): {
    status: number;
    headers: Record<string, string>;
    body?: Buffer;
  } {
    const id = (request.url ?? "").slice(1) as DocumentSourceId;
    const name = FIXTURES[id];
    if (!name) return { status: 404, headers: {} };
    if (mode === "maintenance") {
      return { status: 200, headers: { "content-type": "text/html" }, body: Buffer.from("<html>") };
    }
    if (mode === "maintenance-etag") {
      const etag = '"maintenance-1"';
      const lastModified = "Thu, 12 Nov 2026 18:00:00 GMT";
      ifNoneMatch.push(request.headers["if-none-match"]);
      if (
        request.headers["if-none-match"] === etag ||
        request.headers["if-modified-since"] === lastModified
      ) {
        return { status: 304, headers: { etag } };
      }
      const headers = { "content-type": "text/html", etag, "last-modified": lastModified };
      return { status: 200, headers, body: Buffer.from("<html>maintenance</html>") };
    }
    if (mode === "no-etag") return { status: 200, headers: {}, body: fixture(name) };
    const etag = etagOf(id);
    ifNoneMatch.push(request.headers["if-none-match"]);
    if (request.headers["if-none-match"] === etag) return { status: 304, headers: { etag } };
    return { status: 200, headers: { etag }, body: fixture(name) };
  }

  beforeAll(async () => {
    server = createServer((request, response) => {
      const { status, headers, body } = answer(request);
      response.writeHead(status, headers).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "gerlines-hazards-"));
    await mkdir(join(root, TMP_DIR), { recursive: true });
    mode = "fixture";
    ifNoneMatch.length = 0;
  });

  afterEach(async () => {
    await Promise.all(created.splice(0).map((runner) => runner.close()));
    await rm(root, { recursive: true, force: true });
  });

  const gate: RunnerContext["gate"] = {
    run: async (_provider, _signal, task) => {
      await task();
      return { ran: true };
    },
    pause: () => undefined,
  };

  async function runner(source: SourceDefinition): Promise<SourceRunner> {
    const subject = new SourceRunner(
      { ...source, url: `${base}/${source.id}` },
      {
        root,
        userAgent: "gerlines/0.1.0 (+test@example.org)",
        clock: systemClock,
        random: () => 0,
        logger: silentLogger,
        index: new IndexSink(null, silentLogger),
        gate,
        isPaused: () => false,
        seedDir: null,
        signal: new AbortController().signal,
      },
      "0199f000-0000-7000-8000-000000000001",
    );
    created.push(subject);
    await subject.init();
    return subject;
  }

  it("stores each recorded fixture byte for byte, then asks with its ETag and writes nothing new", async () => {
    for (const source of documentSources()) {
      const recorder = await runner(source);
      await recorder.attempt();
      await recorder.attempt();
      const records = await readFetchRecords(root, await listSidecars(root, source.id));
      expect(
        records.map((record) => [record.outcome, record.status]),
        source.id,
      ).toEqual([
        ["stored", 200],
        ["not-modified", 304],
      ]);
      const stored = records.filter((record) => record.outcome === "stored");
      const recovered: Buffer[] = [];
      for await (const item of readSegmentPayloads(root, stored[0]?.object?.file ?? "", stored)) {
        recovered.push(item.payload);
      }
      expect(recovered, source.id).toEqual([fixture(FIXTURES[source.id as DocumentSourceId])]);
    }
    expect(ifNoneMatch).toContain("lhp16");
    expect(ifNoneMatch).toContain('"dwd-cap-warnings-de-1"');
  });

  it("writes no second payload when the server sends the same bytes without an ETag", async () => {
    mode = "no-etag";
    for (const source of documentSources()) {
      const recorder = await runner(source);
      await recorder.attempt();
      await recorder.attempt();
      const records = await readFetchRecords(root, await listSidecars(root, source.id));
      expect(
        records.map((record) => record.outcome),
        source.id,
      ).toEqual(["stored", "unchanged"]);
      expect(records[1]?.object, source.id).toBeUndefined();
      expect(records[1]?.sameAs, source.id).toBe(records[0]?.object?.key);
    }
  });

  it("keeps a maintenance page as invalid, so status reports the feed as failing", async () => {
    mode = "maintenance";
    for (const source of documentSources()) {
      const recorder = await runner(source);
      await recorder.attempt();
      const [record] = await readFetchRecords(root, await listSidecars(root, source.id));
      expect(record?.outcome, source.id).toBe("invalid");
      expect(record?.error, source.id).toBeTruthy();
    }
  });

  it("asks again without conditions after an invalid body, so a cached error page never counts as success", async () => {
    mode = "maintenance-etag";
    for (const source of documentSources()) {
      ifNoneMatch.length = 0;
      const recorder = await runner(source);
      await recorder.attempt();
      await recorder.attempt();
      const restarted = await runner(source);
      await restarted.attempt();
      const records = await readFetchRecords(root, await listSidecars(root, source.id));
      expect(
        records.map((record) => [record.outcome, record.status]),
        source.id,
      ).toEqual([
        ["invalid", 200],
        ["invalid", 200],
        ["invalid", 200],
      ]);
      expect(records[1]?.object, source.id).toBeUndefined();
      expect(records[1]?.sameAs, source.id).toBe(records[0]?.object?.key);
      expect(ifNoneMatch, source.id).toEqual([undefined, undefined, undefined]);
      const status = await sourceStatus(root, source, Date.now(), 1);
      expect(status.condition, source.id).toBe("failing");
    }
  });
});

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { type Clock, systemClock } from "../clock.ts";
import { type ClientCertificate, loadClientCertificate } from "../fetch/client-certificate.ts";
import { createTlsFixtures, type TlsFixtures } from "../fetch/tls.test-support.ts";
import { bytesField, intField, textField } from "../gtfs-rt/encode.test-support.ts";
import { silentLogger } from "../log.ts";
import {
  MOBILITHEK_SOURCE_ID,
  mobilithekFeed,
  recorderSources,
  SNCB_KEY_HEADER,
  type SourceDefinition,
} from "../sources.ts";
import { type SourceStatus, sourceStatus } from "../status.ts";
import { TMP_DIR } from "../storage/paths.ts";
import { listSidecars, readFetchRecords } from "../storage/reader.ts";
import { IndexSink } from "./index-sink.ts";
import { type RunnerContext, SourceRunner } from "./source-runner.ts";

const SNCB_KEY = "made-up-sncb-partner-key-0123456789";
const SUBSCRIPTION_ID = "1000000000000000042";
const HTTP_DATE = "Thu, 15 Oct 2026 08:53:20 GMT";
const NEXT_HTTP_DATE = "Thu, 15 Oct 2026 08:54:20 GMT";
const ISO_DATE = "2026-11-19T19:35:23.000Z";
const START = Date.parse("2027-01-04T08:00:30.000Z");

const IMF_FIXDATE =
  /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

function feedBytes(headerTimestamp: number): Buffer {
  const header = [...textField(1, "2.0"), ...intField(3, headerTimestamp)];
  const entity = bytesField(2, [...textField(1, "e1")]);
  return Buffer.from([...bytesField(1, header), ...entity]);
}

interface Version {
  readonly etag: string;
  readonly lastModified: string;
  readonly body: Buffer;
}

interface SeenRequest {
  readonly method: string;
  readonly ifNoneMatch: string | null;
  readonly ifModifiedSince: string | null;
  readonly partnerKey: string | null;
  readonly clientCertificate: string | null;
}

const opaqueTag = (tag: string) => tag.replace(/^W\//, "");

/**
 * A feed origin as RFC 9110 describes the announced behaviour: If-None-Match is compared weakly and wins over
 * If-Modified-Since, which is ignored when it is not an IMF-fixdate; a 304 carries only the ETag. `legacy`
 * answers every request with 200, as the feeds have done so far.
 */
class Origin {
  mode: "rfc9110" | "legacy" = "rfc9110";
  version: Version = { etag: '"c1"', lastModified: HTTP_DATE, body: feedBytes(1_800_000_000) };
  readonly seen: SeenRequest[] = [];

  handle(request: IncomingMessage, response: ServerResponse): void {
    const header = (name: string) => {
      const value = request.headers[name];
      return typeof value === "string" ? value : null;
    };
    const socket = request.socket as Partial<TLSSocket>;
    const certificate =
      socket.authorized && socket.getPeerCertificate
        ? String(socket.getPeerCertificate().subject.CN)
        : null;
    this.seen.push({
      method: request.method ?? "",
      ifNoneMatch: header("if-none-match"),
      ifModifiedSince: header("if-modified-since"),
      partnerKey: header(SNCB_KEY_HEADER),
      clientCertificate: certificate,
    });
    if (
      this.mode === "rfc9110" &&
      this.notModified(header("if-none-match"), header("if-modified-since"))
    ) {
      response.writeHead(304, { etag: this.version.etag }).end();
      return;
    }
    response
      .writeHead(200, {
        "content-type": "application/x-protobuf",
        etag: this.version.etag,
        "last-modified": this.version.lastModified,
      })
      .end(request.method === "HEAD" ? undefined : this.version.body);
  }

  private notModified(ifNoneMatch: string | null, ifModifiedSince: string | null): boolean {
    if (ifNoneMatch !== null) {
      const tags = ifNoneMatch.match(/(W\/)?"[^"]*"/g) ?? [];
      return tags.some((tag) => opaqueTag(tag) === opaqueTag(this.version.etag));
    }
    if (ifModifiedSince === null || !IMF_FIXDATE.test(ifModifiedSince)) return false;
    return Date.parse(this.version.lastModified) <= Date.parse(ifModifiedSince);
  }
}

const origin = new Origin();
let tls: TlsFixtures;
let certificate: ClientCertificate;
let httpServer: Server;
let httpsServer: Server;
let httpBase: string;
let httpsBase: string;
let root: string;
let now = START;
const clock: Clock = { now: () => now, sleep: systemClock.sleep };

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  tls = await createTlsFixtures();
  certificate = loadClientCertificate(tls.p12Path, tls.password, { ca: tls.caCert });
  httpServer = createHttpServer((request, response) => origin.handle(request, response));
  httpsServer = createHttpsServer(
    {
      key: tls.serverKey,
      cert: tls.serverCert,
      ca: [tls.caCert],
      requestCert: true,
      rejectUnauthorized: false,
    },
    (request, response) => origin.handle(request, response),
  );
  httpBase = `http://${await listen(httpServer)}`;
  httpsBase = `https://${await listen(httpsServer)}`;
}, 60_000);

afterAll(async () => {
  certificate.close();
  for (const server of [httpServer, httpsServer]) {
    (server as Server & { closeAllConnections(): void }).closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await tls.cleanup();
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-conditional-"));
  await mkdir(join(root, TMP_DIR), { recursive: true });
  origin.mode = "rfc9110";
  origin.version = { etag: '"c1"', lastModified: HTTP_DATE, body: feedBytes(1_800_000_000) };
  origin.seen.length = 0;
  now = START;
});

/** The payload stores the runners hold open; a runner closes its store only when its `run` loop ends. */
const opened: SourceRunner[] = [];

async function closeStores(): Promise<void> {
  for (const runner of opened.splice(0)) {
    await (runner as unknown as { store: { close(): Promise<void> } | null }).store?.close();
  }
}

afterEach(async () => {
  await closeStores();
  await rm(root, { recursive: true, force: true });
});

function sncbSource(id: "be-sncb-gtfs-rt" | "be-sncb-gtfs-sa"): SourceDefinition {
  const source = recorderSources({ otdChApiKey: null, sncbApiKey: SNCB_KEY }).find(
    (candidate) => candidate.id === id,
  );
  if (!source?.url) throw new Error(`no source ${id}`);
  const real = new URL(source.url);
  return { ...source, url: `${httpBase}${real.pathname}${real.search}` };
}

function mobilithekSource(): SourceDefinition {
  return mobilithekFeed(
    { certificate, subscriptionId: SUBSCRIPTION_ID, problem: null },
    `${httpsBase}/mobilithek/api/v1.0`,
  );
}

const SOURCES: readonly { id: string; make: () => SourceDefinition }[] = [
  { id: "be-sncb-gtfs-rt", make: () => sncbSource("be-sncb-gtfs-rt") },
  { id: "be-sncb-gtfs-sa", make: () => sncbSource("be-sncb-gtfs-sa") },
  { id: MOBILITHEK_SOURCE_ID, make: mobilithekSource },
];

function context(index: IndexSink): RunnerContext {
  return {
    root,
    userAgent: "gerlines/0.1.0 (+test@example.org)",
    clock,
    random: () => 0,
    logger: silentLogger,
    index,
    gate: {
      run: async (_provider, _signal, task) => {
        await task();
        return { ran: true };
      },
      pause: () => undefined,
    },
    isPaused: () => false,
    seedDir: null,
    signal: new AbortController().signal,
  };
}

interface Recording {
  readonly runner: SourceRunner;
  readonly objects: MockInstance;
  readonly gaps: MockInstance;
}

async function recording(source: SourceDefinition, run = 1): Promise<Recording> {
  const index = new IndexSink(null, silentLogger);
  const objects = vi.spyOn(index, "objects");
  const gaps = vi.spyOn(index, "gap");
  const runner = new SourceRunner(
    source,
    context(index),
    `0199f000-0000-7000-8000-00000000000${run}`,
  );
  await runner.init();
  opened.push(runner);
  return { runner, objects, gaps };
}

/** One attempt per cadence: the first now, each further one a period later. */
async function polls(runner: SourceRunner, source: SourceDefinition, count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    if (index > 0 || origin.seen.length > 0) now += source.periodMs;
    await runner.attempt();
  }
}

async function outcomes(source: SourceDefinition): Promise<[string, number | null][]> {
  const records = await readFetchRecords(root, await listSidecars(root, source.id));
  return records.map((record) => [record.outcome, record.status]);
}

const status = (source: SourceDefinition): Promise<SourceStatus> =>
  sourceStatus(root, source, now, 3);

/** Number of 304 polls that keep the source inside its staleness threshold. */
const freshRun = (source: SourceDefinition, staleAfterSeconds: number) =>
  Math.floor((staleAfterSeconds * 1000) / source.periodMs) - 1;

describe.each(SOURCES)("conditional requests of $id", ({ make }) => {
  it("sends an HTTP-date Last-Modified and a quoted ETag back verbatim, with GET only", async () => {
    const source = make();
    const { runner } = await recording(source);
    await polls(runner, source, 3);

    expect(origin.seen.map((request) => request.method)).toEqual(["GET", "GET", "GET"]);
    expect(origin.seen[0]).toMatchObject({ ifNoneMatch: null, ifModifiedSince: null });
    for (const request of origin.seen.slice(1)) {
      expect(request).toMatchObject({ ifNoneMatch: '"c1"', ifModifiedSince: HTTP_DATE });
    }
    expect(await outcomes(source)).toEqual([
      ["stored", 200],
      ["not-modified", 304],
      ["not-modified", 304],
    ]);
    if (source.id === MOBILITHEK_SOURCE_ID) {
      expect(
        origin.seen.every((request) => request.clientCertificate === "gerlines-recorder"),
      ).toBe(true);
    } else {
      expect(origin.seen.every((request) => request.partnerKey === SNCB_KEY)).toBe(true);
    }
  });

  it("stays fresh through a run of 304s: no stale flag, no gap, each 304 a success", async () => {
    const source = make();
    const { runner, objects, gaps } = await recording(source);
    const threshold = (await status(source)).staleAfterSeconds;
    const run = freshRun(source, threshold);
    expect(run).toBeGreaterThanOrEqual(2);
    await polls(runner, source, 1 + run);

    const shown = await status(source);
    expect(shown).toMatchObject({
      condition: "ok",
      stale: null,
      openGap: null,
      gaps: [],
      lastError: null,
      lastSuccess: new Date(now).toISOString(),
    });
    expect(shown.today).toMatchObject({
      attempts: 1 + run,
      stored: 1,
      notModified: run,
      failed: 0,
    });
    expect(objects).toHaveBeenCalledTimes(1);
    expect(gaps).not.toHaveBeenCalled();
  });

  it("takes the new validators from a 200 after 304s and sends them on the next request", async () => {
    const source = make();
    const { runner } = await recording(source);
    await polls(runner, source, 3);
    origin.version = { etag: '"c2"', lastModified: NEXT_HTTP_DATE, body: feedBytes(1_800_000_060) };
    await polls(runner, source, 2);

    expect(origin.seen[3]).toMatchObject({ ifNoneMatch: '"c1"', ifModifiedSince: HTTP_DATE });
    expect(origin.seen[4]).toMatchObject({ ifNoneMatch: '"c2"', ifModifiedSince: NEXT_HTTP_DATE });
    expect(await outcomes(source)).toEqual([
      ["stored", 200],
      ["not-modified", 304],
      ["not-modified", 304],
      ["stored", 200],
      ["not-modified", 304],
    ]);
    expect((await status(source)).condition).toBe("ok");
  });

  it("keeps the validators across a restart that follows a run of 304s", async () => {
    const source = make();
    const first = await recording(source, 1);
    await polls(first.runner, source, 3);
    const second = await recording(source, 2);
    now += source.periodMs;
    await second.runner.attempt();

    expect(origin.seen.at(-1)).toMatchObject({ ifNoneMatch: '"c1"', ifModifiedSince: HTTP_DATE });
    expect((await outcomes(source)).at(-1)).toEqual(["not-modified", 304]);
  });
});

describe("validators the feeds send", () => {
  it("sends a weak ETag back verbatim and takes the weak match as not modified", async () => {
    const source = sncbSource("be-sncb-gtfs-rt");
    origin.version = {
      ...origin.version,
      etag: 'W/"13f94-NezY6HHZnc//OQQ9gv6n8LWf4FA"',
    };
    const { runner } = await recording(source);
    await polls(runner, source, 2);

    expect(origin.seen[1]?.ifNoneMatch).toBe('W/"13f94-NezY6HHZnc//OQQ9gv6n8LWf4FA"');
    expect(await outcomes(source)).toEqual([
      ["stored", 200],
      ["not-modified", 304],
    ]);
  });

  it("sends a quoted ETag holding a comma back as one tag (Mobilithek sends a date as its ETag)", async () => {
    const source = mobilithekSource();
    origin.version = { ...origin.version, etag: '"Thu, 19 Nov 2026 19:36:01.354 GMT"' };
    const { runner } = await recording(source);
    await polls(runner, source, 2);

    expect(origin.seen[1]?.ifNoneMatch).toBe('"Thu, 19 Nov 2026 19:36:01.354 GMT"');
    expect((await outcomes(source)).at(-1)).toEqual(["not-modified", 304]);
  });

  it("sends today's ISO-8601 Last-Modified back as it came, without an error when it is ignored", async () => {
    const source = sncbSource("be-sncb-gtfs-rt");
    origin.mode = "legacy";
    origin.version = { ...origin.version, etag: 'W/"old-1"', lastModified: ISO_DATE };
    const { runner } = await recording(source);
    await polls(runner, source, 3);

    expect(origin.seen[1]).toMatchObject({ ifNoneMatch: 'W/"old-1"', ifModifiedSince: ISO_DATE });
    expect(await outcomes(source)).toEqual([
      ["stored", 200],
      ["unchanged", 200],
      ["unchanged", 200],
    ]);
    const shown = await status(source);
    expect(shown).toMatchObject({ condition: "ok", lastError: null });
    expect(shown.today.failed).toBe(0);
  });

  it("passes a Last-Modified no parser reads as a date through without an error", async () => {
    const source = sncbSource("be-sncb-gtfs-sa");
    origin.version = { ...origin.version, etag: '"c1"', lastModified: "not a date, 99 Foo 20x6" };
    const { runner } = await recording(source);
    await polls(runner, source, 2);
    origin.version = { ...origin.version, etag: '"c2"', body: feedBytes(1_800_000_300) };
    await polls(runner, source, 1);

    expect(origin.seen[1]).toMatchObject({
      ifNoneMatch: '"c1"',
      ifModifiedSince: "not a date, 99 Foo 20x6",
    });
    expect(await outcomes(source)).toEqual([
      ["stored", 200],
      ["not-modified", 304],
      ["stored", 200],
    ]);
    expect((await status(source)).lastError).toBeNull();
  });

  it("moves from the ISO-8601 validators of today to the new ones in one 200 on the day of the change", async () => {
    const source = sncbSource("be-sncb-gtfs-rt");
    origin.mode = "legacy";
    origin.version = { ...origin.version, etag: 'W/"old-1"', lastModified: ISO_DATE };
    const { runner } = await recording(source);
    await polls(runner, source, 2);
    origin.mode = "rfc9110";
    origin.version = { ...origin.version, etag: '"new-1"', lastModified: HTTP_DATE };
    await polls(runner, source, 2);

    expect(origin.seen[2]).toMatchObject({ ifNoneMatch: 'W/"old-1"', ifModifiedSince: ISO_DATE });
    expect(origin.seen[3]).toMatchObject({ ifNoneMatch: '"new-1"', ifModifiedSince: HTTP_DATE });
    expect(await outcomes(source)).toEqual([
      ["stored", 200],
      ["unchanged", 200],
      ["unchanged", 200],
      ["not-modified", 304],
    ]);
  });
});

describe("a run of 304s against the same run answered with 200 and the same bytes", () => {
  async function shownAfter(
    source: SourceDefinition,
    mode: Origin["mode"],
    repeats: number,
  ): Promise<{ shown: SourceStatus; objects: number; gaps: number }> {
    root = await mkdtemp(join(tmpdir(), "gerlines-conditional-"));
    await mkdir(join(root, TMP_DIR), { recursive: true });
    origin.mode = mode;
    origin.seen.length = 0;
    now = START;
    const { runner, objects, gaps } = await recording(source);
    await polls(runner, source, 1 + repeats);
    return {
      shown: await status(source),
      objects: objects.mock.calls.length,
      gaps: gaps.mock.calls.length,
    };
  }

  const withoutCounts = ({ today: _today, ...rest }: SourceStatus) => rest;

  it.each([
    ["inside the threshold", 3],
    ["past the threshold", 8],
  ])("shows the same status %s as today's unchanged answers", async (_label, repeats) => {
    const source = sncbSource("be-sncb-gtfs-rt");
    const legacy = await shownAfter(source, "legacy", repeats);
    await closeStores();
    await rm(root, { recursive: true, force: true });
    const conditional = await shownAfter(source, "rfc9110", repeats);

    expect(withoutCounts(conditional.shown)).toEqual(withoutCounts(legacy.shown));
    expect(legacy.shown.today).toMatchObject({ unchanged: repeats, notModified: 0 });
    expect(conditional.shown.today).toMatchObject({ unchanged: 0, notModified: repeats });
    expect(conditional.objects).toBe(legacy.objects);
    expect(conditional.gaps).toBe(legacy.gaps);
    expect(conditional.shown.condition).toBe(repeats === 3 ? "ok" : "stale");
  });
});

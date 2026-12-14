import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { NO_MOBILITHEK, type RecorderConfig } from "../env.ts";
import type { Logger, LogLevel } from "../log.ts";
import type { SourceDefinition } from "../sources.ts";
import { listSidecars, readFetchRecords } from "../storage/reader.ts";
import type { FetchRecord } from "../storage/sidecar.ts";
import type { VirtualClock } from "./virtual-clock.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../test/fixtures/${name}`, import.meta.url));

/** A local GTFS-RT server that answers every request with a new version of a recorded feed. */
export interface LocalFeed {
  readonly base: string;
  close(): Promise<void>;
}

export async function startLocalFeed(): Promise<LocalFeed> {
  const feeds = [fixture("vbn-gtfs-rt-first40.pb"), fixture("gtfsde-rt-first40.pb")];
  const served = new Map<string, number>();
  const server: Server = createServer((request, response) => {
    const version = (served.get(request.url ?? "") ?? 0) + 1;
    served.set(request.url ?? "", version);
    response
      .writeHead(200, { "content-type": "application/x-protobuf", etag: `"v${version}"` })
      .end(feeds[version % 2]);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export function localSource(base: string, id: string, periodMs: number): SourceDefinition {
  return {
    id,
    kind: "gtfs-rt",
    url: `${base}/${id}`,
    provider: id,
    periodMs,
    offsetMs: 0,
    jitterMs: 0,
    segmentPeriod: "hour",
    maxBytes: 1024 * 1024,
    headersTimeoutMs: 1_000,
    totalTimeoutMs: 2_000,
    contentType: "application/x-protobuf",
    headers: {},
    secrets: [],
    redirectHosts: [],
    skipReason: null,
    metadata: {
      name: id,
      homepageUrl: base,
      licence: "CC0-1.0",
      licenceUrl: null,
      attribution: "t",
    },
  };
}

export function localConfig(root: string): RecorderConfig {
  return {
    recordingsDir: root,
    userAgent: "gerlines/0.1.0 (+test@example.org)",
    appVersion: "0.1.0",
    otdChApiKey: null,
    sncbApiKey: null,
    dbCredentials: null,
    dbApis: false,
    hazards: false,
    mobilithek: NO_MOBILITHEK,
    diskFloorBytes: 1,
    maxInFlight: 2,
    onlySources: null,
    seedDir: null,
    database: "on",
  };
}

export interface LogLine {
  readonly level: LogLevel;
  readonly message: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export function captureLog(): { logger: Logger; lines: LogLine[] } {
  const lines: LogLine[] = [];
  return {
    lines,
    logger: { log: (level, message, fields = {}) => lines.push({ level, message, fields }) },
  };
}

/**
 * Moves virtual time on in steps and lets each fetch to the local server finish in real time; smaller
 * steps or longer pauses keep virtual time from racing past work that waits in real time.
 */
export async function advance(
  clock: VirtualClock,
  until: number,
  stepMs = 5_000,
  pauseMs = 15,
): Promise<void> {
  while (clock.now() < until) {
    await clock.runUntil(Math.min(until, clock.now() + stepMs));
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
}

/**
 * Moves virtual time slot by slot, `from + k * periodMs` for k = 1..slots, and before each move waits in real
 * time (at most `limitMs`) until `ready(k - 1)` holds, so a slot is never passed while its work is under way.
 * Throws naming the slot when the limit runs out.
 */
export async function advanceSlots(
  clock: VirtualClock,
  options: {
    readonly from: number;
    readonly periodMs: number;
    readonly slots: number;
    readonly ready: (slot: number) => boolean | Promise<boolean>;
    readonly limitMs?: number;
  },
): Promise<void> {
  const limitMs = options.limitMs ?? 60_000;
  for (let slot = 0; slot <= options.slots; slot += 1) {
    const deadline = Date.now() + limitMs;
    while (!(await options.ready(slot))) {
      if (Date.now() > deadline)
        throw new Error(`slot ${slot} did not settle within ${limitMs} ms`);
      await clock.runUntil(clock.now());
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (slot < options.slots) {
      await clock.runUntil(options.from + (slot + 1) * options.periodMs);
    }
  }
}

/** Whether each of these sources has at least `count` `fetched` lines. */
export function fetchedAtLeast(
  lines: readonly LogLine[],
  ids: readonly string[],
  count: number,
): boolean {
  return ids.every(
    (id) =>
      lines.filter((line) => line.message === "fetched" && line.fields.source === id).length >=
      count,
  );
}

/** Every fetch record the sidecars of this source hold. */
export async function recordedFetches(root: string, id: string): Promise<FetchRecord[]> {
  return readFetchRecords(root, await listSidecars(root, id));
}

/** The object ids the sidecars of these sources name, sorted. */
export async function recordedObjects(root: string, ids: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (const id of ids) {
    for (const record of await readFetchRecords(root, await listSidecars(root, id))) {
      if (record.object) found.push(record.object.id);
    }
  }
  return found.sort();
}

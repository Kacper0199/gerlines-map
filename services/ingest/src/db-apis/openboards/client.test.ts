import { describe, expect, it } from "vitest";
import type { Clock } from "../../clock.ts";
import { ApiLimiter } from "../limits.ts";
import {
  type FetchFunction,
  OPENBOARDS_LIMIT,
  OpenBoardsClient,
  openBoardsBody,
} from "./client.ts";

const credentials = { clientId: "made-up-client-id-0000", apiKey: "made-up-api-key-11111111" };
const userAgent = "GerLinesTest/0.0.0 (+test)";
const request = { eva: 8000207, from: Date.parse("2026-11-17T20:17:00Z"), minutes: 60 };

function fakeClock(start = 1_000_000): Clock & { slept: number[] } {
  let now = start;
  const slept: number[] = [];
  return {
    slept,
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms);
      now += Math.max(ms, 0);
    },
  };
}

interface Seen {
  readonly url: string;
  readonly init: RequestInit;
}

function scripted(
  responses: (() => Response | Promise<Response>)[],
): FetchFunction & { seen: Seen[] } {
  const seen: Seen[] = [];
  const queue = [...responses];
  const fn = async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    const next = queue.shift();
    if (!next) throw new Error("no scripted response left");
    return next();
  };
  return Object.assign(fn, { seen });
}

const ok = () => new Response('{"meta":{"consideredStopPlaces":["8000207"]}}', { status: 200 });

function client(fetch: FetchFunction, clock = fakeClock(), extra = {}) {
  return new OpenBoardsClient({ credentials, userAgent, clock, fetch, ...extra });
}

describe("OpenBoards request body", () => {
  it("asks one EVA, the window in UTC, five via stops, fifty entries, German names", () => {
    expect(openBoardsBody(request)).toEqual({
      stopPlaceOrStation: { evaNumbers: ["8000207"] },
      timeWindow: { timeStart: "2026-11-17T20:17:00Z", timeEnd: "2026-11-17T21:17:00Z" },
      maxViaStops: 5,
      maxEntriesPerTransportType: 50,
      languages: ["deu"],
    });
  });

  it("refuses a window the API does not take and an EVA that is not one", () => {
    expect(() => openBoardsBody({ ...request, minutes: 481 })).toThrow(/1 to 480/);
    expect(() => openBoardsBody({ ...request, minutes: 0 })).toThrow();
    expect(() => openBoardsBody({ ...request, eva: 151200 })).toThrow(/invalid EVA/);
    expect(() => openBoardsBody({ ...request, maxEntriesPerTransportType: 51 })).toThrow();
  });
});

describe("OpenBoards client", () => {
  it("posts JSON with the K1 headers and the project user agent", async () => {
    const fetch = scripted([ok]);
    const response = await client(fetch).board("departures", request);
    expect(response).toMatchObject({ status: 200, attempts: 1, error: null, list: "departures" });
    expect(response.body?.toString()).toContain("consideredStopPlaces");
    const { url, init } = fetch.seen[0] as Seen;
    expect(url).toBe(
      "https://apis.deutschebahn.com/db-api-marketplace/apis/open-boards/v1/departures",
    );
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      "content-type": "application/json",
      "db-client-id": credentials.clientId,
      "db-api-key": credentials.apiKey,
      "user-agent": userAgent,
    });
    expect(JSON.parse(String(init.body))).toEqual(openBoardsBody(request));
  });

  it("retries a 5xx after a growing pause and returns the answer that follows", async () => {
    const clock = fakeClock();
    const fetch = scripted([
      () => new Response("", { status: 503 }),
      () => new Response("", { status: 502 }),
      ok,
    ]);
    const response = await client(fetch, clock).board("arrivals", request);
    expect(response).toMatchObject({ status: 200, attempts: 3, error: null });
    expect(clock.slept.filter((ms) => ms >= 1_000)).toEqual([1_000, 2_000]);
  });

  it("honours Retry-After on a 429 for every caller, within the longest pause", async () => {
    const clock = fakeClock();
    const limiter = new ApiLimiter(OPENBOARDS_LIMIT, clock);
    const fetch = scripted([
      () => new Response("", { status: 429, headers: { "retry-after": "7" } }),
      ok,
    ]);
    const response = await client(fetch, clock, { limiter }).board("departures", request);
    expect(response.status).toBe(200);
    expect(clock.slept).toContain(7_000);
    const capped = scripted([
      () => new Response("", { status: 429, headers: { "retry-after": "900" } }),
      ok,
    ]);
    const later = fakeClock();
    await client(capped, later, { maxRetryPauseMs: 5_000 }).board("departures", request);
    expect(Math.max(...later.slept)).toBe(5_000);
  });

  it("does not retry a refused key or a missing subscription and says so without the key", async () => {
    for (const status of [401, 403]) {
      const fetch = scripted([() => new Response("", { status })]);
      const response = await client(fetch).board("departures", request);
      expect(response).toMatchObject({ status, attempts: 1, body: null, error: `HTTP ${status}` });
      expect(fetch.seen).toHaveLength(1);
    }
  });

  it("refuses an answer above the byte limit, by its declared length or while it streams", async () => {
    const declared = scripted([
      () => new Response("x".repeat(10), { status: 200, headers: { "content-length": "999" } }),
    ]);
    const first = await client(declared, fakeClock(), { maxBytes: 100 }).board(
      "departures",
      request,
    );
    expect(first).toMatchObject({ status: 200, body: null, error: "answer above 100 bytes" });
    const chunks = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(60));
      },
    });
    const streamed = scripted([() => new Response(chunks, { status: 200 })]);
    const second = await client(streamed, fakeClock(), { maxBytes: 100 }).board(
      "departures",
      request,
    );
    expect(second).toMatchObject({ status: 200, body: null, error: "answer above 100 bytes" });
  });

  it("redacts both key values from a network error and gives up after the last attempt", async () => {
    const failing = () => {
      throw new Error(`connect failed for ${credentials.apiKey} as ${credentials.clientId}`);
    };
    const fetch = scripted([failing, failing, failing]);
    const response = await client(fetch).board("departures", request);
    expect(response).toMatchObject({ status: null, attempts: 3, body: null, fetchedAt: null });
    expect(response.error).not.toContain(credentials.apiKey);
    expect(response.error).not.toContain(credentials.clientId);
    expect(response.error).toContain("redacted");
  });

  it("ends an attempt at its timeout", async () => {
    const hanging: FetchFunction = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const response = await client(hanging, fakeClock(), { timeoutMs: 20, maxAttempts: 1 }).board(
      "departures",
      request,
    );
    expect(response).toMatchObject({ status: null, error: "request failed: timeout" });
  });

  it("keeps to five requests a second on its lane", async () => {
    const clock = fakeClock();
    const fetch = scripted(Array.from({ length: 6 }, () => ok));
    const shared = client(fetch, clock);
    for (let index = 0; index < 6; index += 1) await shared.board("departures", request);
    expect(clock.slept).toEqual([200, 200, 200, 200, 200]);
    expect(shared.calls).toBe(6);
  });

  it("sends nothing once its call budget is spent", async () => {
    const fetch = scripted([ok, ok]);
    const limited = client(fetch, fakeClock(), { maxCalls: 1 });
    await limited.board("departures", request);
    const refused = await limited.board("arrivals", request);
    expect(refused).toMatchObject({
      status: null,
      attempts: 0,
      error: "call budget of 1 requests spent",
    });
    expect(fetch.seen).toHaveLength(1);
  });

  it("keeps its call budget when calls wait on the limiter at the same time", async () => {
    const fetch = scripted(Array.from({ length: 5 }, () => ok));
    const limited = client(fetch, fakeClock(), { maxCalls: 2 });
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => limited.board("departures", request)),
    );
    expect(fetch.seen).toHaveLength(2);
    expect(limited.calls).toBe(2);
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(2);
  });

  it("has its call budget again in the next window", async () => {
    const fetch = scripted([ok, ok]);
    const clock = fakeClock();
    const limited = client(fetch, clock, { maxCalls: 1, callsEveryMs: 60_000 });
    expect((await limited.board("departures", request)).status).toBe(200);
    expect((await limited.board("arrivals", request)).attempts).toBe(0);
    await clock.sleep(60_000);
    expect((await limited.board("arrivals", request)).status).toBe(200);
    expect(fetch.seen).toHaveLength(2);
  });
});

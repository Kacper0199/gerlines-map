import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { systemClock, WALL_CLOCK_STEP_MS } from "../clock.ts";
import { type FetchRequest, type FetchResult, fetchPayload } from "./http-fetch.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SLEEP_START = Date.parse("2030-03-04T08:00:00Z");

let server: Server;
let base = "";
let asked = 0;
const held: ServerResponse[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    asked += 1;
    if (request.url === "/slow-body") {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.write("first bytes");
    }
    held.push(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  vi.useRealTimers();
  for (const response of held.splice(0)) response.destroy();
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

async function settleUntil(condition: () => boolean, what: string): Promise<void> {
  const deadline = process.hrtime.bigint() + 10_000_000_000n;
  while (!condition()) {
    if (process.hrtime.bigint() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function request(path: string): FetchRequest {
  return {
    url: `${base}${path}`,
    method: "GET",
    headers: {},
    redirect: "manual",
    maxBytes: 1024 * 1024,
    headersTimeoutMs: 20_000,
    totalTimeoutMs: 55_000,
    sink: { kind: "memory" },
  };
}

/** A request in flight when the machine goes to sleep for an hour, one second after it was sent. */
async function sleepWhileInFlight(
  path: string,
): Promise<{ result: FetchResult; afterWakeMs: number }> {
  vi.useFakeTimers({
    now: SLEEP_START,
    toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
  });
  const before = asked;
  let result: FetchResult | null = null;
  void fetchPayload(request(path), systemClock).then((answer) => {
    result = answer;
  });
  await settleUntil(() => asked > before, "the request at the server");
  await vi.advanceTimersByTimeAsync(1_000);
  vi.setSystemTime(SLEEP_START + HOUR);
  const wake = Date.now();
  for (let waited = 0; result === null && waited <= 60_000; waited += 1_000) {
    await vi.advanceTimersByTimeAsync(1_000);
    await settleUntil(() => result !== null || vi.getTimerCount() > 0, "the fetch or its timers");
  }
  const answer = result as FetchResult | null;
  if (answer === null) throw new Error("the fetch never ended");
  return { result: answer, afterWakeMs: Date.now() - wake };
}

describe("request deadlines follow the wall clock", () => {
  it("ends a request waiting for headers within 15 s of a wake that passed its deadline", async () => {
    const { result, afterWakeMs } = await sleepWhileInFlight("/no-headers");
    expect(result.kind).toBe("failure");
    expect(result.kind === "failure" ? result.reason : null).toBe("timeout");
    expect(afterWakeMs).toBeLessThanOrEqual(WALL_CLOCK_STEP_MS);
  });

  it("ends a request whose body stalls within 15 s of a wake that passed its total deadline", async () => {
    const { result, afterWakeMs } = await sleepWhileInFlight("/slow-body");
    expect(result.kind).toBe("failure");
    expect(afterWakeMs).toBeLessThanOrEqual(WALL_CLOCK_STEP_MS);
  });
});

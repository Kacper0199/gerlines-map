import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { REACH_MAX_MINUTES, REACH_PATH } from "@gerlines/schema/reach";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerJourneyRoutes } from "../journeys/routes.ts";
import {
  MAX_REACH_CALLS_IN_FLIGHT,
  type MotisReachable,
  REACH_TIMEOUT_MS,
  type ReachRequest,
  RouterRejectedError,
  RouterUnavailableError,
} from "../router/motis.ts";
import type { ReachPlace } from "./service.ts";
import { REACH_TURN_WAIT_MS, REACH_TURNS_WAITING_MAX } from "./turns.ts";

const recorded = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../test/fixtures/motis-one-to-all-frankfurt.json", import.meta.url)),
    "utf8",
  ),
) as { response: MotisReachable };

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const STATIONS = ["de:06412:10", "de:08222:2417", "de:05315:11201", "de:11000:900003201"];
const PLACES: Readonly<Record<string, ReachPlace>> = Object.fromEntries(
  STATIONS.map((stop, index) => [
    stop,
    { id: uuid(index + 1), name: `Station ${index + 1}`, lon: 8 + index, lat: 50 },
  ]),
);
const AT = "2026-11-13T15:22:00Z";
const NOW = Date.parse(AT);
const A = "192.0.2.1";
const B = "198.51.100.1";
const C = "203.0.113.1";
const D = "203.0.113.2";
const E = "203.0.113.3";

/** A router whose reach calls each wait until released, in the order they were asked. */
function heldRouter() {
  const asked: string[] = [];
  const releases: (() => void)[] = [];
  const reach = async ({ place }: ReachRequest) => {
    asked.push(place.split("_").at(-1) ?? place);
    await new Promise<void>((done) => releases.push(done));
    return recorded.response;
  };
  const release = () => releases.shift()?.();
  return { asked, reach, release };
}

function appOf(
  reach: (request: ReachRequest) => Promise<MotisReachable>,
  routableStop: (stopId: string) => string | null = () => null,
) {
  const app = new Hono();
  registerJourneyRoutes(app, {
    router: {
      client: {
        plan: () => Promise.reject(new Error("no plan here")),
        reach,
        health: async () => ({ ok: true, latencyMs: 1 }),
      },
      datasetTag: "de-DELFI",
    },
    logger: { error: () => undefined },
    now: () => NOW,
    elapsed: () => Date.now(),
    peerAddress: (context) => context.req.header("x-test-peer") ?? A,
    placeOfStop: (stopId) => PLACES[stopId] ?? null,
    routableStop,
  });
  return app;
}

function asker(app: Hono) {
  const answers: Record<string, Response | null> = {};
  const ask = (peer: string, station: string, signal?: AbortSignal) => {
    const label = `${peer} ${station}`;
    answers[label] = null;
    void Promise.resolve(
      app.request(
        new Request(`http://localhost${REACH_PATH}?from=${station}&at=${AT}`, {
          headers: { "x-test-peer": peer },
          ...(signal ? { signal } : {}),
        }),
      ),
    ).then((response) => {
      answers[label] = response;
    });
  };
  return { answers, ask };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

describe("the two reach calls of the router and the clients that wait for one", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("serves a client that waits before two clients that keep asking again", async () => {
    const { asked, reach, release } = heldRouter();
    const { answers, ask } = asker(appOf(reach));
    const [first = "", second = "", third = "", fourth = ""] = STATIONS;
    ask(A, first);
    ask(B, second);
    await settle();
    ask(C, third);
    await settle();
    expect(answers[`${C} ${third}`]).toBeNull();
    release();
    await settle();
    expect(answers[`${A} ${first}`]?.status).toBe(200);
    ask(A, fourth);
    await settle();
    expect(asked).toEqual([first, second, third]);
    release();
    release();
    await settle();
    expect(answers[`${C} ${third}`]?.status).toBe(200);
    expect(asked).toEqual([first, second, third, fourth]);
    release();
    await settle();
    expect(answers[`${A} ${fourth}`]?.status).toBe(200);
  });

  it("keeps a short line, refuses past it at once, and lets one client wait once", async () => {
    const { reach, release } = heldRouter();
    const { answers, ask } = asker(appOf(reach));
    const [first = "", second = "", third = "", fourth = ""] = STATIONS;
    ask(A, first);
    ask(B, second);
    await settle();
    ask(C, third);
    ask(C, fourth);
    ask(D, fourth);
    await settle();
    expect(answers[`${C} ${fourth}`]?.status).toBe(429);
    expect(answers[`${D} ${fourth}`]).toBeNull();
    ask(E, fourth);
    await settle();
    const refused = answers[`${E} ${fourth}`];
    expect(refused?.status).toBe(503);
    expect(refused?.headers.get("Retry-After")).toBe("1");
    expect(await refused?.json()).toEqual({ error: "router_busy" });
    for (let index = 0; index < 4; index += 1) {
      release();
      await settle();
    }
    expect(answers[`${C} ${third}`]?.status).toBe(200);
    expect(answers[`${D} ${fourth}`]?.status).toBe(200);
  });

  it("waits at most its wait, then answers router_busy and leaves the line", async () => {
    const { asked, reach, release } = heldRouter();
    const { answers, ask } = asker(appOf(reach));
    const [first = "", second = "", third = ""] = STATIONS;
    ask(A, first);
    ask(B, second);
    await settle();
    ask(C, third);
    await vi.advanceTimersByTimeAsync(REACH_TURN_WAIT_MS - 1);
    expect(answers[`${C} ${third}`]).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(answers[`${C} ${third}`]?.status).toBe(503);
    release();
    await settle();
    expect(asked).toEqual([first, second]);
    release();
  });

  it("leaves the line when the client goes away, and the router is never asked for it", async () => {
    const { asked, reach, release } = heldRouter();
    const { answers, ask } = asker(appOf(reach));
    const [first = "", second = "", third = "", fourth = ""] = STATIONS;
    ask(A, first);
    ask(B, second);
    await settle();
    const gone = new AbortController();
    ask(C, third, gone.signal);
    ask(D, fourth);
    await settle();
    gone.abort();
    await settle();
    release();
    await settle();
    expect(asked).toEqual([first, second, fourth]);
    release();
    release();
    await settle();
    expect(answers[`${D} ${fourth}`]?.status).toBe(200);
  });

  it("bounds a reach to one router timeout in all, so a client that waits is served while the holder makes three slow calls", async () => {
    const [first = "", second = "", third = ""] = STATIONS;
    const asked: string[] = [];
    const SLOW_MS = 6_000;
    const calls = new Map<string, number>();
    /**
     * The router honours the time it is given. A holder's station is not held (404), its row asks for too long a time,
     * and the shorter time answers: three calls of SLOW_MS each. The third station answers at once.
     */
    const reach = ({ place, timeoutMs }: ReachRequest) => {
      asked.push(place);
      if (place.endsWith(third)) return Promise.resolve(recorded.response);
      const origin = place.replace(/^de-DELFI_(row-)?/, "");
      const call = (calls.get(origin) ?? 0) + 1;
      calls.set(origin, call);
      const limit = timeoutMs ?? REACH_TIMEOUT_MS;
      return new Promise<MotisReachable>((resolve, reject) =>
        setTimeout(
          () => {
            if (limit < SLOW_MS) return reject(new RouterUnavailableError("MOTIS timed out"));
            if (call === 1) return reject(new RouterRejectedError(404, "not found"));
            if (call === 2) {
              return reject(
                new RouterRejectedError(
                  400,
                  `maxTravelTime too large (${REACH_MAX_MINUTES} > ${REACH_MAX_MINUTES - 60})`,
                ),
              );
            }
            resolve(recorded.response);
          },
          Math.min(limit, SLOW_MS),
        ),
      );
    };
    const { answers, ask } = asker(
      appOf(reach, (stopId) => (stopId === third ? null : `row-${stopId}`)),
    );
    ask(A, first);
    ask(B, second);
    await settle();
    ask(C, third);
    await vi.advanceTimersByTimeAsync(REACH_TURN_WAIT_MS);
    expect(answers[`${C} ${third}`]?.status).toBe(200);
    expect(answers[`${A} ${first}`]?.status).toBe(503);
    expect(answers[`${B} ${second}`]?.status).toBe(503);
  });

  it("waits no longer than a running call may take, so a waiting client is reached in time", () => {
    expect(REACH_TURNS_WAITING_MAX).toBe(MAX_REACH_CALLS_IN_FLIGHT);
    expect(REACH_TURN_WAIT_MS).toBeGreaterThan(REACH_TIMEOUT_MS);
  });
});

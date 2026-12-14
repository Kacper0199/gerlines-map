import { JOURNEY_RELIABILITY_PATH } from "@gerlines/schema/journeys";
import { addDays } from "@gerlines/schema/service-day";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { type ClientClasses, clientClassesFromEnv } from "./client-limit.ts";
import { STATS_LONG_RATE_LIMIT, STATS_RATE_LIMIT } from "./limits.ts";
import { StatsService } from "./stats/service.ts";
import { GoldenReader } from "./stats/test-data.ts";

const KEY = "0123456789abcdef".repeat(4);
const NOW = Date.parse("2026-11-07T14:30:00Z");

function classes(limits: string): ClientClasses {
  const found = clientClassesFromEnv({ API_ASSISTANT_KEY: KEY, API_ASSISTANT_LIMITS: limits });
  if (!found) throw new Error("no client classes");
  return found;
}

const headersOf = (peer: string, key?: string) => ({
  headers: {
    "x-test-peer": peer,
    ...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
  },
});

function appWith(found: ClientClasses, withStats: boolean) {
  return createApp({
    logger: { error: () => undefined },
    now: () => NOW,
    clientClasses: found,
    peerAddress: (context) => context.req.header("x-test-peer") ?? "192.0.2.1",
    ...(withStats ? { stats: new StatsService(new GoldenReader({}), () => NOW) } : {}),
  });
}

async function statuses(
  app: ReturnType<typeof appWith>,
  paths: readonly string[],
  init: ReturnType<typeof headersOf>,
): Promise<number[]> {
  const out: number[] = [];
  for (const path of paths) out.push((await app.request(path, init)).status);
  return out;
}

describe("the assistant's budgets on the statistics and reliability routes", () => {
  it("lets a browser through after the assistant spent its whole statistics budget", async () => {
    const app = appWith(classes("stats=3"), false);
    const path = "/api/v1/stats/today";
    expect(await statuses(app, [path, path, path, path], headersOf("192.0.2.7", KEY))).toEqual([
      503, 503, 503, 429,
    ]);
    expect((await app.request(path, headersOf("192.0.2.7"))).status).toBe(503);
  });

  it("lets the assistant through after a browser at its address spent the whole public budget", async () => {
    const app = appWith(classes("stats=3"), false);
    const path = "/api/v1/stats/today";
    expect(await statuses(app, [path, path], headersOf("192.0.2.7", KEY))).toEqual([503, 503]);
    const browser = await statuses(app, Array(STATS_RATE_LIMIT).fill(path), headersOf("192.0.2.7"));
    expect(browser.every((status) => status === 503)).toBe(true);
    expect((await app.request(path, headersOf("192.0.2.7"))).status).toBe(429);
    expect((await app.request(path, headersOf("192.0.2.7", KEY))).status).toBe(503);
    expect((await app.request(path, headersOf("192.0.2.7", KEY))).status).toBe(429);
  });

  it("gives the assistant its own budget of periods longer than 31 days", async () => {
    const app = appWith(classes("statsLong=1"), true);
    const period = (to: string) => `/api/v1/stats/period?from=2026-08-01&to=${to}`;
    expect(
      await statuses(
        app,
        [period("2026-09-10"), period("2026-09-11")],
        headersOf("192.0.2.7", KEY),
      ),
    ).toEqual([200, 429]);
    const browser = await statuses(
      app,
      Array.from({ length: STATS_LONG_RATE_LIMIT }, (_, day) => period(addDays("2026-10-10", day))),
      headersOf("192.0.2.7"),
    );
    expect(browser.every((status) => status === 200)).toBe(true);
  });

  it("counts the assistant's reliability reads apart from a browser's", async () => {
    const app = appWith(classes("reliability=2"), false);
    const path = `${JOURNEY_RELIABILITY_PATH}?train=hsr~597`;
    expect(await statuses(app, [path, path, path], headersOf("192.0.2.7", KEY))).toEqual([
      503, 503, 429,
    ]);
    expect((await app.request(path, headersOf("192.0.2.7"))).status).toBe(503);
  });
});

import {
  JOURNEYS_PATH,
  JourneyOptionUnavailable,
  JourneysResponse,
} from "@gerlines/schema/journeys";
import type { StatsRunGroup, StatsTrain } from "@gerlines/schema/stats";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { fixtureClient, loadPlanFixture } from "../router/fixtures.ts";
import { createRouterClient } from "../router/motis.ts";
import { fixedWindowLimiter } from "../search/rate-limit.ts";
import { type ReliabilitySource, readGate, reliabilityRange } from "./reliability.ts";
import {
  JOURNEY_CLIENT_IN_FLIGHT_MAX,
  JOURNEY_NETWORK_IN_FLIGHT_MAX,
  registerJourneyRoutes,
} from "./routes.ts";

const NOW = Date.parse("2026-11-12T18:00:00Z");
const QUERY = "from=de:04011:13927&to=de:02000:10950&time=2026-11-17T06:00:00Z&sort=mostReliable";
const SHARES = { hsr: 0.62, rfast: 0.91, sbahn: 0.88 } as const;

function group(category: keyof typeof SHARES): StatsRunGroup {
  return {
    operator: null,
    category,
    line: null,
    runs: 12,
    summary: {
      stops: 100,
      cancelled: 0,
      additional: 0,
      noData: 0,
      observed: 100,
      observedArrivals: 100,
      punctual6: SHARES[category],
      punctual16: 0.95,
      cancelledShare: 0,
      meanDelayS: 120,
      medianDelayS: 60,
      p90DelayS: 400,
      maxDelayS: 1200,
      platformChanged: 0,
      observedCarried: 0,
      observedPropagated: 0,
    },
    byDay: [],
    delayHistogram: [],
  };
}

function train(number: string): StatsTrain {
  return {
    kind: "train",
    period: { from: "2026-10-14", to: "2026-11-12", days: 30 },
    freshness: { refreshedAt: "2026-11-12T17:50:00.000Z", maxLagMinutes: 40, note: "lag" },
    generatedAt: new Date(NOW).toISOString(),
    number,
    operatorId: null,
    groups: [group("hsr"), group("rfast"), group("sbahn")],
  };
}

function appWith(
  source: ReliabilitySource | undefined,
  limit = 60,
  reads = readGate(),
  reliabilityDeadlineMs?: number,
) {
  const lines: string[] = [];
  const read: string[] = [];
  const counted: ReliabilitySource | undefined = source && {
    train: async (number, operatorId, range) => {
      read.push(number);
      return source.train(number, operatorId, range);
    },
  };
  const app = new Hono();
  registerJourneyRoutes(app, {
    router: {
      client: fixtureClient(loadPlanFixture("motis-plan-bremen-hamburg-all-modes.json")),
      datasetTag: "de-DELFI",
    },
    reliability: counted,
    logger: { error: (line) => void lines.push(line) },
    now: () => NOW,
    reliabilityLimiter: fixedWindowLimiter({ limit, windowMs: 60_000, now: () => NOW }),
    reliabilityReads: reads,
    ...(reliabilityDeadlineMs === undefined ? {} : { reliabilityDeadlineMs }),
  });
  return { app, lines, read };
}

const okSource: ReliabilitySource = { train: async (number) => train(number) };

async function journeys(app: Hono, query = QUERY) {
  const response = await app.request(`${JOURNEYS_PATH}?${query}`);
  expect(response.status).toBe(200);
  return JourneysResponse.parse(await response.json());
}

describe(`GET ${JOURNEYS_PATH}?sort=mostReliable`, () => {
  it("reads each train of the answer once from the statistics and ranks by the least punctual one", async () => {
    const { app, read } = appWith(okSource);
    const body = await journeys(app);
    expect(body.query.sort).toBe("mostReliable");
    const shares = body.journeys.map((journey) =>
      journey.reliability?.status === "known" ? journey.reliability.punctual6 : null,
    );
    expect(shares[0]).toBe(0.91);
    expect(shares.at(-1)).toBe(0.62);
    expect(new Set(read).size).toBe(read.length);
    expect(read).toContain("1028");
  });

  it("reads nothing again within ten minutes, the reliability route's cache", async () => {
    const { app, read } = appWith(okSource);
    await journeys(app);
    const first = read.length;
    await journeys(app);
    expect(read).toHaveLength(first);
  });

  it("rates the trains over the days before the shown instant, not the server's clock", async () => {
    const ranges: unknown[] = [];
    const { app, read } = appWith({
      train: async (number, _operatorId, range) => {
        ranges.push(range.to);
        return train(number);
      },
    });
    const shown = NOW - 7 * 86_400_000;
    await journeys(app, `${QUERY}&at=${new Date(shown).toISOString()}`);
    expect(new Set(ranges)).toEqual(new Set([reliabilityRange(shown).to]));
    const first = read.length;
    await journeys(app);
    expect(read).toHaveLength(2 * first);
  });

  it("answers the journeys without reliability once the client's statistics budget is spent", async () => {
    const { app, read } = appWith(okSource, 2);
    const body = await journeys(app);
    expect(read).toEqual([]);
    expect(
      body.journeys.every(
        (journey) =>
          journey.reliability?.status === "missing" && journey.reliability.reason === "unavailable",
      ),
    ).toBe(true);
  });

  it("answers the journeys without reliability while the statistics reads are taken, and logs nothing", async () => {
    const reads = readGate(1);
    reads.tryEnter();
    const { app, lines } = appWith(okSource, 60, reads);
    const body = await journeys(app);
    expect(body.journeys.every((journey) => journey.reliability?.status === "missing")).toBe(true);
    expect(lines).toEqual([]);
  });

  it("answers the journeys without reliability when the statistics fail, and logs why", async () => {
    const { app, lines } = appWith({ train: async () => Promise.reject(new Error("timeout")) });
    const body = await journeys(app);
    expect(body.journeys.length).toBeGreaterThan(0);
    expect(body.journeys.every((journey) => journey.reliability?.status === "missing")).toBe(true);
    expect(lines.join()).toContain("timeout");
  });

  it("answers the journeys without reliability where no statistics are configured", async () => {
    const { app } = appWith(undefined);
    const body = await journeys(app);
    expect(body.journeys.every((journey) => journey.reliability?.status === "missing")).toBe(true);
  });

  it("reads no statistics for any other order", async () => {
    const { app, read } = appWith(okSource);
    await journeys(app, QUERY.replace("mostReliable", "fastest"));
    expect(read).toEqual([]);
  });

  it("answers at the deadline with the trains read so far and the rest not_read", async () => {
    const hanging: (() => void)[] = [];
    let reads = 0;
    const slowAfterTwo: ReliabilitySource = {
      train: async (number) => {
        reads += 1;
        if (reads > 2) await new Promise<void>((done) => hanging.push(done));
        return train(number);
      },
    };
    const { app, read } = appWith(slowAfterTwo, 60, readGate(), 50);
    const began = performance.now();
    const body = await journeys(app);
    expect(performance.now() - began).toBeLessThan(1_500);
    expect(read).toHaveLength(3);
    const reasons = body.journeys.map((journey) =>
      journey.reliability?.status === "missing" ? journey.reliability.reason : "known",
    );
    expect(reasons).toContain("known");
    expect(reasons).toContain("not_read");
    expect(reasons).not.toContain("unavailable");
    for (const done of hanging) done();
  });

  it("stops reading statistics when the client goes away", async () => {
    const hanging: (() => void)[] = [];
    const slow: ReliabilitySource = {
      train: async (number) => {
        await new Promise<void>((done) => hanging.push(done));
        return train(number);
      },
    };
    const { app, read } = appWith(slow, 60, readGate(), 60_000);
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 30);
    const began = performance.now();
    const response = await app.request(`${JOURNEYS_PATH}?${QUERY}`, { signal: caller.signal });
    expect(performance.now() - began).toBeLessThan(1_500);
    expect(response.status).toBe(200);
    expect(read).toHaveLength(1);
    for (const done of hanging) done();
  });
});

describe(`GET ${JOURNEYS_PATH} journeys v2 validation`, () => {
  it.each([
    ["three via stops", "via=de:16051:8010101,de:09564:510,de:14713:8010205", "via"],
    ["a stay without its via stop", "viaStay=30", "viaStay"],
    ["a stay over the cap", "via=de:16051:8010101&viaStay=721", "viaStay.0"],
    ["a via stop that is the origin", "via=de:04011:13927", "via"],
    ["an unknown preset", "preset=local", "preset"],
    ["a buffer of 15 minutes", "transferBuffer=15", "transferBuffer"],
  ])("answers 400 for %s", async (_label, params, path) => {
    const { app } = appWith(okSource);
    const response = await app.request(
      `${JOURNEYS_PATH}?from=de:04011:13927&to=de:02000:10950&${params}`,
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string; issues: { path: string }[] };
    expect(body.error).toBe("invalid_request");
    expect(body.issues.map((issue) => issue.path)).toContain(path);
  });
});

describe(`GET ${JOURNEYS_PATH} via searches cost more of the budget`, () => {
  const VIA =
    "from=de:11000:900003201&to=de:09162:100&time=2026-11-17T06:00:00Z&via=de:16051:8010101,de:09564:510";

  function budget(limit: number) {
    const app = new Hono();
    registerJourneyRoutes(app, {
      router: {
        client: fixtureClient(
          loadPlanFixture("motis-plan-berlin-muenchen-via-erfurt-nuernberg.json"),
        ),
        datasetTag: "de-DELFI",
      },
      logger: { error: () => undefined },
      now: () => NOW,
      limiter: fixedWindowLimiter({ limit, windowMs: 60_000, now: () => NOW }),
    });
    return (query: string) => app.request(`${JOURNEYS_PATH}?${query}`);
  }

  it("charges two via stops with long stays 4 of the budget", async () => {
    const ask = budget(4);
    expect((await ask(`${VIA}&viaStay=100,30`)).status).toBe(200);
    const refused = await ask(`${VIA}&viaStay=100,30`);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "rate_limited" });
  });

  it("charges two via stops with short stays 3, so a plain query still fits a budget of 4", async () => {
    const ask = budget(4);
    expect((await ask(`${VIA}&viaStay=30,45`)).status).toBe(200);
    expect((await ask(QUERY)).status).toBe(200);
    expect((await ask(QUERY)).status).toBe(429);
  });

  it("charges a query without via stops 1, as before", async () => {
    const ask = budget(3);
    for (let index = 0; index < 3; index += 1) expect((await ask(QUERY)).status).toBe(200);
    expect((await ask(QUERY)).status).toBe(429);
  });
});

describe(`GET ${JOURNEYS_PATH} requests in flight`, () => {
  const PLAIN = "from=de:04011:13927&to=de:02000:10950&time=2026-11-17T06:00:00Z";
  const TWO_VIAS_LONG =
    "from=de:11000:900003201&to=de:09162:100&time=2026-11-17T06:00:00Z&via=de:16051:8010101,de:09564:510&viaStay=100,30";
  const TWO_VIAS_SHORT =
    "from=de:11000:900003201&to=de:09162:100&time=2026-11-17T06:00:00Z&via=de:16051:8010101,de:09564:510&viaStay=30,45";

  /** A router whose plan calls wait until released, or fail when their request is aborted. */
  function heldRouter() {
    const plan = loadPlanFixture("motis-plan-berlin-muenchen-via-erfurt-nuernberg.json");
    const waiting: (() => void)[] = [];
    const fetch = ((_input: URL | Request | string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        waiting.push(() => resolve(new Response(JSON.stringify(plan), { status: 200 })));
      })) as typeof globalThis.fetch;
    const client = createRouterClient({
      baseUrl: "http://127.0.0.1:8092",
      userAgent: "gerlines/0.0.0",
      fetch,
    });
    const release = () => {
      for (const done of waiting.splice(0)) done();
    };
    return { client, waiting, release };
  }

  /** A router that takes 20 calls at once, so only the caps per client and per /48 refuse. */
  function served(limit = 1_000) {
    const router = heldRouter();
    const app = new Hono();
    registerJourneyRoutes(app, {
      router: { client: router.client, datasetTag: "de-DELFI", maxInFlight: 20 },
      logger: { error: () => undefined },
      now: () => NOW,
      limiter: fixedWindowLimiter({ limit, windowMs: 60_000, now: () => NOW }),
      peerAddress: (context) => context.req.header("x-test-peer") ?? "192.0.2.1",
    });
    const ask = (query: string, peer = "192.0.2.7", signal?: AbortSignal) =>
      app.request(`${JOURNEYS_PATH}?${query}`, {
        headers: { "x-test-peer": peer },
        ...(signal ? { signal } : {}),
      });
    return { ...router, ask };
  }

  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it("refuses a busy client before charging the extra cost of a via search", async () => {
    const { ask, release, waiting } = served(JOURNEY_CLIENT_IN_FLIGHT_MAX + 4);
    const held = Array.from({ length: JOURNEY_CLIENT_IN_FLIGHT_MAX }, () => ask(PLAIN));
    await settle();
    expect(waiting).toHaveLength(JOURNEY_CLIENT_IN_FLIGHT_MAX);
    const busy = await ask(TWO_VIAS_LONG);
    expect(busy.status).toBe(429);
    expect(await busy.json()).toEqual({ error: "client_busy" });
    release();
    await Promise.all(held);
    const via = ask(TWO_VIAS_SHORT);
    await settle();
    release();
    expect((await via).status).toBe(200);
  });

  it("gives back the turn of a request whose client aborts it, so the planner's next search is not busy", async () => {
    const { ask, release, waiting } = served();
    const abandoned = Array.from({ length: JOURNEY_CLIENT_IN_FLIGHT_MAX }, () => {
      const caller = new AbortController();
      return { caller, response: ask(PLAIN, "192.0.2.7", caller.signal) };
    });
    await settle();
    expect(waiting).toHaveLength(JOURNEY_CLIENT_IN_FLIGHT_MAX);
    expect((await ask(PLAIN)).status).toBe(429);
    for (const { caller } of abandoned) caller.abort(new Error("superseded"));
    await Promise.allSettled(abandoned.map(({ response }) => response));
    waiting.splice(0);
    const next = ask(PLAIN);
    await settle();
    expect(waiting).toHaveLength(1);
    release();
    expect((await next).status).toBe(200);
  });

  it("keeps a /56 spread over many /64s at three requests in flight for its /48", async () => {
    expect(JOURNEY_NETWORK_IN_FLIGHT_MAX).toBe(3);
    const { ask, release, waiting } = served();
    const spread = Array.from(
      { length: 16 },
      (_, index) => `2001:db8:0:${(0x100 + index).toString(16)}::1`,
    );
    const held = spread.slice(0, 3).map((peer) => ask(PLAIN, peer));
    await settle();
    expect(waiting).toHaveLength(3);
    for (const peer of spread.slice(3)) {
      const refused = await ask(PLAIN, peer);
      expect(refused.status).toBe(429);
      expect(await refused.json()).toEqual({ error: "client_busy" });
    }
    const otherNetwork = ask(PLAIN, "2001:db8:1:100::1");
    await settle();
    expect(waiting).toHaveLength(4);
    release();
    expect((await Promise.all([...held, otherNetwork])).map((response) => response.status)).toEqual(
      [200, 200, 200, 200],
    );
    const again = ask(PLAIN, spread[15]);
    await settle();
    release();
    expect((await again).status).toBe(200);
  });

  it("leaves IPv4 clients at three each, however many share a /16", async () => {
    const { ask, release, waiting } = served();
    const peers = ["192.0.2.7", "192.0.2.8", "192.0.2.9"];
    const held = peers.flatMap((peer) => [1, 2, 3].map(() => ask(PLAIN, peer)));
    await settle();
    expect(waiting).toHaveLength(9);
    expect((await ask(PLAIN, "192.0.2.7")).status).toBe(429);
    release();
    expect((await Promise.all(held)).every((response) => response.status === 200)).toBe(true);
  });
});

describe(`GET ${JOURNEYS_PATH} bicycle and step-free options`, () => {
  const BASE = "from=de:04011:13927&to=de:02000:10950&time=2026-11-17T06:00:00Z";

  function serverWith(journeyOptions?: readonly ("bikes" | "stepFree")[]) {
    const client = fixtureClient(loadPlanFixture("motis-plan-bremen-hamburg-step-free.json"));
    const app = new Hono();
    registerJourneyRoutes(app, {
      router: {
        client,
        datasetTag: "de-DELFI",
        ...(journeyOptions ? { journeyOptions } : {}),
      },
      logger: { error: () => undefined },
      now: () => NOW,
    });
    return { app, client };
  }

  it.each([
    ["bikes=true", ["bikes"], ["bike_flags_sparse"]],
    ["stepFree=true", ["stepFree"], ["no_step_free_data"]],
    ["bikes=true&stepFree=true", ["bikes", "stepFree"], ["bike_flags_sparse", "no_step_free_data"]],
  ])(
    "refuses %s with option_unavailable and the reason while the server keeps it off",
    async (params, options, reasons) => {
      const { app, client } = serverWith();
      const response = await app.request(`${JOURNEYS_PATH}?${BASE}&${params}`);
      expect(response.status).toBe(400);
      const body = JourneyOptionUnavailable.parse(await response.json());
      expect(body.options.map((entry) => entry.option)).toEqual(options);
      expect(body.options.map((entry) => entry.reason)).toEqual(reasons);
      expect(body.options.every((entry) => entry.message.length > 40)).toBe(true);
      expect(client.requests).toEqual([]);
    },
  );

  it("names the measured share in the bicycle reason and makes no promise in the step-free one", async () => {
    const { app } = serverWith();
    const body = JourneyOptionUnavailable.parse(
      await (await app.request(`${JOURNEYS_PATH}?${BASE}&bikes=true&stepFree=true`)).json(),
    );
    expect(body.options[0]?.message).toContain("16 %");
    expect(body.options[1]?.message).toContain("could not promise a step-free journey");
  });

  it("lets an option sent as false through, asking the router for nothing", async () => {
    const { app, client } = serverWith();
    const response = await app.request(`${JOURNEYS_PATH}?${BASE}&bikes=false&stepFree=false`);
    expect(response.status).toBe(200);
    expect(client.requests[0]).not.toHaveProperty("requireBikeTransport");
    expect(client.requests[0]).not.toHaveProperty("pedestrianProfile");
  });

  it("passes an option the server allows through to the router", async () => {
    const { app, client } = serverWith(["stepFree"]);
    const allowed = await app.request(`${JOURNEYS_PATH}?${BASE}&stepFree=true`);
    expect(allowed.status).toBe(200);
    expect(client.requests[0]?.pedestrianProfile).toBe("WHEELCHAIR");
    const refused = await app.request(`${JOURNEYS_PATH}?${BASE}&bikes=true`);
    expect(refused.status).toBe(400);
  });

  it("says in a notice with the reason code what the data lacks when the server allows an option", async () => {
    const { app } = serverWith(["bikes", "stepFree"]);
    const body = JourneysResponse.parse(
      await (await app.request(`${JOURNEYS_PATH}?${BASE}&stepFree=true&bikes=true`)).json(),
    );
    expect(body.notices?.map((notice) => [notice.option, notice.reason])).toEqual([
      ["bikes", "bike_flags_sparse"],
      ["stepFree", "no_step_free_data"],
    ]);
    expect(body.notices?.[0]?.message).toContain("16 %");
    expect(body.notices?.[1]?.message).toContain("not known to be step-free");
  });

  it("carries no notice for an option sent as false or a query without options", async () => {
    const { app } = serverWith(["bikes", "stepFree"]);
    for (const query of [BASE, `${BASE}&stepFree=false&bikes=false`]) {
      const body = (await (await app.request(`${JOURNEYS_PATH}?${query}`)).json()) as object;
      expect(body).not.toHaveProperty("notices");
    }
  });
});

import { JOURNEYS_PATH } from "@gerlines/schema/journeys";
import { SEARCH_PATH } from "@gerlines/schema/search";
import { STATUS_PATH } from "@gerlines/schema/status";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import {
  ASSISTANT_CLASS,
  CLIENT_KEY_MIN_LENGTH,
  type ClientClasses,
  clientClassesFromEnv,
  clientKeyOf,
} from "./client-limit.ts";
import { ConfigurationError } from "./config.ts";
import { ASSISTANT_BUDGETS, JOURNEY_RATE_LIMIT, SEARCH_RATE_LIMIT } from "./limits.ts";
import { fixtureClient, loadPlanFixture } from "./router/fixtures.ts";
import type { PlanResponse, RouterClient } from "./router/motis.ts";

const KEY = "0123456789abcdef".repeat(4);
const OTHER_KEY = `wrong${KEY.slice(5)}`;
const NOW = Date.parse("2026-10-27T05:00:00Z");
const QUERY = "from=de:11000:900003201&to=de:09162:100&time=2026-10-27T06:00:00Z";

function silentLogger() {
  return { error: () => undefined };
}

function classes(env: Record<string, string>): ClientClasses {
  const found = clientClassesFromEnv(env);
  if (!found) throw new Error("no client classes in this environment");
  return found;
}

const headersOf = (peer: string, key?: string) => ({
  headers: {
    "x-test-peer": peer,
    ...(key === undefined ? {} : { authorization: `Bearer ${key}` }),
  },
});

describe("clientClassesFromEnv", () => {
  it("is off by default: no key, no class", () => {
    expect(clientClassesFromEnv({})).toBeNull();
    expect(clientClassesFromEnv({ API_ASSISTANT_KEY: "  " })).toBeNull();
  });

  it("gives the assistant the default budgets when only the key is set", () => {
    const found = classes({ API_ASSISTANT_KEY: KEY });
    expect(found.classes.map((entry) => entry.name)).toEqual([ASSISTANT_CLASS]);
    expect(found.classes[0]?.budgets).toEqual(ASSISTANT_BUDGETS);
  });

  it("reads budgets per route from API_ASSISTANT_LIMITS and keeps the defaults for the others", () => {
    const found = classes({
      API_ASSISTANT_KEY: KEY,
      API_ASSISTANT_LIMITS: "journeys=12, journeysInFlight=1,search=900",
    });
    expect(found.classes[0]?.budgets).toEqual({
      ...ASSISTANT_BUDGETS,
      journeys: 12,
      journeysInFlight: 1,
      search: 900,
    });
  });

  it.each([
    ["a short key", { API_ASSISTANT_KEY: "0123456789abcdef" }],
    ["a key with a space", { API_ASSISTANT_KEY: `${KEY.slice(0, 40)} ${KEY.slice(41)}` }],
    ["an unknown route", { API_ASSISTANT_KEY: KEY, API_ASSISTANT_LIMITS: "trains=5" }],
    ["a budget of zero", { API_ASSISTANT_KEY: KEY, API_ASSISTANT_LIMITS: "journeys=0" }],
    ["a budget that is no number", { API_ASSISTANT_KEY: KEY, API_ASSISTANT_LIMITS: "journeys=x" }],
    ["a route named twice", { API_ASSISTANT_KEY: KEY, API_ASSISTANT_LIMITS: "search=1,search=2" }],
    [
      "more router calls in flight than a browser key",
      {
        API_ASSISTANT_KEY: KEY,
        API_ASSISTANT_LIMITS: "journeysInFlight=4",
      },
    ],
    ["limits without a key", { API_ASSISTANT_LIMITS: "journeys=5" }],
  ])("refuses %s, and never prints the key", (_name, env) => {
    let thrown: unknown;
    try {
      clientClassesFromEnv(env);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ConfigurationError);
    expect(String((thrown as Error).message)).not.toContain(KEY.slice(0, CLIENT_KEY_MIN_LENGTH));
  });
});

describe("clientKeyOf with a client class", () => {
  const app = (found: ClientClasses | null) => {
    const keyOf = clientKeyOf({
      peerAddress: (context) => context.req.header("x-test-peer") ?? "192.0.2.1",
      classes: found,
    });
    return createApp({ logger: silentLogger(), now: () => NOW }).get("/probe", (context) =>
      context.text(keyOf(context)),
    );
  };

  it("keys a request with the assistant's key by its class, whatever its address", async () => {
    const probe = app(classes({ API_ASSISTANT_KEY: KEY }));
    const one = await (await probe.request("/probe", headersOf("192.0.2.7", KEY))).text();
    const two = await (await probe.request("/probe", headersOf("198.51.100.9", KEY))).text();
    expect(one).toBe(two);
    expect(one).not.toContain("192.0.2.7");
  });

  it.each([
    ["no header", undefined],
    ["another key", OTHER_KEY],
    ["the key without its last character", KEY.slice(0, -1)],
    ["the key in lower and upper case mixed", KEY.toUpperCase()],
    ["an empty bearer", ""],
  ])("keys a request with %s by its address, as a browser", async (_name, key) => {
    const probe = app(classes({ API_ASSISTANT_KEY: KEY }));
    const keyed = await (await probe.request("/probe", headersOf("192.0.2.7", key))).text();
    expect(keyed).toBe("192.0.2.7");
  });

  it("keys every request by its address while no class is configured", async () => {
    const probe = app(null);
    expect(await (await probe.request("/probe", headersOf("192.0.2.7", KEY))).text()).toBe(
      "192.0.2.7",
    );
  });

  it("reads only the Bearer scheme of Authorization", async () => {
    const probe = app(classes({ API_ASSISTANT_KEY: KEY }));
    const basic = await probe.request("/probe", {
      headers: { "x-test-peer": "192.0.2.7", authorization: `Basic ${KEY}` },
    });
    expect(await basic.text()).toBe("192.0.2.7");
  });
});

describe("the assistant's own budgets", () => {
  function appWith(found: ClientClasses | null, client?: RouterClient) {
    return createApp({
      logger: silentLogger(),
      now: () => NOW,
      clientClasses: found,
      peerAddress: (context) => context.req.header("x-test-peer") ?? "192.0.2.1",
      ...(client ? { router: { client, datasetTag: "de-DELFI" } } : {}),
    });
  }

  async function spend(
    app: ReturnType<typeof appWith>,
    path: string,
    times: number,
    init: ReturnType<typeof headersOf>,
  ): Promise<number[]> {
    const statuses: number[] = [];
    for (let i = 0; i < times; i += 1) statuses.push((await app.request(path, init)).status);
    return statuses;
  }

  it("a browser that spent its journeys budget leaves the assistant's untouched, and back", async () => {
    const found = classes({ API_ASSISTANT_KEY: KEY, API_ASSISTANT_LIMITS: "journeys=4" });
    const app = appWith(found, fixtureClient(loadPlanFixture("motis-plan-berlin-muenchen.json")));
    const path = `${JOURNEYS_PATH}?${QUERY}`;
    const browser = headersOf("127.0.0.1");
    const assistant = headersOf("127.0.0.1", KEY);

    const spent = await spend(app, path, JOURNEY_RATE_LIMIT + 1, browser);
    expect(spent.slice(0, JOURNEY_RATE_LIMIT).every((status) => status === 200)).toBe(true);
    expect(spent.at(-1)).toBe(429);
    expect(await spend(app, path, 5, assistant)).toEqual([200, 200, 200, 200, 429]);
    expect((await app.request(path, headersOf("127.0.0.2"))).status).toBe(200);
    expect((await app.request(path, browser)).status).toBe(429);
  });

  it("the assistant that spent its budget does not take a browser's", async () => {
    const found = classes({ API_ASSISTANT_KEY: KEY, API_ASSISTANT_LIMITS: "search=3" });
    const app = appWith(found);
    const path = `${SEARCH_PATH}?q=Berlin`;
    const statuses = await spend(app, path, 4, headersOf("192.0.2.7", KEY));
    expect(statuses.at(-1)).toBe(429);
    expect(statuses.slice(0, 3).every((status) => status !== 429)).toBe(true);
    const browser = await spend(app, path, SEARCH_RATE_LIMIT, headersOf("192.0.2.7"));
    expect(browser.every((status) => status !== 429)).toBe(true);
  });

  it("an unknown key falls back to the public class and its per-address budget", async () => {
    const found = classes({ API_ASSISTANT_KEY: KEY, API_ASSISTANT_LIMITS: "status=100" });
    const app = createApp({
      logger: silentLogger(),
      now: () => NOW,
      clientClasses: found,
      peerAddress: (context) => context.req.header("x-test-peer") ?? "192.0.2.1",
    });
    const forged = headersOf("192.0.2.7", OTHER_KEY);
    const statuses = await spend(app, STATUS_PATH, 61, forged);
    expect(statuses.at(-1)).toBe(429);
    expect((await app.request(STATUS_PATH, headersOf("192.0.2.7"))).status).toBe(429);
    expect((await app.request(STATUS_PATH, headersOf("192.0.2.7", KEY))).status).toBe(503);
  });

  it("keeps the assistant at its own router calls in flight, below a browser's three", async () => {
    const plan = loadPlanFixture("motis-plan-berlin-muenchen.json");
    const waiting: ((answer: PlanResponse) => void)[] = [];
    const client: RouterClient = {
      plan: () => new Promise<PlanResponse>((resolve) => void waiting.push(resolve)),
      health: async () => ({ ok: true, latencyMs: 1 }),
    };
    const found = classes({ API_ASSISTANT_KEY: KEY, API_ASSISTANT_LIMITS: "journeysInFlight=2" });
    const app = appWith(found, client);
    const path = `${JOURNEYS_PATH}?${QUERY}`;
    const held = [1, 2].map(() => app.request(path, headersOf("192.0.2.7", KEY)));
    await new Promise((resolve) => setImmediate(resolve));
    const third = await app.request(path, headersOf("192.0.2.8", KEY));
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({ error: "client_busy" });
    const browser = app.request(path, headersOf("192.0.2.7"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(waiting).toHaveLength(3);
    for (const answer of waiting.splice(0)) answer(plan);
    expect((await Promise.all([...held, browser])).map((response) => response.status)).toEqual([
      200, 200, 200,
    ]);
  });
});

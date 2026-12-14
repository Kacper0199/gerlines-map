import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { REACH_PATH, ReachResponse, reachDeparture } from "@gerlines/schema/reach";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { registerJourneyRoutes } from "../journeys/routes.ts";
import { JOURNEY_RATE_LIMIT, REACH_ROUTER_COST } from "../limits.ts";
import {
  createRouterClient,
  limitPlansInFlight,
  type MotisReachable,
  type ReachRequest,
  RouterBusyError,
  type RouterClient,
  RouterRejectedError,
} from "../router/motis.ts";
import { type ReachPlace, reachStations } from "./service.ts";

const recorded = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../test/fixtures/motis-one-to-all-frankfurt.json", import.meta.url)),
    "utf8",
  ),
) as { request: string; response: MotisReachable };

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PLACES: Readonly<Record<string, ReachPlace>> = {
  "de:06412:10": { id: uuid(1), name: "Frankfurt (Main) Hbf", lon: 8.66, lat: 50.1 },
  "de:08222:2417": { id: uuid(2), name: "Mannheim Hbf", lon: 8.47, lat: 49.48 },
  "de:05315:11201": { id: uuid(3), name: "Köln Hbf", lon: 6.96, lat: 50.94 },
  "de:11000:900003201": { id: uuid(4), name: "Berlin Hbf", lon: 13.37, lat: 52.53 },
  "de:09162:100": { id: uuid(5), name: "München Hbf", lon: 11.56, lat: 48.14 },
};
const placeOfStop = (stopId: string) => PLACES[stopId.split(":").slice(0, 3).join(":")] ?? null;
const AT = Date.parse("2026-11-13T15:22:00Z");

function routerOf(reach: RouterClient["reach"]): RouterClient {
  return {
    plan: () => Promise.reject(new Error("no plan here")),
    ...(reach ? { reach } : {}),
    health: async () => ({ ok: true, latencyMs: 1 }),
  };
}

function appOf(
  reach: RouterClient["reach"],
  routableStop: (stopId: string) => string | null = () => null,
) {
  const app = new Hono();
  registerJourneyRoutes(app, {
    router: { client: routerOf(reach), datasetTag: "de-DELFI" },
    logger: { error: () => undefined },
    now: () => AT,
    peerAddress: () => "192.0.2.1",
    placeOfStop,
    routableStop,
  });
  return app;
}

const ask = (app: Hono, query: string) => app.request(`${REACH_PATH}?${query}`);

describe("the reach of a station", () => {
  it("leaves at the quarter hour at or after the shown instant", () => {
    expect(new Date(reachDeparture(AT)).toISOString()).toBe("2026-11-13T15:30:00.000Z");
    expect(reachDeparture(reachDeparture(AT))).toBe(reachDeparture(AT));
  });

  it("asks MOTIS as recorded and reads its answer", async () => {
    const urls: string[] = [];
    const client = createRouterClient({
      baseUrl: "http://127.0.0.1:8092",
      userAgent: "gerlines/0.0.0",
      fetch: (async (url: URL) => {
        urls.push(`${url.pathname}${url.search}`);
        return Response.json(recorded.response);
      }) as unknown as typeof fetch,
    });
    const app = appOf(client.reach);
    const response = await ask(app, "from=de:06412:10&at=2026-11-13T15:22:00Z");
    const body = ReachResponse.parse(await response.json());

    expect(urls).toEqual([recorded.request]);
    expect(body.departAt).toBe("2026-11-13T15:30:00.000Z");
    expect(body.stations.map(([, name, , , minutes, changes]) => [name, minutes, changes])).toEqual(
      [
        ["Mannheim Hbf", 57, 1],
        ["Köln Hbf", 75, 0],
        ["München Hbf", 244, 1],
        ["Berlin Hbf", 289, 0],
      ],
    );
  });

  it("asks the router once for a station and quarter hour and cuts shorter times from it", async () => {
    const asked: ReachRequest[] = [];
    const app = appOf(async (request) => {
      asked.push(request);
      return recorded.response;
    });
    const [long, short] = await Promise.all([
      ask(app, "from=de:06412:10&at=2026-11-13T15:16:00Z"),
      ask(app, "from=de:06412:10:15:2&at=2026-11-13T15:29:00Z&maxMinutes=75"),
    ]);
    expect(ReachResponse.parse(await long.json()).stations).toHaveLength(4);
    const cut = ReachResponse.parse(await short.json());
    expect(cut.maxMinutes).toBe(75);
    expect(cut.stations.map(([, name]) => name)).toEqual(["Mannheim Hbf", "Köln Hbf"]);
    expect(asked).toHaveLength(1);
    await ask(app, "from=de:06412:10&at=2026-11-13T15:31:00Z");
    expect(asked).toHaveLength(2);
  });

  it("says how far a router with a lower limit looks, and remembers the limit", async () => {
    const asked: number[] = [];
    const app = appOf(async ({ maxMinutes }) => {
      asked.push(maxMinutes);
      if (maxMinutes > 90) {
        throw new RouterRejectedError(422, `maxTravelTime too large (${maxMinutes} > 90). The`);
      }
      return recorded.response;
    });
    const answer = await ask(app, "from=de:06412:10&at=2026-11-13T15:22:00Z");
    const body = ReachResponse.parse(await answer.json());
    expect(body.maxMinutes).toBe(90);
    expect(body.stations).toHaveLength(2);
    await ask(app, "from=de:06412:10&at=2026-11-13T15:52:00Z");
    expect(asked).toEqual([360, 90, 90]);
  });

  it("asks again with a row of the station the router holds, and keeps no failure", async () => {
    const asked: string[] = [];
    const reach = async ({ place }: ReachRequest) => {
      asked.push(place);
      if (place === "de-DELFI_de:06412:10") throw new RouterRejectedError(404, "not there");
      return recorded.response;
    };
    const without = appOf(reach);
    expect((await ask(without, "from=de:06412:10")).status).toBe(404);
    expect((await ask(without, "from=de:06412:10")).status).toBe(404);
    const withRow = appOf(reach, () => "de:06412:10:15:2");
    expect((await ask(withRow, "from=de:06412:10")).status).toBe(200);
    expect(asked).toHaveLength(4);
  });

  it("answers 503 with Retry-After while the search index is not loaded, and keeps nothing", async () => {
    let loaded = false;
    const asked: string[] = [];
    const app = new Hono();
    registerJourneyRoutes(app, {
      router: {
        client: routerOf(async ({ place }) => {
          asked.push(place);
          return recorded.response;
        }),
        datasetTag: "de-DELFI",
      },
      logger: { error: () => undefined },
      now: () => AT,
      peerAddress: () => "192.0.2.1",
      placeOfStop: (stopId) => (loaded ? placeOfStop(stopId) : null),
      indexLoaded: () => loaded,
    });
    const early = await ask(app, "from=de:06412:10&at=2026-11-13T15:22:00Z");
    expect(early.status).toBe(503);
    expect(early.headers.get("Retry-After")).toBe("5");
    expect(early.headers.get("Cache-Control")).toBe("no-store");
    expect(await early.json()).toEqual({ error: "search_unavailable" });
    expect(asked).toEqual([]);
    loaded = true;
    const body = await (await ask(app, "from=de:06412:10&at=2026-11-13T15:22:00Z")).json();
    expect(ReachResponse.parse(body).stations).toHaveLength(4);
  });

  it("refuses a malformed query and answers without a router that can do it", async () => {
    const app = appOf(undefined);
    const bad = await ask(app, "from=a%20b&maxMinutes=361&at=noon");
    expect(bad.status).toBe(400);
    const { issues } = (await bad.json()) as { issues: { path: string }[] };
    expect(issues.map(({ path }) => path)).toEqual(["from", "maxMinutes", "at"]);
    expect((await ask(app, "from=de:06412:10")).status).toBe(503);
  });

  it("gives one client one router call at a time and answers it from memory beside it", async () => {
    const { promise: wait, resolve: finish } = Promise.withResolvers<void>();
    const asked: string[] = [];
    const app = appOf(async ({ place }) => {
      asked.push(place);
      if (asked.length > 1) await wait;
      return recorded.response;
    });
    const held = "from=de:06412:10&at=2026-11-13T15:22:00Z";
    expect((await ask(app, held)).status).toBe(200);
    const running = ask(app, "from=de:08222:2417&at=2026-11-13T15:22:00Z");
    const second = await ask(app, "from=de:05315:11201&at=2026-11-13T15:22:00Z");
    expect(second.status).toBe(429);
    expect(await second.json()).toEqual({ error: "client_busy" });
    expect((await ask(app, held)).status).toBe(200);
    finish();
    expect((await running).status).toBe(200);
    expect(asked).toHaveLength(2);
    expect((await ask(app, "from=de:05315:11201&at=2026-11-13T15:22:00Z")).status).toBe(200);
  });

  it("charges a reach the router must answer more than one held in memory", async () => {
    const passed = async (path: (index: number) => string) => {
      const app = appOf(async () => recorded.response);
      let count = 0;
      while (count < 40 && (await ask(app, path(count))).status === 200) count += 1;
      return count;
    };
    const day = Date.parse("2026-11-13T00:00:00Z");
    const quarter = (index: number) => new Date(day + index * 15 * 60_000).toISOString();
    expect(await passed((index) => `from=de:06412:10&at=${quarter(index)}`)).toBe(
      JOURNEY_RATE_LIMIT / REACH_ROUTER_COST,
    );
    expect(await passed(() => `from=de:06412:10&at=${quarter(0)}`)).toBe(
      JOURNEY_RATE_LIMIT - REACH_ROUTER_COST + 1,
    );
  });

  it("runs at most two reach calls at once and leaves the other slots to journeys", async () => {
    const { promise: wait, resolve: finish } = Promise.withResolvers<void>();
    const client = limitPlansInFlight(
      routerOf(async () => {
        await wait;
        return recorded.response;
      }),
      6,
    );
    const request = { place: "a", time: "", maxMinutes: 60, transitModes: [] };
    const running = [client.reach?.(request), client.reach?.(request)];
    await expect(client.reach?.(request)).rejects.toBeInstanceOf(RouterBusyError);
    finish();
    await Promise.all(running);
    await expect(client.reach?.(request)).resolves.toBe(recorded.response);
  });
});

describe("two records of one station", () => {
  const places: Readonly<Record<string, ReachPlace>> = {
    bad: { id: uuid(11), name: "Basel Bad", lon: 7.607805, lat: 47.567288 },
    flix: { id: uuid(12), name: "Basel Bad (FlixTrain)", lon: 7.606924, lat: 47.567793 },
    north: { id: uuid(13), name: "Neustadt (Holst)", lon: 10.81, lat: 54.1 },
    south: { id: uuid(14), name: "Neustadt (Aisch)", lon: 10.61, lat: 49.58 },
    duisburg: { id: uuid(16), name: "Duisburg Hbf", lon: 6.774528, lat: 51.430453 },
    duisburgEast: { id: uuid(17), name: "Duisburg Hbf", lon: 6.777266, lat: 51.429918 },
    sbb: { id: uuid(15), name: "Basel SBB", lon: 7.5895, lat: 47.5476 },
  };
  const answer = (...stops: [string, number, number][]) =>
    ({
      all: stops.map(([stop, duration, k]) => ({ place: { stopId: `t_${stop}` }, duration, k })),
    }) as unknown as MotisReachable;
  const read = (origin: ReachPlace | null, ...stops: [string, number, number][]) =>
    reachStations(answer(...stops), "t_", origin, (id) => places[id] ?? null);

  it("are one station under the plain name with the earliest arrival", () => {
    const found = read(null, ["bad", 170, 2], ["flix", 165, 1], ["north", 60, 1], ["south", 70, 1]);
    expect(found.map(([id, name, , , minutes, changes]) => [id, name, minutes, changes])).toEqual([
      [uuid(13), "Neustadt (Holst)", 60, 0],
      [uuid(14), "Neustadt (Aisch)", 70, 0],
      [uuid(11), "Basel Bad", 165, 0],
    ]);
  });

  it("are one station when both carry the same name, as the two of Duisburg Hbf 199 m apart", () => {
    const found = read(null, ["duisburg", 128, 2], ["duisburgEast", 125, 2]);
    expect(found.map(([, name, , , minutes]) => [name, minutes])).toEqual([["Duisburg Hbf", 125]]);
  });

  it("leave the reach when one of them is the origin", () => {
    const found = read(places.bad ?? null, ["flix", 2, 1], ["sbb", 6, 1]);
    expect(found.map(([, name]) => name)).toEqual(["Basel SBB"]);
  });
});

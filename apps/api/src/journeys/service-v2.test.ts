import {
  answersReliability,
  answersVia,
  JOURNEY_SORTS,
  type Journey,
  JourneysResponse,
  type JourneyWithReliability,
  type JourneyWithVia,
} from "@gerlines/schema/journeys";
import { describe, expect, it } from "vitest";
import { fixtureClient, loadPlanFixture, type RecordingClient } from "../router/fixtures.ts";
import {
  createRouterClient,
  type PlanRequest,
  type PlanResponse,
  type RouterClient,
  RouterRejectedError,
} from "../router/motis.ts";
import { type JourneyQueryInput, journeyQuerySchema } from "./query.ts";
import { RANKINGS } from "./rank.ts";
import type { ReliabilityLookup } from "./reliable.ts";
import { MAX_ROUTER_CALLS, searchJourneys, VIA_FIRST_PAGE_TIMEOUT_MS } from "./service.ts";

const BERLIN = "de:11000:900003201";
const MUENCHEN = "de:09162:100";
const ERFURT = "de:16051:8010101";
const NUERNBERG = "de:09564:510";
const BREMEN = "de:04011:13927";
const HAMBURG = "de:02000:10950";
const KOELN = "de:05315:11201";
const TRIER = "de:07211:1318";
const OBERBETTINGEN = "de:07233:30669";
const OBERBETTINGEN_ROW = "de:07233:30669:2:2_G";
const TIME = "2026-11-17T06:00:00Z";

function parse(input: Partial<JourneyQueryInput>) {
  return journeyQuerySchema.parse({ from: BERLIN, to: MUENCHEN, time: TIME, ...input });
}

async function run(
  input: Partial<JourneyQueryInput>,
  fixture: string,
  extra: { reliability?: ReliabilityLookup; client?: RecordingClient } = {},
) {
  const client = extra.client ?? fixtureClient(loadPlanFixture(fixture));
  const answer = await searchJourneys(parse(input), {
    client,
    datasetTag: "de-DELFI",
    now: () => 0,
    ...(extra.reliability ? { reliability: extra.reliability } : {}),
  });
  expect(JourneysResponse.parse(answer)).toEqual(answer);
  return { client, answer, request: client.requests[0] as PlanRequest };
}

const transitGaps = (journey: Journey) => {
  const legs = journey.legs.filter((leg) => leg.kind === "transit");
  return legs.slice(1).map((leg, index) => {
    const before = legs[index];
    return (Date.parse(leg.departure) - Date.parse(before?.arrival ?? "")) / 60_000;
  });
};

describe("searchJourneys via stops (recorded answers of 2026-11-17)", () => {
  it("sends the via stop with its stay and names where every journey visits it", async () => {
    const { answer, request } = await run(
      { via: ERFURT, viaStay: "60" },
      "motis-plan-berlin-muenchen-via-erfurt-60.json",
    );
    expect(request).toMatchObject({ via: [`de-DELFI_${ERFURT}`], viaMinimumStay: [60] });
    expect(request.timeoutMs).toBe(VIA_FIRST_PAGE_TIMEOUT_MS);
    expect(VIA_FIRST_PAGE_TIMEOUT_MS).toBe(8_000);
    expect(answer.query).toMatchObject({ via: [ERFURT], viaStay: [60] });
    expect(answer.journeys).toHaveLength(5);
    for (const journey of answer.journeys) {
      expect(journey.via).toHaveLength(1);
      expect(journey.via?.[0]).toMatchObject({ stopId: ERFURT, found: true, inTrain: false });
      expect(journey.via?.[0]?.stayS).toBeGreaterThanOrEqual(3600);
    }
  });

  it("sends a stay of 0 for a via stop without one and finds the journey staying in the ICE", async () => {
    const { answer, request } = await run(
      { via: ERFURT },
      "motis-plan-berlin-muenchen-via-erfurt-0.json",
    );
    expect(request.viaMinimumStay).toEqual([0]);
    expect(answer.query.viaStay).toEqual([0]);
    expect(answer.journeys.every((journey) => journey.via?.[0]?.inTrain === true)).toBe(true);
    expect(answer.journeys.every((journey) => journey.transfers === 0)).toBe(true);
  });

  it("matches a via stop by the station the search index gives it and the journey's stop", async () => {
    const SIBLING = "de:16051:9999999";
    const stations = (stopId: string) =>
      stopId === SIBLING || stopId.startsWith(ERFURT) ? "erfurt-hbf" : null;
    const answer = await searchJourneys(parse({ via: SIBLING, viaStay: "60" }), {
      client: fixtureClient(loadPlanFixture("motis-plan-berlin-muenchen-via-erfurt-60.json")),
      datasetTag: "de-DELFI",
      now: () => 0,
      stationOf: stations,
    });
    expect(answer.journeys.map((journey) => journey.via?.[0]?.matchedBy)).toEqual(
      Array(5).fill("station"),
    );
    const unmatched = await searchJourneys(parse({ via: SIBLING, viaStay: "60" }), {
      client: fixtureClient(loadPlanFixture("motis-plan-berlin-muenchen-via-erfurt-60.json")),
      datasetTag: "de-DELFI",
      now: () => 0,
    });
    expect(unmatched.journeys.every((journey) => journey.via?.[0]?.found === false)).toBe(true);
  });

  it("narrows an answer with via stops to journeys that carry via, keyed on its query", async () => {
    const { answer } = await run(
      { via: ERFURT, viaStay: "60" },
      "motis-plan-berlin-muenchen-via-erfurt-60.json",
    );
    expect(answersVia(answer)).toBe(true);
    if (!answersVia(answer)) throw new Error("an answer with via stops");
    const visits: JourneyWithVia["via"][] = answer.journeys.map((journey) => journey.via);
    expect(visits.every((via) => via.length === 1)).toBe(true);
    expect(answersReliability(answer)).toBe(false);
    const plain = await run({}, "motis-plan-berlin-muenchen.json");
    expect(answersVia(plain.answer)).toBe(false);
  });

  it("narrows a most reliable answer to journeys that carry their reliability", async () => {
    const { answer } = await run(
      { from: BREMEN, to: HAMBURG, sort: "mostReliable" },
      "motis-plan-bremen-hamburg-all-modes.json",
      { reliability: async () => null },
    );
    expect(answersReliability(answer)).toBe(true);
    if (!answersReliability(answer)) throw new Error("a most reliable answer");
    const statuses: JourneyWithReliability["reliability"]["status"][] = answer.journeys.map(
      (journey) => journey.reliability.status,
    );
    expect(new Set(statuses)).toEqual(new Set(["missing"]));
  });

  it("keeps two via stops in their order with their stays", async () => {
    const { answer, request } = await run(
      { via: `${ERFURT},${NUERNBERG}`, viaStay: "30,45" },
      "motis-plan-berlin-muenchen-via-erfurt-nuernberg.json",
    );
    expect(request).toMatchObject({
      via: [`de-DELFI_${ERFURT}`, `de-DELFI_${NUERNBERG}`],
      viaMinimumStay: [30, 45],
    });
    for (const journey of answer.journeys) {
      expect(journey.via?.map((visit) => visit.name)).toEqual(["Erfurt Hbf", "Nürnberg Hbf"]);
      expect(journey.via?.[0]?.stayS).toBeGreaterThanOrEqual(30 * 60);
      expect(journey.via?.[1]?.stayS).toBeGreaterThanOrEqual(45 * 60);
    }
  });

  it("asks again with a routable row when the router does not hold the via station, and answers the asked id", async () => {
    const answer = loadPlanFixture("motis-plan-koeln-trier-via-oberbettingen.json");
    const requests: PlanRequest[] = [];
    const client: RecordingClient = {
      requests,
      plan: async (request) => {
        requests.push(request);
        const place = request.via?.find((stop) => stop === `de-DELFI_${OBERBETTINGEN}`);
        if (place) {
          throw new RouterRejectedError(404, `Could not find timetable location "${place}"`);
        }
        return answer;
      },
      health: async () => ({ ok: true, latencyMs: 1 }),
    };
    const result = await searchJourneys(
      parse({ from: KOELN, to: TRIER, via: OBERBETTINGEN, viaStay: "30" }),
      {
        client,
        datasetTag: "de-DELFI",
        now: () => 0,
        routableStop: (stopId) => (stopId === OBERBETTINGEN ? OBERBETTINGEN_ROW : null),
      },
    );
    expect(requests.map((request) => request.via)).toEqual([
      [`de-DELFI_${OBERBETTINGEN}`],
      [`de-DELFI_${OBERBETTINGEN_ROW}`],
    ]);
    expect(result.routerCalls).toBe(2);
    expect(result.query.via).toEqual([OBERBETTINGEN]);
    for (const journey of result.journeys) {
      expect(journey.via?.[0]).toMatchObject({ stopId: OBERBETTINGEN, found: true });
      expect(journey.via?.[0]?.stayS).toBeGreaterThanOrEqual(1800);
    }
  });

  it("asks at most three times when origin, destination and via stop all need a routable row", async () => {
    const unknown = new Set(["de-DELFI_a:1", "de-DELFI_b:1", "de-DELFI_c:1"]);
    const requests: PlanRequest[] = [];
    const client: RouterClient = {
      plan: async (request) => {
        requests.push(request);
        const place = [request.fromPlace, request.toPlace, ...(request.via ?? [])].find((stop) =>
          unknown.has(stop),
        );
        if (place) {
          throw new RouterRejectedError(404, `Could not find timetable location "${place}"`);
        }
        return loadPlanFixture("motis-plan-berlin-muenchen.json");
      },
      health: async () => ({ ok: true, latencyMs: 1 }),
    };
    await expect(
      searchJourneys(parse({ from: "a:1", to: "b:1", via: "c:1" }), {
        client,
        datasetTag: "de-DELFI",
        now: () => 0,
        routableStop: (stopId) => `${stopId}:row`,
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(requests).toHaveLength(MAX_ROUTER_CALLS);
  });

  it("keeps the via stops on the pages it fills up with", async () => {
    const first = loadPlanFixture("motis-plan-berlin-muenchen-via-erfurt-60.json");
    const pages: Record<string, PlanResponse> = {
      first,
      [first.nextPageCursor ?? ""]: { ...first, itineraries: [] },
    };
    const requests: PlanRequest[] = [];
    const client: RecordingClient = {
      requests,
      plan: async (request) => {
        requests.push(request);
        return pages[request.pageCursor ?? "first"] ?? { itineraries: [] };
      },
      health: async () => ({ ok: true, latencyMs: 1 }),
    };
    const { answer } = await run({ via: ERFURT, viaStay: "60", operators: "Flix" }, "unused", {
      client,
    });
    expect(requests.length).toBeGreaterThan(1);
    expect(requests.length).toBeLessThanOrEqual(MAX_ROUTER_CALLS);
    expect(requests.every((request) => request.via?.[0] === `de-DELFI_${ERFURT}`)).toBe(true);
    expect(
      answer.journeys.every((journey) => journey.operators.every((name) => /Flix/.test(name))),
    ).toBe(true);
  });
});

describe("searchJourneys presets", () => {
  it("regional asks the router without high-speed, long-distance, night trains and coaches, and echoes the categories it used", async () => {
    const { answer, request } = await run(
      { preset: "regional" },
      "motis-plan-berlin-muenchen-regional-preset.json",
    );
    expect(request.transitModes).toEqual([
      "REGIONAL_RAIL",
      "SUBURBAN",
      "SUBWAY",
      "TRAM",
      "FUNICULAR",
      "BUS",
      "FERRY",
      "AERIAL_LIFT",
      "OTHER",
    ]);
    expect(answer.query).toMatchObject({
      preset: "regional",
      categories: ["rfast", "reg", "sbahn", "urban", "bus", "other"],
    });
    expect(answer.removedBy).toEqual({ category: 0, product: 0, operator: 0, preset: 0 });
    expect(answer.journeys).toHaveLength(5);
    const categories = new Set<string>(answer.journeys.flatMap((journey) => journey.categories));
    for (const dropped of ["hsr", "ld", "night"]) expect(categories.has(dropped)).toBe(false);
  });

  it("regional removes a journey whose stay-seated block holds a coach", async () => {
    const plan = structuredClone(
      loadPlanFixture("motis-plan-berlin-muenchen-regional-preset.json"),
    );
    const leg = plan.itineraries[0]?.legs.find((candidate) => candidate.mode === "REGIONAL_RAIL");
    if (!leg) throw new Error("fixture journey has a regional train");
    leg.mode = "COACH";
    leg.routeType = 201;
    const { answer } = await run({ preset: "regional" }, "unused", { client: fixtureClient(plan) });
    expect(answer.removedBy.category).toBe(1);
    expect(answer.journeys).toHaveLength(4);
  });

  it("regional narrows chosen categories too", async () => {
    const { answer, request } = await run(
      { preset: "regional", categories: "hsr,rfast,reg" },
      "motis-plan-berlin-muenchen-regional-preset.json",
    );
    expect(answer.query.categories).toEqual(["rfast", "reg"]);
    expect(request.transitModes).toEqual(["REGIONAL_RAIL"]);
  });

  it("fast keeps the journeys with an ICE or IC on Bremen to Hamburg and counts the regional ones as removed", async () => {
    const { answer, request } = await run(
      { from: BREMEN, to: HAMBURG, preset: "fast" },
      "motis-plan-bremen-hamburg-all-modes.json",
    );
    expect(request.numItineraries).toBe(12);
    expect(request.transitModes).toBeUndefined();
    expect(answer.journeys).toHaveLength(7);
    expect(answer.removedBy).toEqual({ category: 0, product: 0, operator: 0, preset: 5 });
    expect(answer.removedByFilter).toBe(5);
    expect(
      answer.journeys.every((journey) =>
        journey.categories.some((category) => category === "hsr" || category === "ld"),
      ),
    ).toBe(true);
  });

  it("fast keeps every journey when none rides a high-speed or long-distance train", async () => {
    const { answer } = await run(
      { preset: "fast" },
      "motis-plan-berlin-muenchen-regional-preset.json",
    );
    expect(answer.journeys).toHaveLength(5);
    expect(answer.removedBy.preset).toBe(0);
  });

  it("all answers the same journeys as no preset", async () => {
    const plain = await run(
      { from: BREMEN, to: HAMBURG },
      "motis-plan-bremen-hamburg-all-modes.json",
    );
    const all = await run(
      { from: BREMEN, to: HAMBURG, preset: "all" },
      "motis-plan-bremen-hamburg-all-modes.json",
    );
    expect(all.answer.journeys).toEqual(plain.answer.journeys);
    expect(all.request).toEqual(plain.request);
    expect(all.answer.query.preset).toBe("all");
    expect(all.answer.removedBy.preset).toBe(0);
  });
});

describe("searchJourneys transfer buffer, step-free and bicycle switches", () => {
  it("adds 10 minutes to every change: the recorded changes at Hamburg-Harburg take at least 10 minutes", async () => {
    const { answer, request } = await run(
      { from: BREMEN, to: HAMBURG, transferBuffer: "10" },
      "motis-plan-bremen-hamburg-buffer-10.json",
    );
    expect(request.additionalTransferTime).toBe(10);
    expect(answer.query.transferBuffer).toBe(10);
    const gaps = answer.journeys.flatMap(transitGaps);
    expect(gaps.length).toBeGreaterThan(0);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(10);
  });

  it("sends no buffer for 0 and echoes it", async () => {
    const { answer, request } = await run(
      { from: BREMEN, to: HAMBURG, transferBuffer: "0" },
      "motis-plan-bremen-hamburg-all-modes.json",
    );
    expect(request).not.toHaveProperty("additionalTransferTime");
    expect(answer.query.transferBuffer).toBe(0);
  });

  it("asks for the wheelchair walking profile when step-free is on", async () => {
    const { answer, request } = await run(
      { from: BREMEN, to: HAMBURG, stepFree: "true" },
      "motis-plan-bremen-hamburg-step-free.json",
    );
    expect(request.pedestrianProfile).toBe("WHEELCHAIR");
    expect(answer.query.stepFree).toBe(true);
    expect(answer.journeys).toHaveLength(5);
    const off = await run(
      { from: BREMEN, to: HAMBURG, stepFree: "false" },
      "motis-plan-bremen-hamburg-all-modes.json",
    );
    expect(off.request).not.toHaveProperty("pedestrianProfile");
    expect(off.answer.query.stepFree).toBe(false);
  });

  it("asks for bicycle carriage and answers the empty result the timetable gives Berlin to München", async () => {
    const { answer, request } = await run(
      { bikes: "true" },
      "motis-plan-berlin-muenchen-bikes.json",
    );
    expect(request.requireBikeTransport).toBe(true);
    expect(answer.query.bikes).toBe(true);
    expect(answer.journeys).toEqual([]);
  });
});

describe("searchJourneys sort=mostReliable", () => {
  const share: Record<string, number> = { hsr: 0.62, rfast: 0.91, sbahn: 0.88 };
  const lookup: ReliabilityLookup = async (keys) =>
    keys.map((key) => ({
      status: "known",
      ...key,
      punctual6: share[key.category] ?? 0.5,
      observedArrivals: 40,
      runs: 10,
      firstDay: "2026-10-18",
    }));

  it("orders by the least punctual train and gives each journey its reliability", async () => {
    const { answer } = await run(
      { from: BREMEN, to: HAMBURG, sort: "mostReliable", results: "10" },
      "motis-plan-bremen-hamburg-all-modes.json",
      { reliability: lookup },
    );
    expect(answer.query.sort).toBe("mostReliable");
    const shares = answer.journeys.map((journey) =>
      journey.reliability?.status === "known" ? journey.reliability.punctual6 : null,
    );
    expect(shares).toEqual([...shares].sort((a, b) => (b ?? 0) - (a ?? 0)));
    expect(shares[0]).toBe(0.91);
    expect(shares).toContain(0.88);
    expect(shares.at(-1)).toBe(0.62);
    const tags = answer.journeys.flatMap((journey) => journey.tags);
    expect(tags.sort()).toEqual([...JOURNEY_SORTS].sort());
  });

  it("orders by earliest arrival with every journey unavailable when the statistics cannot be read", async () => {
    const { answer } = await run(
      { from: BREMEN, to: HAMBURG, sort: "mostReliable" },
      "motis-plan-bremen-hamburg-all-modes.json",
      { reliability: async () => null },
    );
    expect(
      answer.journeys.every(
        (journey) =>
          journey.reliability?.status === "missing" && journey.reliability.reason === "unavailable",
      ),
    ).toBe(true);
    for (let index = 1; index < answer.journeys.length; index += 1) {
      const pair = [answer.journeys[index - 1], answer.journeys[index]] as [Journey, Journey];
      expect(RANKINGS.earliestArrival(...pair)).toBeLessThan(0);
    }
  });

  it("gives no journey a reliability under any other order", async () => {
    const { answer } = await run(
      { from: BREMEN, to: HAMBURG, sort: "fastest" },
      "motis-plan-bremen-hamburg-all-modes.json",
      { reliability: lookup },
    );
    expect(answer.journeys.every((journey) => !("reliability" in journey))).toBe(true);
    expect(answer.journeys.every((journey) => !("via" in journey))).toBe(true);
  });

  it("keeps the plan timeout for a search without via stops", async () => {
    const { request } = await run(
      { from: BREMEN, to: HAMBURG },
      "motis-plan-bremen-hamburg-all-modes.json",
    );
    expect(request).not.toHaveProperty("timeoutMs");
  });
});

describe("a v1 query over an answer with malformed intermediate stops", () => {
  function overHttp(body: unknown): RouterClient {
    return createRouterClient({
      baseUrl: "http://127.0.0.1:8092",
      userAgent: "gerlines/0.0.0",
      fetch: (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch,
    });
  }

  it("answers exactly as over the clean answer", async () => {
    const clean = loadPlanFixture("motis-plan-berlin-muenchen-via-erfurt-0.json");
    const broken = structuredClone(clean) as unknown as {
      itineraries: { legs: { intermediateStops?: unknown; to: { parentId?: unknown } }[] }[];
    };
    for (const itinerary of broken.itineraries) {
      for (const leg of itinerary.legs) {
        leg.intermediateStops = [{ name: "no coordinates" }, 7];
        leg.to.parentId = { not: "a string" };
      }
    }
    const context = { datasetTag: "de-DELFI", now: () => 0 };
    const query = parse({});
    const fromClean = await searchJourneys(query, { ...context, client: overHttp(clean) });
    const fromBroken = await searchJourneys(query, { ...context, client: overHttp(broken) });
    expect(fromBroken).toEqual(fromClean);
    expect(fromBroken.journeys).toHaveLength(5);
  });
});

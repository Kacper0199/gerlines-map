import { JOURNEYS_PATH } from "@gerlines/schema/journeys";
import { Hono } from "hono";
import { expect, it } from "vitest";
import { JOURNEY_REALTIME_CLIENT_READS_MAX } from "../limits.ts";
import { fixtureClient, loadPlanFixture } from "../router/fixtures.ts";
import { readGate } from "../stats/reads.ts";
import type { JourneyRealtime } from "./realtime.ts";
import { registerJourneyRoutes } from "./routes.ts";

const AT = Date.parse("2026-11-13T16:18:00Z");
const PATH = `${JOURNEYS_PATH}?from=de:05315:11201&to=de:11000:900003200`;

function appOf(max: number) {
  const { promise: wait, resolve: finish } = Promise.withResolvers<void>();
  let started = 0;
  const enrich = async (journeys: unknown[]) => {
    started += 1;
    await wait;
    return { journeys, knownAt: null, legs: 0, legsWithRealtime: 0, sources: [] };
  };
  const app = new Hono();
  registerJourneyRoutes(app, {
    router: {
      client: fixtureClient(loadPlanFixture("motis-plan-koeln-berlin-friday.json")),
      datasetTag: "de-DELFI",
    },
    logger: { error: () => undefined },
    now: () => AT,
    peerAddress: (context) => context.req.header("x-test-peer") ?? "192.0.2.1",
    realtime: { enrich } as unknown as Pick<JourneyRealtime, "enrich">,
    realtimeDeadlineMs: 5,
    realtimeReads: readGate(max),
  });
  const state = async (peer: string) => {
    const response = await app.request(PATH, { headers: { "x-test-peer": peer } });
    expect(response.status).toBe(200);
    return ((await response.json()) as { realtime: { state: string } }).realtime.state;
  };
  return { state, finish, started: () => started };
}

it("counts a late realtime read against its client until the read ends", async () => {
  const { state, finish, started } = appOf(100);
  for (let index = 0; index < JOURNEY_REALTIME_CLIENT_READS_MAX + 2; index += 1) {
    expect(await state("192.0.2.1")).toBe("unavailable");
  }
  expect(started()).toBe(JOURNEY_REALTIME_CLIENT_READS_MAX);
  expect(await state("192.0.2.2")).toBe("unavailable");
  expect(started()).toBe(JOURNEY_REALTIME_CLIENT_READS_MAX + 1);
  finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(await state("192.0.2.1")).toBe("included");
});

it("keeps late realtime reads of all clients in the gate until they end", async () => {
  const { state, finish, started } = appOf(2);
  for (const peer of ["192.0.2.1", "192.0.2.2", "192.0.2.3"]) await state(peer);
  expect(started()).toBe(2);
  finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(await state("192.0.2.3")).toBe("included");
});

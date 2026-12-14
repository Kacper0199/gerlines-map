import type { Journey } from "@gerlines/schema/journeys";
import { expect, it } from "vitest";
import { FIXTURES } from "./fixtures.ts";
import { frameKeysOf, trainsOf } from "./use-journey-trains.ts";

const RUN = "0b6c1c58-9d43-5a51-8f43-6a2f0c1d2e3f";
const JOINED = "1b6c1c58-9d43-5a51-8f43-6a2f0c1d2e3f";

it("names the train the realtime joined before the timetable's run, and no cancelled one", () => {
  const journey = FIXTURES.bremenHamburg.journeys[0] as Journey;
  const leg = journey.legs.find(({ kind }) => kind === "transit");
  if (leg?.kind !== "transit") throw new Error("no train");
  const run = { tripInstanceId: RUN, departure: leg.departure, arrival: leg.arrival };
  const live = { tripInstanceId: JOINED } as never;
  const at = Date.parse(leg.departure);
  expect(trainsOf({ ...journey, legs: [{ ...leg, run }] }, at)).toEqual([RUN]);
  expect(trainsOf({ ...journey, legs: [{ ...leg, run, live }] }, at)).toEqual([JOINED]);
  expect(trainsOf({ ...journey, legs: [{ ...leg, run, cancelled: true }] }, at)).toEqual([]);
});

it("names no train that has not started or has ended at the instant the map shows", () => {
  const journey = FIXTURES.bremenHamburg.journeys[0] as Journey;
  const leg = journey.legs.find(({ kind }) => kind === "transit");
  if (leg?.kind !== "transit") throw new Error("no train");
  const run = { tripInstanceId: RUN, departure: leg.departure, arrival: leg.arrival };
  const live = { tripInstanceId: JOINED } as never;
  const start = Date.parse(leg.departure);
  const after = Date.parse(leg.arrival) + 3_600_000;
  for (const riding of [
    { ...leg, run },
    { ...leg, run, live },
    { ...leg, run: null, live },
  ]) {
    expect(trainsOf({ ...journey, legs: [riding] }, start - 60_000)).toEqual([]);
    expect(trainsOf({ ...journey, legs: [riding] }, start)).toHaveLength(1);
    expect(trainsOf({ ...journey, legs: [riding] }, after)).toEqual([]);
  }
});

it("leaves out a train the API does not know", async () => {
  expect(await frameKeysOf([RUN], async () => new Response("", { status: 404 }))).toEqual([]);
});

import {
  JOURNEY_RELIABILITY_TRAINS_MAX,
  type Journey,
  JourneyReliability,
  type TrainReliability,
  type TransitLeg,
} from "@gerlines/schema/journeys";
import { describe, expect, it } from "vitest";
import { fixtureClient, loadPlanFixture } from "../router/fixtures.ts";
import { journeyQuerySchema } from "./query.ts";
import { rankJourneys } from "./rank.ts";
import type { ReliabilityKey } from "./reliability.ts";
import {
  journeyReliability,
  keyText,
  legReliabilityKey,
  reliabilityKeys,
  withReliability,
} from "./reliable.ts";
import { searchJourneys } from "./service.ts";

const BREMEN = "de:04011:13927";
const HAMBURG = "de:02000:10950";

/** Bremen Hbf to Hamburg Hbf over every mode, recorded on the local router for 2026-11-17. */
async function bremenHamburg(): Promise<Journey[]> {
  const query = journeyQuerySchema.parse({
    from: BREMEN,
    to: HAMBURG,
    time: "2026-11-17T06:00:00Z",
    results: "10",
  });
  const answer = await searchJourneys(query, {
    client: fixtureClient(loadPlanFixture("motis-plan-bremen-hamburg-all-modes.json")),
    datasetTag: "de-DELFI",
    now: () => 0,
  });
  return answer.journeys;
}

const transit = (journey: Journey) =>
  journey.legs.filter((leg): leg is TransitLeg => leg.kind === "transit");

function known(key: ReliabilityKey, punctual6: number, runs: number): TrainReliability {
  return {
    status: "known",
    ...key,
    punctual6,
    observedArrivals: runs * 4,
    runs,
    firstDay: "2026-10-18",
  };
}

describe("legReliabilityKey", () => {
  it("takes category, train number and operator of a leg, as the planner asks for them", async () => {
    const [first] = await bremenHamburg();
    const [leg] = transit(first as Journey);
    expect(legReliabilityKey(leg as TransitLeg)).toEqual({
      category: "hsr",
      number: "001028",
      operator: "DB Fernverkehr AG",
    });
  });

  it("gives no key to a leg without a usable number and leaves out an operator name it cannot send", async () => {
    const [first] = await bremenHamburg();
    const [leg] = transit(first as Journey) as [TransitLeg];
    expect(legReliabilityKey({ ...leg, tripNumber: null })).toBeNull();
    expect(legReliabilityKey({ ...leg, tripNumber: "12 3" })).toBeNull();
    expect(legReliabilityKey({ ...leg, operator: "DB; drop" })).toMatchObject({ operator: null });
  });
});

describe("reliabilityKeys", () => {
  it("lists each train of the journeys once, in journey order, at most 30", async () => {
    const journeys = await bremenHamburg();
    const keys = reliabilityKeys(journeys);
    expect(keys.map(keyText)).toEqual([...new Set(keys.map(keyText))]);
    expect(keys[0]).toMatchObject({ number: "001028" });
    const many = Array.from({ length: 40 }, (_, index) => ({
      legs: [
        { ...transit(journeys[0] as Journey)[0], tripNumber: String(index + 1) } as TransitLeg,
      ],
    }));
    expect(reliabilityKeys(many)).toHaveLength(JOURNEY_RELIABILITY_TRAINS_MAX);
  });
});

describe("journeyReliability", () => {
  const ice = { category: "hsr", number: "001028", operator: "DB Fernverkehr AG" } as const;
  const re = { category: "rfast", number: "082012", operator: "metronom" } as const;
  const s = { category: "sbahn", number: "045074", operator: "S-Bahn Hamburg" } as const;
  const legs = (...keys: ReliabilityKey[]) =>
    keys.map(
      (key) =>
        ({
          kind: "transit",
          category: key.category,
          tripNumber: key.number,
          operator: key.operator,
        }) as TransitLeg,
    );
  const entries = (...list: TrainReliability[]) =>
    new Map(list.map((entry) => [keyText(entry), entry] as const));

  it("is the punctuality of the least punctual train with at least five runs", () => {
    const reliability = journeyReliability(
      { legs: legs(re, s) },
      entries(known(re, 0.92, 20), known(s, 0.81, 30)),
    );
    expect(reliability).toEqual({
      status: "known",
      punctual6: 0.81,
      runs: 30,
      legIndex: 1,
      unrated: 0,
    });
    expect(JourneyReliability.parse(reliability)).toEqual(reliability);
  });

  it("counts trains with fewer runs or no record as unrated and leaves them out of the share", () => {
    const reliability = journeyReliability(
      { legs: legs(re, s) },
      entries(known(re, 0.3, 4), known(s, 0.81, 30)),
    );
    expect(reliability).toMatchObject({ status: "known", punctual6: 0.81, unrated: 1 });
  });

  it("is missing for few runs when no train has five", () => {
    expect(journeyReliability({ legs: legs(ice) }, entries(known(ice, 0.5, 2)))).toEqual({
      status: "missing",
      reason: "few_runs",
    });
  });

  it("is missing with the first train's reason when no train has a record", () => {
    expect(
      journeyReliability(
        { legs: legs(ice, re) },
        entries({ status: "missing", ...ice, reason: "ambiguous" }),
      ),
    ).toEqual({ status: "missing", reason: "ambiguous" });
    expect(journeyReliability({ legs: legs({ ...ice, number: "" }) }, entries())).toEqual({
      status: "missing",
      reason: "no_number",
    });
  });

  it("is not_read for a train this answer did not read, unavailable when the statistics failed", () => {
    expect(journeyReliability({ legs: legs(ice) }, entries())).toEqual({
      status: "missing",
      reason: "not_read",
    });
    expect(journeyReliability({ legs: legs(ice) }, entries(), "unavailable")).toEqual({
      status: "missing",
      reason: "unavailable",
    });
  });

  it("orders three trains all rated 0.90 above one train at 0.95 with two unrated", () => {
    const a = { category: "rfast", number: "1", operator: null } as const;
    const b = { category: "rfast", number: "2", operator: null } as const;
    const c = { category: "rfast", number: "3", operator: null } as const;
    const x = { category: "hsr", number: "4", operator: null } as const;
    const y = { category: "reg", number: "5", operator: null } as const;
    const z = { category: "reg", number: "6", operator: null } as const;
    const records = entries(
      known(a, 0.9, 20),
      known(b, 0.9, 20),
      known(c, 0.9, 20),
      known(x, 0.95, 20),
      known(y, 0.4, 2),
    );
    const journey = (id: string, keys: ReliabilityKey[]) => {
      const withLegs = { legs: legs(...keys) };
      return {
        id,
        departure: "2026-11-17T06:00:00Z",
        arrival: id === "partly" ? "2026-11-17T08:00:00Z" : "2026-11-17T08:30:00Z",
        durationS: 7200,
        transfers: 2,
        reliability: journeyReliability(withLegs, records),
      };
    };
    const partly = journey("partly", [x, y, z]);
    const fully = journey("fully", [a, b, c]);
    expect(partly.reliability).toMatchObject({ status: "known", punctual6: 0.95, unrated: 2 });
    expect(fully.reliability).toMatchObject({ status: "known", punctual6: 0.9, unrated: 0 });
    expect(rankJourneys([partly, fully], "mostReliable").map((item) => item.id)).toEqual([
      "fully",
      "partly",
    ]);
  });
});

describe("withReliability", () => {
  it("gives every journey its reliability from one lookup of all its trains", async () => {
    const journeys = await bremenHamburg();
    const asked: ReliabilityKey[][] = [];
    const rated = await withReliability(journeys, async (keys) => {
      asked.push([...keys]);
      return keys.map((key) => known(key, key.category === "hsr" ? 0.6 : 0.9, 12));
    });
    expect(asked).toHaveLength(1);
    expect(rated.map((journey) => journey.reliability?.status)).toEqual(
      journeys.map(() => "known"),
    );
    expect(rated[0]?.reliability).toMatchObject({ punctual6: 0.6 });
  });

  it("answers every journey as unavailable when the statistics cannot be read", async () => {
    const journeys = await bremenHamburg();
    for (const lookup of [async () => null, undefined]) {
      const rated = await withReliability(journeys, lookup);
      expect(rated.every((journey) => journey.reliability?.status === "missing")).toBe(true);
      expect(new Set(rated.map((journey) => JSON.stringify(journey.reliability)))).toEqual(
        new Set([JSON.stringify({ status: "missing", reason: "unavailable" })]),
      );
    }
  });

  it("answers not_read for the journeys whose trains lie past the 30-train cap", async () => {
    const [template] = transit((await bremenHamburg())[0] as Journey);
    const journeys = Array.from({ length: 36 }, (_, index) => ({
      legs: [{ ...template, tripNumber: String(index + 1) } as TransitLeg],
    }));
    const asked: number[] = [];
    const rated = await withReliability(journeys, async (keys) => {
      asked.push(keys.length);
      return keys.map((key) => known(key, 0.8, 12));
    });
    expect(asked).toEqual([JOURNEY_RELIABILITY_TRAINS_MAX]);
    expect(rated.slice(0, 30).every((journey) => journey.reliability.status === "known")).toBe(
      true,
    );
    expect(rated.slice(30).map((journey) => journey.reliability)).toEqual(
      Array(6).fill({ status: "missing", reason: "not_read" }),
    );
  });

  it("answers not_read for a train the lookup left out and keeps the others", async () => {
    const journeys = await bremenHamburg();
    const rated = await withReliability(journeys, async (keys) =>
      keys.slice(1).map((key) => known(key, 0.8, 12)),
    );
    expect(rated[0]?.reliability).toEqual({ status: "missing", reason: "not_read" });
    expect(rated.slice(1).some((journey) => journey.reliability.status === "known")).toBe(true);
  });
});

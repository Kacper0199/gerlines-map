import type { Journey, TrainReliability, TransitLeg } from "@gerlines/schema/journeys";
import { describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures.ts";
import type { ReliabilityEntry } from "./journey-view.ts";
import { orderJourneys } from "./reliable-order.ts";

const [template] = (FIXTURES.bremenHamburg.journeys[0]?.legs ?? []).filter(
  (leg): leg is TransitLeg => leg.kind === "transit",
);

function journeyOf(id: string, ...numbers: string[]): Journey {
  return {
    ...(FIXTURES.bremenHamburg.journeys[0] as Journey),
    id,
    legs: numbers.map((tripNumber) => ({
      ...(template as TransitLeg),
      operator: null,
      category: "reg" as const,
      tripNumber,
    })),
  };
}

function rated(number: string, punctual6: number, runs = 20): [string, TrainReliability] {
  return [
    `reg~${number}`,
    {
      status: "known",
      category: "reg",
      number,
      operator: null,
      punctual6,
      observedArrivals: runs,
      runs,
      firstDay: null,
    },
  ];
}

const JOURNEYS = [
  journeyOf("thin", "3"),
  journeyOf("weak", "1", "2"),
  journeyOf("partly", "1", "3"),
  journeyOf("strong", "1"),
];
const ENTRIES = new Map<string, ReliabilityEntry>([
  rated("1", 0.9),
  rated("2", 0.6),
  rated("3", 1, 2),
]);
const ids = (journeys: readonly Journey[]) => journeys.map((journey) => journey.id);

describe("orderJourneys", () => {
  it("ranks like the API: fully rated by the weakest train, then partly rated, then without a rating", () => {
    expect(ids(orderJourneys(JOURNEYS, "reliable", ENTRIES))).toEqual([
      "strong",
      "weak",
      "partly",
      "thin",
    ]);
  });

  it("keeps the order by departure until every rating is there", () => {
    const loading = new Map(ENTRIES).set("reg~2", { status: "loading" });
    expect(orderJourneys(JOURNEYS, "reliable", loading)).toBe(JOURNEYS);
    expect(orderJourneys(JOURNEYS, "departure", ENTRIES)).toBe(JOURNEYS);
  });
});

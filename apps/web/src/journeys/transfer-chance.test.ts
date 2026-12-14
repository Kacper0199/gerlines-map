import type { TransitLeg } from "@gerlines/schema/journeys";
import { describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures.ts";
import { transitLegs } from "./journey-view.ts";
import { transferQuestion } from "./transfer-chance.ts";

const [first, second] = transitLegs(FIXTURES.viaErfurt.journeys[0] ?? { legs: [] }) as [
  TransitLeg,
  TransitLeg,
];

describe("transferQuestion", () => {
  it("asks by the planned minutes, the kinds of both trains and the station", () => {
    const late = { ...first, arrival: "2026-11-17T09:00:00Z" };
    expect(transferQuestion(late, second)).toEqual({
      plannedMinutes: 101,
      from: "long_distance",
      to: "long_distance",
      stopId: "de:16051:8010101",
    });
  });

  it("asks nothing for a bus, another station or a change without planned time", () => {
    expect(transferQuestion({ ...first, category: "bus" }, second)).toBeNull();
    const elsewhere = { ...second, from: { ...second.from, name: "Erfurt Nord" } };
    expect(transferQuestion(first, elsewhere)).toBeNull();
    expect(
      transferQuestion(first, { ...second, scheduledDeparture: first.scheduledArrival }),
    ).toBeNull();
  });
});

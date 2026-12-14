import { describe, expect, it } from "vitest";
import { barScale, barSegments } from "./bar-scale.ts";
import { FIXTURES } from "./fixtures.ts";

const at = (departure: string, arrival: string) => ({
  departure: `2026-11-17T${departure}:00Z`,
  arrival: `2026-11-17T${arrival}:00Z`,
});

describe("barScale", () => {
  it("stands the bars of one answer on a shared clock of Berlin hours", () => {
    const { journeys } = FIXTURES.viaErfurt;
    const scale = barScale(journeys);
    expect(scale.kind).toBe("clock");
    expect(new Date(scale.startMs).toISOString()).toBe("2026-11-17T06:30:00.000Z");
    expect(scale.spanMs).toBe(11 * 3_600_000);
    expect(scale.ticks.map((tick) => new Date(tick.ms).toISOString().slice(11, 16))).toEqual([
      "07:00",
      "09:00",
      "11:00",
      "13:00",
      "15:00",
      "17:00",
    ]);
    for (const journey of journeys) {
      const segments = barSegments(journey, scale);
      expect(segments[0]?.start).toBeGreaterThanOrEqual(0);
      const last = segments.at(-1);
      expect((last?.start ?? 0) + (last?.width ?? 0)).toBeLessThanOrEqual(1);
    }
  });

  it("draws each leg as long as it runs and the change as the gap between", () => {
    const [journey] = FIXTURES.viaErfurt.journeys;
    if (!journey) throw new Error("the fixture has a journey");
    const scale = barScale([journey]);
    const [first, , last] = barSegments(journey, scale);
    const share = (minutes: number) => (minutes * 60_000) / scale.spanMs;
    expect(first?.width).toBeCloseTo(share(98));
    expect((last?.start ?? 0) - (first?.start ?? 0) - (first?.width ?? 0)).toBeCloseTo(share(101));
  });

  it("compares lengths alone once the list spans many times one journey", () => {
    const scale = barScale([at("06:00", "06:56"), at("12:00", "13:10")]);
    expect(scale).toMatchObject({ kind: "length", spanMs: 70 * 60_000, ticks: [] });
  });

  it("holds for no journey and one without length", () => {
    expect(barScale([]).spanMs).toBeGreaterThan(0);
    expect(barScale([at("06:00", "06:00")]).spanMs).toBeGreaterThan(0);
  });
});

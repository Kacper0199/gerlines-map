import { describe, expect, it } from "vitest";
import { CATEGORY_CODES, categoryOfLeg, transitModesFor } from "../router/categories.ts";
import { loadPlanFixture } from "../router/fixtures.ts";
import { isStreetLeg } from "./filters.ts";
import {
  preferFast,
  presetCategories,
  presetDroppedModes,
  presetTransitModes,
  ridesFast,
} from "./presets.ts";

describe("presetCategories", () => {
  it("keeps the categories for all and fast and when no preset is given", () => {
    expect(presetCategories(undefined, CATEGORY_CODES)).toEqual([...CATEGORY_CODES]);
    expect(presetCategories("all", ["hsr", "reg"])).toEqual(["hsr", "reg"]);
    expect(presetCategories("fast", ["hsr", "reg"])).toEqual(["hsr", "reg"]);
  });

  it("leaves out high-speed, long-distance and night trains for regional", () => {
    expect(presetCategories("regional", CATEGORY_CODES)).toEqual([
      "rfast",
      "reg",
      "sbahn",
      "urban",
      "bus",
      "other",
    ]);
    expect(presetCategories("regional", ["hsr", "rfast"])).toEqual(["rfast"]);
  });
});

describe("presetTransitModes", () => {
  it("drops coach lines from the regional modes", () => {
    const modes = presetTransitModes(
      "regional",
      transitModesFor(presetCategories("regional", CATEGORY_CODES)),
    );
    expect(modes).toEqual([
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
    expect(presetDroppedModes("regional")).toEqual(["COACH"]);
  });

  it("leaves the modes alone otherwise", () => {
    expect(presetTransitModes(undefined, undefined)).toBeUndefined();
    expect(presetTransitModes("fast", ["HIGHSPEED_RAIL", "COACH"])).toEqual([
      "HIGHSPEED_RAIL",
      "COACH",
    ]);
    expect(presetDroppedModes("all")).toEqual([]);
    expect(presetDroppedModes(undefined)).toEqual([]);
  });
});

describe("the fast preset on Bremen Hbf to Hamburg Hbf, all modes (recorded 2026-11-17)", () => {
  const plan = loadPlanFixture("motis-plan-bremen-hamburg-all-modes.json");

  it("tells journeys that ride a high-speed or long-distance train from the others", () => {
    expect(plan.itineraries.map(ridesFast)).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
      true,
      false,
      true,
      true,
      true,
      false,
    ]);
  });

  it("keeps the journeys with an ICE or IC and counts the others as removed", () => {
    const { kept, removed } = preferFast(plan.itineraries);
    expect(kept).toHaveLength(7);
    expect(removed).toBe(5);
    for (const itinerary of kept) {
      const categories = itinerary.legs
        .filter((leg) => !isStreetLeg(leg))
        .map((leg) => categoryOfLeg(leg));
      expect(categories.some((category) => category === "hsr" || category === "ld")).toBe(true);
    }
  });

  it("keeps every journey when none rides a high-speed or long-distance train", () => {
    const regional = loadPlanFixture("motis-plan-berlin-muenchen-regional-preset.json");
    const { kept, removed } = preferFast(regional.itineraries);
    expect(kept).toEqual(regional.itineraries);
    expect(removed).toBe(0);
  });
});

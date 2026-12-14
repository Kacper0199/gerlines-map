import type { JourneyPreset } from "@gerlines/schema/journeys";
import { type CategoryCode, categoryOfLeg } from "../router/categories.ts";
import type { MotisItinerary } from "../router/motis.ts";
import { isStreetLeg } from "./filters.ts";

/**
 * Categories the regional preset leaves out: high-speed, long-distance and night trains. A rule
 * over train categories, not a fare rule: it says nothing about which ticket a journey needs.
 */
export const REGIONAL_PRESET_DROPS: readonly CategoryCode[] = ["hsr", "ld", "night"];
/** MOTIS classes the regional preset leaves out beside the categories: coach lines (route types 200 to 209) share `bus`. */
const REGIONAL_DROPPED_MODES: readonly string[] = ["COACH"];
const FAST_CATEGORIES: ReadonlySet<CategoryCode> = new Set(["hsr", "ld"]);

export function presetCategories(
  preset: JourneyPreset | undefined,
  categories: readonly CategoryCode[],
): CategoryCode[] {
  if (preset !== "regional") return [...categories];
  return categories.filter((category) => !REGIONAL_PRESET_DROPS.includes(category));
}

export function presetDroppedModes(preset: JourneyPreset | undefined): readonly string[] {
  return preset === "regional" ? REGIONAL_DROPPED_MODES : [];
}

export function presetTransitModes(
  preset: JourneyPreset | undefined,
  modes: readonly string[] | undefined,
): string[] | undefined {
  const dropped = presetDroppedModes(preset);
  if (modes === undefined || dropped.length === 0) return modes && [...modes];
  return modes.filter((mode) => !dropped.includes(mode));
}

/** Whether a journey rides a high-speed or long-distance train for at least one leg. */
export function ridesFast(itinerary: MotisItinerary): boolean {
  return itinerary.legs.some((leg) => !isStreetLeg(leg) && FAST_CATEGORIES.has(categoryOfLeg(leg)));
}

/**
 * The `fast` preset prefers: the journeys that ride a high-speed or long-distance train when there
 * are any, else every journey, so a trip no such train serves still has an answer.
 */
export function preferFast<T extends MotisItinerary>(
  itineraries: readonly T[],
): { kept: T[]; removed: number } {
  const fast = itineraries.filter(ridesFast);
  if (fast.length === 0) return { kept: [...itineraries], removed: 0 };
  return { kept: fast, removed: itineraries.length - fast.length };
}

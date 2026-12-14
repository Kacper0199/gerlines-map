import type { CategoryKey } from "../motion/categories.ts";

/** The whole entrance: the camera eases into Germany for this long, under the 1.6 s the first impression may take. */
export const INTRO_MS = 1400;
/** How far the camera stands back from the overview before the first frame, in zoom levels. */
export const INTRO_ZOOM_BACK = 0.35;
/** The dots reach their full opacity after this long. */
export const INTRO_FADE_MS = 900;
const STEP_MS = 110;

/**
 * The order the categories appear in: the many regional and S-Bahn trains first, while the dots are still faint, then
 * the long distance trains, the bright high speed marks near the end and the muted foreign trains last.
 */
export const INTRO_ORDER: readonly CategoryKey[] = [
  "reg",
  "sbahn",
  "rfast",
  "ld",
  "night",
  "hsr",
  "foreign",
];

/**
 * Address parameters that name a view of their own: a link to a train, a place, a line or a past moment gets no
 * entrance.
 */
const OWN_VIEW = ["map", "train", "station", "land", "at", "plan", "j", "line", "lines"];

let played = false;

/** For tests: the entrance plays once per page load. */
export function resetIntro(): void {
  played = false;
}

/** Whether the entrance may play: once per visit, on the plain overview only, and never under reduced motion. */
export function introWanted(search: string, reducedMotion: boolean): boolean {
  if (played || reducedMotion) return false;
  const params = new URLSearchParams(search);
  return !OWN_VIEW.some((name) => params.has(name));
}

/** The entrance began with its first frame: a later map in the same visit starts without it. */
export function markIntroPlayed(): void {
  played = true;
}

/** The categories still held back `elapsed` ms after the first frame: the first shows at once, one more every step. */
export function introHidden(elapsed: number): readonly CategoryKey[] {
  const shown = 1 + Math.max(0, Math.floor(elapsed / STEP_MS));
  return INTRO_ORDER.slice(shown);
}

/** The share of their opacity the dots show at: an ease-out from nothing to all of it. */
export function introFade(elapsed: number): number {
  if (elapsed >= INTRO_FADE_MS) return 1;
  const progress = Math.max(0, elapsed) / INTRO_FADE_MS;
  return 1 - (1 - progress) ** 3;
}

/** True once every category shows at full opacity, so the entrance can stop driving the map. */
export function introDone(elapsed: number): boolean {
  return elapsed >= INTRO_FADE_MS && introHidden(elapsed).length === 0;
}

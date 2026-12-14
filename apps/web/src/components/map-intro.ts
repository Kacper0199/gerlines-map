import type { TrainMap } from "../map/train-map.ts";
import {
  INTRO_MS,
  INTRO_ZOOM_BACK,
  introDone,
  introFade,
  introHidden,
  introWanted,
  markIntroPlayed,
} from "../signature/intro.ts";
import { useAppStore } from "../state/store.ts";

/** If no frame arrives in this time the map shows whatever comes, at once: the entrance must never hide the trains. */
const GIVE_UP_MS = 8000;

type IntroMap = Pick<TrainMap, "introStart" | "introEase" | "setIntro">;

function framed(): boolean {
  const { status } = useAppStore.getState();
  return status.state !== "loading" && status.dataTimeMs !== undefined && status.framed !== false;
}

/**
 * The first impression of a visit to the plain overview: the camera stands back a little and, with the first frame of
 * trains, eases into Germany while the trains fade in category by category. Any move of the map by the visitor ends
 * the camera's part; reduced motion, a link with a view of its own and a second map in the same visit get none of it.
 * Returns the function that stops it.
 */
export function playIntro(map: IntroMap): () => void {
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  if (!introWanted(window.location.search, reduced)) return () => undefined;
  map.introStart(INTRO_ZOOM_BACK);
  let frame = 0;
  let started: number | null = null;
  let unsubscribe: () => void = () => undefined;
  const finish = () => {
    unsubscribe();
    cancelAnimationFrame(frame);
    window.clearTimeout(giveUp);
  };
  const step = (now: number) => {
    const elapsed = now - (started ?? now);
    map.setIntro(introHidden(elapsed), introFade(elapsed));
    if (introDone(elapsed)) finish();
    else frame = requestAnimationFrame(step);
  };
  const begin = () => {
    if (started !== null || !framed()) return;
    started = performance.now();
    markIntroPlayed();
    unsubscribe();
    map.introEase(INTRO_MS);
    step(started);
  };
  const giveUp = window.setTimeout(() => {
    if (started !== null) return;
    finish();
    map.setIntro([], 1);
  }, GIVE_UP_MS);
  unsubscribe = useAppStore.subscribe(begin);
  begin();
  return finish;
}

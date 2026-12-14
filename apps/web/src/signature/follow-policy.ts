import type { FollowView } from "../map/follow-controller.ts";
import { readToggle, storeToggle } from "../map/terrain/policy.ts";

export const FOLLOW_VIEW_STORAGE_KEY = "gerlines-follow-view";
export const AUTO_FOLLOW_STORAGE_KEY = "gerlines-auto-follow";

export const FOLLOW_VIEWS: readonly FollowView[] = ["behind", "around", "north"];

function isFollowView(value: string | null): value is FollowView {
  return FOLLOW_VIEWS.includes(value as FollowView);
}

/** The view Follow starts in: the one the reader chose last, behind the train until they chose. */
export function initialFollowView(storage: Pick<Storage, "getItem">): FollowView {
  try {
    const stored = storage.getItem(FOLLOW_VIEW_STORAGE_KEY);
    return isFollowView(stored) ? stored : "behind";
  } catch {
    return "behind";
  }
}

export function storeFollowView(storage: Pick<Storage, "setItem">, view: FollowView): void {
  try {
    storage.setItem(FOLLOW_VIEW_STORAGE_KEY, view);
  } catch {
    return;
  }
}

/** The view a Follow starts in now: nothing circles under reduced motion. */
export function startView(stored: FollowView, reducedMotion: boolean): FollowView {
  return stored === "around" && reducedMotion ? "north" : stored;
}

/** Whether the map stays with a selected train the reader zoomed in on: on until switched off. */
export function initialAutoFollow(storage: Pick<Storage, "getItem">): boolean {
  return readToggle(storage, AUTO_FOLLOW_STORAGE_KEY) ?? true;
}

export function storeAutoFollow(storage: Pick<Storage, "setItem">, on: boolean): void {
  storeToggle(storage, AUTO_FOLLOW_STORAGE_KEY, on);
}

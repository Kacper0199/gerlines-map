import { flushSync } from "react-dom";
import { useSideStore } from "../state/side-store.ts";

function find(selector: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(selector);
}

export const mapCanvas = () => find(".maplibregl-canvas");

export const searchInput = () => find("[data-slot=search-card] input[role=combobox]");

let leaveViews: (() => void) | null = null;

/**
 * The side panel registers how to return to its home view, where the search field lives on desktop: a view above
 * home covers the field, so reaching the search means leaving that view first. Returns the function that unregisters.
 */
export function onShowSearch(leave: () => void): () => void {
  leaveViews = leave;
  return () => {
    if (leaveViews === leave) leaveViews = null;
  };
}

/** Chooses the Explore side and its home view first, since the search lives there, then finds the search field. */
export function showSearch(): HTMLElement | null {
  showExplore();
  leaveViews?.();
  return searchInput();
}

export function showExplore(): void {
  if (useSideStore.getState().side !== "explore") {
    flushSync(() => useSideStore.getState().setSide("explore"));
  }
}

export const slotButton = (slot: string) => () => find(`[data-slot=${slot}]`);

/**
 * Gives the focus to `target` once a closing panel has unmounted, but only when the closing took
 * the focus with it (it fell back to the page), so a user who moved on is never pulled back.
 */
export function restoreFocus(target: () => HTMLElement | null): void {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) {
      target()?.focus({ preventScroll: true });
    }
  });
}

/** True when nothing holds the focus, or what holds it has just been made inert and is about to lose it. */
export function focusIsLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active.closest("[inert]") !== null;
}

export function returnToMap(): void {
  restoreFocus(mapCanvas);
}

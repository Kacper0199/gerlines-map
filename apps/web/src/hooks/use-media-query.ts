import { useSyncExternalStore } from "react";

export const PHONE_QUERY = "(max-width: 640px)";
export const NARROW_DESKTOP_QUERY = "(width < 1280px)";
/** Where the side panel is 360 px wide and the dock has little room; the phone too. */
export const NARROW_PANEL_QUERY = "(max-width: 1100px)";

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

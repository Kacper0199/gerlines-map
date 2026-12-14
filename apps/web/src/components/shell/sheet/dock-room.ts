import { useState } from "react";
import { usePlaybackStore } from "../../../playback/store.ts";
import type { Detent } from "./detents.ts";

interface Held {
  readonly grown: boolean;
  readonly key: string;
  readonly before: Detent | null;
}

/**
 * The grown History dock needs the map above the sheet: the sheet goes down to its peek when the dock grows and stays
 * there when another view opens meanwhile; it comes back to where it was, or to the half a view opened meanwhile asks
 * for, when the dock shrinks, unless the visitor moved it in between. The dock stays grown for the whole playback.
 */
export function useSheetUnderDock(
  detent: Detent,
  setDetent: (detent: Detent) => void,
  key: string,
): void {
  const grown = usePlaybackStore((state) => state.panelOpen || state.state !== null);
  const [held, setHeld] = useState<Held>({ grown, key, before: null });
  if (held.grown === grown && held.key === key) return;
  if (grown && held.grown) {
    setHeld({ grown, key, before: key === "home" ? null : (held.before ?? "half") });
    setDetent("peek");
    return;
  }
  if (grown) {
    setHeld({ grown, key, before: detent === "peek" ? null : detent });
    if (detent !== "peek") setDetent("peek");
    return;
  }
  setHeld({ grown, key, before: null });
  if (held.grown && held.before !== null && detent === "peek") setDetent(held.before);
}

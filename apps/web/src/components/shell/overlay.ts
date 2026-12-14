/** The overlays of the map's corner that stand on one another: only one is open at a time. */
export type CornerOverlay = "layers" | "settings" | "language";

type Listener = (opened: CornerOverlay) => void;

const listeners = new Set<Listener>();

/** An overlay opened: every other one closes. */
export function overlayOpened(opened: CornerOverlay): void {
  for (const listener of listeners) listener(opened);
}

/** Calls `close` whenever another overlay than `own` opens; returns the unsubscribe. */
export function closeOnOtherOverlay(own: CornerOverlay, close: () => void): () => void {
  const listener: Listener = (opened) => {
    if (opened !== own) close();
  };
  listeners.add(listener);
  return () => listeners.delete(listener);
}

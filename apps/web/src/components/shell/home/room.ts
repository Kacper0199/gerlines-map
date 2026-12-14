type Listener = () => void;

const listeners = new Set<Listener>();

/** A section of the home opened: a phone sheet resting at its peek rises to the half, so the rows are on screen. */
export function askForRoom(): void {
  for (const listener of listeners) listener();
}

/** The phone shell listens; the desktop panel has the room already. Returns the unsubscribe. */
export function onRoomAsked(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

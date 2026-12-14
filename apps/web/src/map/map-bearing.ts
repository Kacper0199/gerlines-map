type BearingListener = (bearing: number) => void;

/**
 * The bearing the map shows, for what draws it outside the map (the compass needle). Listeners get each change as it
 * happens, frame by frame while the map turns, and write it to the page themselves, so nothing renders for it.
 */
export class MapBearing {
  private current = 0;
  private readonly listeners = new Set<BearingListener>();

  get bearing(): number {
    return this.current;
  }

  publish(bearing: number): void {
    if (bearing === this.current) return;
    this.current = bearing;
    for (const listener of this.listeners) listener(bearing);
  }

  /** Calls `listener` with the bearing now and on every change, until the returned function is called. */
  watch(listener: BearingListener): () => void {
    this.listeners.add(listener);
    listener(this.current);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export const mapBearing = new MapBearing();

/** The CSS turn that makes a needle drawn pointing up point to the north of a map at `bearing`. */
export function needleTurn(bearing: number): string {
  return `rotate(${-bearing + 0}deg)`;
}

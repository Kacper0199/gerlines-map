/** How long the hand stays after the last look that met a target: a pointer on the edge of a mark keeps one cursor. */
export const LEAVE_HOLD_MS = 150;
/** The shortest time between two looks under a pointer that rests while the map moves on. */
export const REPICK_MS = 100;

export interface PointerPlace {
  readonly x: number;
  readonly y: number;
}

/**
 * The cursor over the map's trains and stations. A look under the pointer (a pick) says whether a target is there.
 * The hand shows with the first look that meets one and stays until the looks have missed for `LEAVE_HOLD_MS`.
 * Trains move under a pointer that rests, so the map looks again there after it drew, at most every `REPICK_MS`.
 */
export class HoverCursor {
  private shown = false;
  private lastHit = Number.NEGATIVE_INFINITY;
  private pickedAt = Number.NEGATIVE_INFINITY;
  private at: PointerPlace | null = null;
  private stale = false;

  get cursor(): "pointer" | "" {
    return this.shown ? "pointer" : "";
  }

  /** Where the pointer rests on the map, null while it is elsewhere. */
  get place(): PointerPlace | null {
    return this.at;
  }

  /** A look at the pointer's place met a target or nothing. */
  picked(place: PointerPlace, hit: boolean, now: number): void {
    this.at = place;
    this.pickedAt = now;
    this.stale = false;
    if (hit) {
      this.shown = true;
      this.lastHit = now;
    } else if (now - this.lastHit >= LEAVE_HOLD_MS) {
      this.shown = false;
    }
  }

  /** The pointer left the map. */
  left(): void {
    this.at = null;
    this.shown = false;
    this.stale = false;
  }

  /** The map drew: what lies under a resting pointer may have changed. */
  drew(): void {
    this.stale = true;
  }

  /** Whether to look under the resting pointer again now. */
  due(now: number): boolean {
    if (this.at === null || now - this.pickedAt < REPICK_MS) return false;
    const holding = this.shown && this.lastHit < this.pickedAt;
    return this.stale || (holding && now - this.lastHit >= LEAVE_HOLD_MS);
  }
}

/**
 * Whose view the camera rests in: nobody's, the selected train's (its flight and tilt), Follow's, an open line's or
 * a shown journey's. A drag or a zoom of the reader does not change it.
 */
export type CameraOwner = "free" | "selection" | "follow" | "line" | "journey";

/** A view outside the train map that places the camera. */
export type GuestOwner = "line" | "journey";

const TRAIN_OWNERS: readonly CameraOwner[] = ["selection", "follow"];

/**
 * The one record of who has the camera. An owner that leaves moves the camera back to rest only when `leave` says it
 * was its own to put to rest, so the way out of one view never undoes the flight of the view that took over. A line
 * or a journey that a selected train took the camera from stays open under the train's card: it gets the camera
 * back when the selection ends and places it again itself.
 */
export class CameraOwnership {
  private current: CameraOwner = "free";
  private under: GuestOwner | null = null;

  get owner(): CameraOwner {
    return this.current;
  }

  /** Whether a line or a journey has the camera. */
  get guest(): boolean {
    return this.current === "line" || this.current === "journey";
  }

  take(owner: Exclude<CameraOwner, "free">): void {
    if (!TRAIN_OWNERS.includes(owner)) this.under = null;
    else if (this.current === "line" || this.current === "journey") this.under = this.current;
    this.current = owner;
  }

  /**
   * One of `owners` is done with the camera. True when the camera is now nobody's and the leaver puts it to rest;
   * false when another owner has it, or gets it back: the view the train's camera took it from.
   */
  leave(...owners: readonly CameraOwner[]): boolean {
    if (!owners.includes(this.current)) {
      if (this.under !== null && owners.includes(this.under)) this.under = null;
      return false;
    }
    const back = TRAIN_OWNERS.includes(this.current) ? this.under : null;
    this.under = null;
    this.current = back ?? "free";
    return back === null;
  }
}

export interface CameraLimitDeps {
  /** The limit the map has on its own, with nobody holding it up. */
  readonly rest: () => number;
  /** Where the camera stands on this axis. */
  readonly value: () => number;
  readonly apply: (limit: number) => void;
  readonly isMoving: () => boolean;
  /** Calls back when the move under way ends; the returned function takes the request back. */
  readonly onceMoveEnd: (callback: () => void) => () => void;
  /** Runs a check once the code that ended a move has returned; a microtask when not given. */
  readonly defer?: (callback: () => void) => void;
  /**
   * Takes a still camera inside a lower limit before the limit falls, so it does not snap there; without it the
   * limit falls and the map puts the camera inside at once.
   */
  readonly settle?: (limit: number) => void;
}

/** The camera counts as inside a limit up to this far beyond it. */
const INSIDE = 0.01;

/**
 * One limit of the map (its steepest pitch, its closest zoom) and its only keeper. The limit is the largest of the
 * map's own and what the owners hold. It rises at once. It falls at once when the camera stands inside the lower
 * limit or stands still (eased inside first where the keeper can), and otherwise after the move under way: a flight that takes the camera over ends the old
 * move first, so the check runs after that flight has started and waits for its end in turn.
 */
export class CameraLimit {
  private readonly deps: CameraLimitDeps;
  private readonly holds = new Map<string, number>();
  private applied: number;
  private cancelWait: (() => void) | undefined;

  constructor(deps: CameraLimitDeps) {
    this.deps = deps;
    this.applied = deps.rest();
  }

  /** Whether an owner holds the limit above the map's own. */
  get held(): boolean {
    return this.holds.size > 0;
  }

  hold(owner: string, limit: number): void {
    this.holds.set(owner, limit);
    this.sync();
  }

  drop(owner: string): void {
    if (this.holds.delete(owner)) this.sync();
  }

  /** Brings the map's limit in line with its own limit and the holds; call it when the map's own limit changed. */
  sync(): void {
    const wanted = Math.max(this.deps.rest(), ...this.holds.values());
    if (wanted < this.applied && this.deps.value() > wanted + INSIDE && !this.deps.isMoving()) {
      this.deps.settle?.(wanted);
    }
    if (wanted >= this.applied || this.deps.value() <= wanted + INSIDE || !this.deps.isMoving()) {
      this.cancelWait?.();
      this.cancelWait = undefined;
      if (wanted !== this.applied) {
        this.applied = wanted;
        this.deps.apply(wanted);
      }
      return;
    }
    if (this.cancelWait) return;
    const defer = this.deps.defer ?? queueMicrotask;
    this.cancelWait = this.deps.onceMoveEnd(() => {
      this.cancelWait = undefined;
      defer(() => this.sync());
    });
  }
}

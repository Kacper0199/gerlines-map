import type { TripRecord } from "@gerlines/live-frame";
import { shapeIdOf } from "./shape-store.ts";

export interface ShapedTrip {
  readonly trip: TripRecord;
  /** The shape epoch of the frame that named the trip's shape. */
  readonly epoch: number;
}

/** Trips held back for a shape, found by their key and by the shape they need. */
export class TripsByShape {
  private readonly trips = new Map<number, ShapedTrip>();
  private readonly byShape = new Map<string, Set<number>>();

  get size(): number {
    return this.trips.size;
  }

  has(key: number): boolean {
    return this.trips.has(key);
  }

  get(key: number): ShapedTrip | undefined {
    return this.trips.get(key);
  }

  keys(): IterableIterator<number> {
    return this.trips.keys();
  }

  add(trip: TripRecord, epoch: number): void {
    this.drop(trip.key);
    this.trips.set(trip.key, { trip, epoch });
    const id = shapeIdOf(epoch, trip.shapeId);
    let keys = this.byShape.get(id);
    if (!keys) {
      keys = new Set();
      this.byShape.set(id, keys);
    }
    keys.add(trip.key);
  }

  /** Forgets the trip; gives the id of its shape when no other trip here needs that shape. */
  drop(key: number): string | undefined {
    const held = this.trips.get(key);
    if (!held) return undefined;
    this.trips.delete(key);
    const id = shapeIdOf(held.epoch, held.trip.shapeId);
    const keys = this.byShape.get(id);
    keys?.delete(key);
    if (keys === undefined || keys.size > 0) return undefined;
    this.byShape.delete(id);
    return id;
  }

  /** Takes out every trip that needs the shape. */
  take(id: string): ShapedTrip[] {
    const keys = this.byShape.get(id);
    if (!keys) return [];
    this.byShape.delete(id);
    const taken: ShapedTrip[] = [];
    for (const key of keys) {
      const held = this.trips.get(key);
      if (!held) continue;
      this.trips.delete(key);
      taken.push(held);
    }
    return taken;
  }
}

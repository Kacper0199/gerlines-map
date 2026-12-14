import {
  type Delta,
  decodeShapePack,
  encodeDelta,
  encodeHead,
  encodeKeyframe,
  encodeShapePack,
  type Head,
  type Keyframe,
  type StopRecord,
  shapePackToObject,
  type TripRecord,
} from "@gerlines/live-frame";

export const TIME_BASE = 1_792_940_400;

export function stop(arrival: number, departure = arrival): StopRecord {
  return { arrival, departure, cancelled: false, realtime: false, s: null };
}

export function trip(key: number, overrides: Partial<TripRecord> = {}): TripRecord {
  return {
    key,
    shapeId: 7,
    category: "reg",
    realtime: false,
    cancelled: false,
    foreign: false,
    delay: null,
    line: "RE 1",
    trainNumber: 4711,
    firstStop: 0,
    stops: [stop(TIME_BASE), stop(TIME_BASE + 600)],
    ...overrides,
  };
}

export function keyframe(sequence: number, trips: TripRecord[], timetableVersion = 1): Keyframe {
  return {
    kind: "keyframe",
    sequence,
    timetableVersion,
    shapeEpoch: 3,
    timeBase: TIME_BASE + sequence,
    trips,
  };
}

export function delta(
  sequence: number,
  trips: TripRecord[],
  removed: number[] = [],
  timetableVersion = 1,
): Delta {
  return {
    kind: "delta",
    sequence,
    baseSequence: sequence - 1,
    timetableVersion,
    shapeEpoch: 3,
    timeBase: TIME_BASE + sequence,
    trips,
    removed,
  };
}

export function head(
  sequence: number,
  keyframeSequence: number,
  oldestSequence: number,
  timetableVersion = 1,
): Head {
  return {
    kind: "head",
    sequence,
    timetableVersion,
    timeBase: TIME_BASE + sequence,
    keyframeSequence,
    oldestSequence,
  };
}

export class ObjectStore {
  readonly requested: string[] = [];
  private readonly objects = new Map<string, Uint8Array>();

  putKeyframe(frame: Keyframe): void {
    this.objects.set(`k/${frame.sequence}.bin`, encodeKeyframe(frame));
  }

  putDelta(frame: Delta): void {
    this.objects.set(`d/${frame.sequence}.bin`, encodeDelta(frame));
  }

  putRaw(path: string, bytes: Uint8Array): void {
    this.objects.set(path, bytes);
  }

  drop(path: string): void {
    this.objects.delete(path);
  }

  read = async (path: string): Promise<Uint8Array | null> => {
    this.requested.push(path);
    return this.objects.get(path) ?? null;
  };
}

export { encodeHead };

export const SHAPE_Y = 6_000_000;
export const SHAPE_X0 = 1_000_000;

/**
 * A pack of one straight eastbound shape of `lengthM` metres with a stop every `lengthM / 4`
 * (flat mercator metres stand in for ground metres, which only matters for the arc length we pass
 * as M).
 */
export function straightPack(
  number: number,
  lengthM = 40_000,
  epoch = 3,
  hashOf: number = number,
  heights?: { readonly start: number; readonly slope: number } | ((metres: number) => number),
  at: { readonly x: number; readonly y: number } = { x: SHAPE_X0, y: SHAPE_Y },
): Uint8Array {
  const vertices = 41;
  const heightAt =
    typeof heights === "function"
      ? heights
      : (metres: number) => (heights ? heights.start + metres * heights.slope : 0);
  const step = lengthM / (vertices - 1);
  const x = Array.from({ length: vertices }, (_, i) => at.x + i * step);
  const y = Array.from({ length: vertices }, () => at.y);
  const m = Array.from({ length: vertices }, (_, i) => i * step);
  return encodeShapePack({
    kind: "shapePack",
    timetableVersion: 1,
    shapeEpoch: epoch,
    shapes: [
      {
        hash: hashOf.toString(16).padStart(64, "0"),
        number: epoch >= 1 ? number : null,
        x,
        y,
        z: heights ? m.map(heightAt) : null,
        m,
        length: lengthM,
        stops: [0, lengthM / 4, lengthM / 2, lengthM],
        tunnels: [],
      },
    ],
  });
}

/** How far the track of `bowedPack` lies north of the straight line between two stops, at most. */
export const BOW_M = 4;

/** straightPack with the track bowed north by up to BOW_M between its stops, which stay on the line. */
export function bowedPack(
  number: number,
  at: { readonly x: number; readonly y: number } = { x: SHAPE_X0, y: SHAPE_Y },
): Uint8Array {
  const pack = shapePackToObject(decodeShapePack(straightPack(number, 40_000, 3, number)));
  return encodeShapePack({
    ...pack,
    shapes: pack.shapes.map((shape) => ({
      ...shape,
      x: shape.x.map((x) => x - SHAPE_X0 + at.x),
      y: shape.y.map((_, i) => at.y + BOW_M * Math.abs(Math.sin((Math.PI * i) / 10))),
    })),
  });
}

/**
 * A pack set part of epoch 3 holding the shapes `numbers` of `pack` (straight ones by default)
 * simplified within 5 m and 2 m: the vertices at their stops only.
 */
export function simplifiedSet(
  numbers: readonly number[],
  pack: (number: number) => Uint8Array = straightPack,
): Uint8Array {
  return encodeShapePack({
    kind: "shapePack",
    timetableVersion: 1,
    shapeEpoch: 3,
    shapes: numbers.flatMap((number) =>
      shapePackToObject(decodeShapePack(pack(number))).shapes.map((shape) => {
        const kept = [0, 10, 20, 40];
        const pick = (values: readonly number[]) => kept.map((i) => values[i] as number);
        return {
          ...shape,
          x: pick(shape.x),
          y: pick(shape.y),
          m: pick(shape.m),
          simplified: true,
        };
      }),
    ),
    coding: "compact",
    absent: [],
    ...(numbers.length > 0 ? { tolerance: { distance: 5, height: 2 } } : {}),
  });
}

/** A pack set part of epoch 3 holding the straight shapes `numbers` and naming `absent` as without a pack. */
export function packSet(numbers: readonly number[], absent: readonly number[] = []): Uint8Array {
  return encodeShapePack({
    kind: "shapePack",
    timetableVersion: 1,
    shapeEpoch: 3,
    shapes: numbers.flatMap(
      (number) => shapePackToObject(decodeShapePack(straightPack(number))).shapes,
    ),
    coding: "compact",
    absent: [...absent],
  });
}

import {
  decodeDelta,
  decodeHead,
  decodeKeyframe,
  FrameDecodeError,
  frameToObject,
  type Head,
  type TripRecord,
} from "@gerlines/live-frame";
import type { RestoredChain } from "../engine/engine.ts";
import type { FileStore } from "./storage.ts";

/**
 * `keyFloor` is above every trip key of the frames read back, so a key store that lost its counter
 * or came back with an older one never hands out a key clients may still hold for another train.
 * `ids` is the trip instance listed beside the chain's frames for each key (none from frames
 * written before the lists existed).
 */
export type RestoreResult =
  | {
      readonly kind: "chain";
      readonly chain: RestoredChain;
      readonly keyFloor: number;
      readonly ids: ReadonlyMap<number, string>;
    }
  | {
      readonly kind: "none";
      readonly reason: string;
      readonly floor: number;
      readonly keyFloor: number;
    };

interface KeyedFrame {
  readonly trips: readonly TripRecord[];
  readonly removed?: readonly number[];
}

function highestKey(frame: KeyedFrame, above: number): number {
  let highest = above;
  for (const trip of frame.trips) if (trip.key > highest) highest = trip.key;
  for (const key of frame.removed ?? []) if (key > highest) highest = key;
  return highest;
}

async function applyDeltas(
  store: FileStore,
  head: Head,
  trips: Map<number, TripRecord>,
  keys: { highest: number },
): Promise<string | null> {
  for (let sequence = head.keyframeSequence + 1; sequence <= head.sequence; sequence++) {
    const bytes = await store.load(`d/${sequence}.bin`);
    if (!bytes) return `delta ${sequence} missing`;
    const delta = frameToObject(decodeDelta(bytes));
    if (delta.kind !== "delta" || delta.timetableVersion !== head.timetableVersion) {
      return `delta ${sequence} does not apply`;
    }
    keys.highest = highestKey(delta, keys.highest);
    for (const key of delta.removed) trips.delete(key);
    for (const trip of delta.trips) trips.set(trip.key, trip);
  }
  return null;
}

async function decoded(
  store: FileStore,
  path: string,
  decode: (bytes: Uint8Array) => KeyedFrame,
): Promise<KeyedFrame | null> {
  const bytes = await store.load(path);
  if (!bytes) return null;
  try {
    return decode(bytes);
  } catch (error) {
    if (error instanceof FrameDecodeError) return null;
    throw error;
  }
}

/**
 * The highest trip key of the newest keyframe that decodes and of every delta above it that
 * decodes (every delta when no keyframe does): keys grow as trips enter, so these hold the
 * highest key handed out before, also when the chain cannot be continued.
 */
async function highestKeyOnDisk(store: FileStore): Promise<number> {
  let highest = 0;
  let from = 0;
  for (const sequence of (await store.sequences("k")).reverse()) {
    const keyframe = await decoded(store, `k/${sequence}.bin`, (bytes) =>
      frameToObject(decodeKeyframe(bytes)),
    );
    if (!keyframe) continue;
    highest = highestKey(keyframe, highest);
    from = sequence;
    break;
  }
  for (const sequence of await store.sequences("d")) {
    if (sequence <= from) continue;
    const delta = await decoded(store, `d/${sequence}.bin`, (bytes) =>
      frameToObject(decodeDelta(bytes)),
    );
    if (delta) highest = highestKey(delta, highest);
  }
  return highest;
}

async function noChain(store: FileStore, reason: string, floor: number): Promise<RestoreResult> {
  const highest = await highestKeyOnDisk(store).catch(() => 0);
  return { kind: "none", reason, floor, keyFloor: highest + 1 };
}

/** Errors that pass (file table full, a busy or interrupted read): retried, and the start fails if they stay. */
const TRANSIENT_CODES = new Set(["EMFILE", "ENFILE", "EAGAIN", "EBUSY", "EINTR"]);
const TRANSIENT_ATTEMPTS = 4;

export interface RestoreOptions {
  /** Waits before a retry after a transient read error (tests pass a fake). */
  readonly wait?: (ms: number) => Promise<void>;
}

function readErrorCode(error: unknown): string | null {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && /^E[A-Z0-9]+$/.test(code) ? code : null;
}

/** The instance ids listed beside the keyframe and the deltas above it; a list that cannot be read is skipped. */
async function listedIds(store: FileStore, head: Head): Promise<Map<number, string>> {
  const ids = new Map<number, string>();
  const lists = [store.readIds("k", head.keyframeSequence)];
  for (let sequence = head.keyframeSequence + 1; sequence <= head.sequence; sequence++) {
    lists.push(store.readIds("d", sequence));
  }
  for (const list of await Promise.all(lists)) {
    for (const [key, id] of list ?? []) ids.set(key, id);
  }
  return ids;
}

/**
 * Reads the published chain back (restart path, FORMAT.md section 3): the head, its keyframe and
 * the deltas after it, applied in order. When anything is missing or damaged, or an object above the
 * head exists (a crash between object and head), the engine starts a new chain above every sequence
 * on disk (`floor`). A keyframe of another shape epoch than the packs now served also starts a new
 * chain, so a client never mixes trips of two epochs. A read that fails (EIO, EACCES) also starts a
 * new chain, with the reason `unreadable: <code>`, instead of a start that fails and is retried for
 * ever; the floor is then the highest sequence that could be listed (0 when the folder could not be
 * listed), and the clock floor above it. A transient error (EMFILE, ENFILE, EAGAIN, EBUSY, EINTR) is
 * retried a few times instead, and thrown if it stays, so the start fails rather than dropping a
 * chain that is still there.
 */
export async function restoreChain(
  store: FileStore,
  shapeEpoch: number,
  options: RestoreOptions = {},
): Promise<RestoreResult> {
  const wait = options.wait ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 1; ; attempt++) {
    let floor = 0;
    try {
      return await readChain(store, shapeEpoch, (seen) => {
        floor = Math.max(floor, seen);
      });
    } catch (error) {
      const code = readErrorCode(error);
      if (code === null) throw error;
      if (TRANSIENT_CODES.has(code)) {
        if (attempt >= TRANSIENT_ATTEMPTS) throw error;
        await wait(250 * attempt);
        continue;
      }
      return noChain(store, `unreadable: ${code}`, floor);
    }
  }
}

async function readChain(
  store: FileStore,
  shapeEpoch: number,
  seen: (floor: number) => void,
): Promise<RestoreResult> {
  const highest = await store.highestSequence();
  seen(highest);
  const headBytes = await store.load("head");
  if (!headBytes) return noChain(store, "no head", highest);
  let floor = highest;
  try {
    const head = decodeHead(headBytes);
    floor = Math.max(head.sequence, highest);
    seen(floor);
    if (highest > head.sequence) {
      return noChain(store, `objects above the head up to ${highest}`, floor);
    }
    const keyframeBytes = await store.load(`k/${head.keyframeSequence}.bin`);
    if (!keyframeBytes) return noChain(store, "keyframe missing", floor);
    const keyframe = frameToObject(decodeKeyframe(keyframeBytes));
    if (keyframe.timetableVersion !== head.timetableVersion) {
      return noChain(store, "keyframe of another timetable", floor);
    }
    if (keyframe.shapeEpoch !== shapeEpoch) {
      const reason = `keyframe of shape epoch ${keyframe.shapeEpoch}, packs at ${shapeEpoch}`;
      return noChain(store, reason, floor);
    }
    const trips = new Map<number, TripRecord>(keyframe.trips.map((trip) => [trip.key, trip]));
    const keys = { highest: highestKey(keyframe, 0) };
    const failure = await applyDeltas(store, head, trips, keys);
    if (failure) return noChain(store, failure, floor);
    return {
      kind: "chain",
      chain: {
        sequence: head.sequence,
        keyframeSequence: head.keyframeSequence,
        oldestSequence: head.oldestSequence,
        timetableVersion: head.timetableVersion,
        trips,
      },
      keyFloor: keys.highest + 1,
      ids: await listedIds(store, head),
    };
  } catch (error) {
    if (error instanceof FrameDecodeError) {
      return noChain(store, `damaged: ${error.code}`, floor);
    }
    throw error;
  }
}

/**
 * The first key a key store may hand out after a restart: above the clock floor (keys of a store
 * lost with its frames) and above every key of the frames read back.
 */
export function keyFloorAt(now: number, restored: RestoreResult): number {
  return Math.max(newChainStart(now, 0), restored.keyFloor);
}

/** Unix seconds of 2026-01-01T00:00:00Z: sequences and keys of a new chain start above now minus this. */
export const SEQUENCE_EPOCH = 1_767_225_600;

/**
 * The first sequence of a chain that cannot continue the published one: above the head it found and
 * above the clock floor, which only grows faster than deltas (at most one per 2 s) can.
 */
export function newChainStart(now: number, floor: number): number {
  return Math.max(floor + 1, Math.floor(now) - SEQUENCE_EPOCH, 1);
}

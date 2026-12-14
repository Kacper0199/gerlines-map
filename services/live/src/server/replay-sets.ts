import { decodeKeyframe, frameToObject, type PackSets } from "@gerlines/live-frame";
import type { HeadEntry } from "../evidence/continuity.ts";
import { PackSetPublisher, type SetRunner } from "../shapes/sets.ts";
import type { ObjectSource } from "./app.ts";
import { headAt } from "./replay.ts";

export interface ReplaySetsOptions {
  readonly root: string;
  readonly frames: ObjectSource;
  readonly heads: readonly HeadEntry[];
  readonly now: () => number;
  readonly runner: SetRunner;
  readonly write: (fields: Record<string, unknown>) => void;
}

/**
 * Pack sets for a replay: a recorded render names none, so every client would ask for the track of each train in the
 * country by itself. Each window's set holds the shapes of the keyframe at the replay's time, read from and written
 * below `root` (`s/<epoch>/`, `sets/<epoch>/`).
 */
export class ReplaySets {
  readonly #options: ReplaySetsOptions;
  #publisher: PackSetPublisher | null = null;
  #epoch = -1;
  #last = Number.NEGATIVE_INFINITY;
  #building = false;

  constructor(options: ReplaySetsOptions) {
    this.#options = options;
  }

  current(): PackSets | null {
    return this.#publisher?.current() ?? null;
  }

  /** Builds the set that is due; a replay that looped back starts its sets again. */
  async step(): Promise<void> {
    if (this.#building) return;
    this.#building = true;
    try {
      await this.#build();
    } catch (error) {
      this.#options.write({ level: "error", msg: "replay pack set failed", error: String(error) });
    } finally {
      this.#building = false;
    }
  }

  async #build(): Promise<void> {
    const { root, frames, heads, now, runner, write } = this.#options;
    const time = now();
    if (time < this.#last) this.#publisher = null;
    this.#last = time;
    if (this.#publisher && this.#publisher.due(time) === null) return;
    const entry = headAt(heads, time);
    const bytes = entry && (await frames.read(`k/${entry[2]}.bin`));
    if (!(entry && bytes)) return;
    const frame = frameToObject(decodeKeyframe(new Uint8Array(bytes)));
    if (frame.shapeEpoch === 0) return;
    if (frame.shapeEpoch !== this.#epoch) this.#publisher = null;
    this.#epoch = frame.shapeEpoch;
    this.#publisher ??= new PackSetPublisher(root, frame.shapeEpoch, {
      runner,
      keepOtherEpochs: true,
    });
    const id = this.#publisher.due(time);
    if (id === null) return;
    const shapes = [...new Set(frame.trips.map((trip) => Number(trip.shapeId)))];
    write({
      level: "info",
      msg: "replay pack set",
      ...(await this.#publisher.build(id, () => shapes, entry[4])),
    });
  }
}

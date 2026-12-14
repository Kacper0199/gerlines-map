import { frameKeyKey } from "./keys.ts";
import type { DetailRef } from "./model.ts";
import { buildAll } from "./publisher.ts";
import type { DetailRepository } from "./repository.ts";
import type { DetailStore, ValkeyWriter } from "./store.ts";

/** Trips of one database load, as `detail render` reads them. */
const BATCH = 500;
const KEY_BATCH = 2_000;
/** Plan time after the last finished round during which the details still count as confirmed. */
export const HEARTBEAT_LIMIT_MS = 180_000;

/** A frame key of a render and the trip instance it stands for. */
export type FrameKey = readonly [key: number, tripInstanceId: string];

/** Writes `live:inst:<frame key>` for every key of a render, where the API looks up a clicked train. */
export async function writeFrameKeys(
  client: ValkeyWriter,
  keys: readonly FrameKey[],
  ttlS: number,
): Promise<void> {
  for (let start = 0; start < keys.length; start += KEY_BATCH) {
    const pipeline = client.pipeline();
    for (const [key, id] of keys.slice(start, start + KEY_BATCH)) {
      pipeline.set(frameKeyKey(key), id, "EX", ttlS);
    }
    const replies = await pipeline.exec();
    const failed = replies?.find(([error]) => error !== null);
    if (failed?.[0]) throw failed[0];
  }
}

export interface ReplayDetailsOptions {
  readonly running: (at: number) => Promise<DetailRef[]>;
  readonly repository: Pick<DetailRepository, "load">;
  readonly store: Pick<DetailStore, "write" | "confirm" | "discard" | "unconfirm">;
  readonly keys: readonly FrameKey[];
}

export interface ReplayDetailsReport {
  readonly running: number;
  readonly written: number;
}

/**
 * The train details of a replayed render: what the engine's detail writer would have stored at an
 * instant, rebuilt from the forecasts known then (`history`), for every train running at it.
 */
export class ReplayDetails {
  readonly #options: ReplayDetailsOptions;
  readonly #keyOf: ReadonlyMap<string, number>;
  #written = new Set<string>();
  #reached = Number.NEGATIVE_INFINITY;
  #restarted = false;
  #last: { readonly at: number; readonly feeds: ReadonlyMap<string, number> } | null = null;

  constructor(options: ReplayDetailsOptions) {
    this.#options = options;
    this.#keyOf = new Map(options.keys.map(([key, id]) => [id, key]));
  }

  /**
   * `at` in epoch milliseconds. When the replay started again, the details written for later instants go first:
   * they name delays nobody knew yet.
   */
  async update(at: number): Promise<ReplayDetailsReport> {
    if (at < this.#reached || this.#restarted) await this.#startAgain();
    this.#reached = at;
    const refs = (await this.#options.running(at)).map((ref) => ({
      ...ref,
      frameKey: this.#keyOf.get(ref.tripInstanceId) ?? null,
    }));
    let written = 0;
    let feeds: ReadonlyMap<string, number> = new Map();
    for (let start = 0; start < refs.length; start += BATCH) {
      const loaded = await this.#options.repository.load(
        refs.slice(start, start + BATCH),
        at,
        "history",
      );
      const report = buildAll(loaded, {
        asOf: at,
        version: Math.floor(at / 1000),
        timetableVersion: (instance) =>
          String(instance.ref.feedVersionId ?? instance.trip?.feedVersionId ?? 0),
      });
      for (const { tripInstanceId } of report.details) this.#written.add(tripInstanceId);
      await this.#options.store.write(report.details);
      written += report.details.length;
      feeds = loaded.feedObservedAt;
    }
    if (this.#reached === at) {
      await this.#options.store.confirm(at, feeds);
      this.#last = { at, feeds };
    }
    return { running: refs.length, written };
  }

  async #startAgain(): Promise<void> {
    this.#last = null;
    this.#restarted = false;
    await this.#options.store.unconfirm();
    const written = [...this.#written];
    for (let start = 0; start < written.length; start += KEY_BATCH) {
      await this.#options.store.discard(written.slice(start, start + KEY_BATCH));
    }
    this.#written.clear();
  }

  /**
   * Confirms the stored details at `at` between two rounds, as the engine does every tick: a round over every
   * running train can take longer than the 30 s after which the API calls the engine silent. False, and nothing
   * confirmed, before the first round, after `HEARTBEAT_LIMIT_MS` without one and after the replay started again, when
   * the confirmation of the later instant is taken back.
   */
  async heartbeat(at: number): Promise<boolean> {
    if (at < this.#reached) {
      this.#reached = at;
      this.#last = null;
      this.#restarted = true;
      await this.#options.store.unconfirm();
      return false;
    }
    const last = this.#last;
    if (!last || at - last.at > HEARTBEAT_LIMIT_MS) return false;
    await this.#options.store.confirm(at, last.feeds);
    return true;
  }
}

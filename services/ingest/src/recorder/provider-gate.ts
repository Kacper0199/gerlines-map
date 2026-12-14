import type { Clock } from "../clock.ts";
import { TokenBucket } from "../policy/token-bucket.ts";
import { DEFAULT_PROVIDER_LIMIT, type ProviderLimit } from "../sources.ts";
import { type LaneClass, PriorityLane } from "./priority-lane.ts";
import { Semaphore } from "./semaphore.ts";

/** A claim on a provider shared with other processes: null while this process holds it, else who does. */
export interface ProviderLease {
  hold(): Promise<string | null>;
}

export type Admission = { readonly ran: true } | { readonly ran: false; readonly heldBy?: string };

export interface ProviderGateOptions {
  readonly clock: Clock;
  readonly limits: Readonly<Record<string, ProviderLimit>>;
  readonly inFlight: Semaphore;
  readonly leases?: Readonly<Record<string, ProviderLease>>;
}

/** The host part of a provider key: `opendata.dwd.de/sweep` and `opendata.dwd.de` are one host. */
export function providerHost(provider: string): string {
  return provider.split("/")[0] ?? provider;
}

/**
 * Admits each request of a provider: after any pause the provider asked for (429 or 503), with the
 * provider's lease when one is shared with other processes, within its token bucket and the shared
 * in-flight slots. A `serial` provider has its own lane of one and takes its token only once it holds a
 * shared slot, so the bucket spaces the requests as they are sent, not as they queue. A request that names
 * a `lane` waits out its provider's pause and takes its token first, then takes the lane, and holds it only
 * while it is in flight: every source of one lane, whatever its provider, has at most one request in flight,
 * so the lane holds at most one of the shared in-flight slots, and a paused or rate-limited provider never
 * blocks the other providers of its lane. Polled requests go ahead of sweep requests in the lane.
 */
export class ProviderGate {
  private readonly options: ProviderGateOptions;
  private readonly buckets = new Map<string, TokenBucket>();
  private readonly lanes = new Map<string, Semaphore>();
  private readonly sharedLanes = new Map<string, PriorityLane>();
  private readonly pausedUntil = new Map<string, { until: number; readonly ms: number }>();

  constructor(options: ProviderGateOptions) {
    this.options = options;
  }

  run(
    provider: string,
    signal: AbortSignal,
    task: () => Promise<void>,
    lane?: string,
    laneClass: LaneClass = "poll",
  ): Promise<Admission> {
    if (lane) return this.admitInLane(provider, signal, task, lane, laneClass);
    if (!this.limit(provider).serial) return this.admit(provider, signal, task);
    return this.lane(provider).run(() => this.admit(provider, signal, task));
  }

  /**
   * Pause and token first, then the lane; if a pause of the provider began while the request waited for the
   * lane, it gives the lane back and queues again behind the pause.
   */
  private async admitInLane(
    provider: string,
    signal: AbortSignal,
    task: () => Promise<void>,
    lane: string,
    laneClass: LaneClass,
  ): Promise<Admission> {
    for (;;) {
      await this.waitOutPause(provider, signal);
      if (signal.aborted) return { ran: false };
      const heldBy = await this.options.leases?.[provider]?.hold();
      if (heldBy) return { ran: false, heldBy };
      await this.takeToken(provider, signal);
      if (signal.aborted) return { ran: false };
      const release = await this.sharedLane(lane).acquire(laneClass, signal);
      if (!release) return { ran: false };
      if (this.pausedFor(provider) > 0) {
        release();
        continue;
      }
      try {
        await this.options.inFlight.run(task);
        return { ran: true };
      } finally {
        release();
      }
    }
  }

  /**
   * What is left of the provider's pause. A wall clock stepped back never makes it longer than the pause was: its
   * end moves to at most its length from now.
   */
  private pausedFor(provider: string): number {
    const pause = this.pausedUntil.get(provider);
    if (!pause) return 0;
    const now = this.options.clock.now();
    pause.until = Math.min(pause.until, now + pause.ms);
    return pause.until - now;
  }

  private sharedLane(name: string): PriorityLane {
    let lane = this.sharedLanes.get(name);
    if (!lane) {
      lane = new PriorityLane();
      this.sharedLanes.set(name, lane);
    }
    return lane;
  }

  /**
   * Holds every later request of the provider's host back for `ms` (every key of that host, such as a
   * sweep bucket beside the polling bucket); a shorter pause never shortens a longer one.
   */
  pause(provider: string, ms: number): void {
    const until = this.options.clock.now() + ms;
    const host = providerHost(provider);
    for (const key of new Set([provider, ...Object.keys(this.options.limits)])) {
      if (providerHost(key) !== host) continue;
      const held = this.pausedUntil.get(key);
      if (!held || until > held.until) this.pausedUntil.set(key, { until, ms });
    }
  }

  private async admit(
    provider: string,
    signal: AbortSignal,
    task: () => Promise<void>,
  ): Promise<Admission> {
    await this.waitOutPause(provider, signal);
    if (signal.aborted) return { ran: false };
    const heldBy = await this.options.leases?.[provider]?.hold();
    if (heldBy) return { ran: false, heldBy };
    if (this.limit(provider).serial) {
      return this.options.inFlight.run(async () => {
        await this.takeToken(provider, signal);
        if (signal.aborted) return { ran: false };
        await task();
        return { ran: true };
      });
    }
    await this.takeToken(provider, signal);
    if (signal.aborted) return { ran: false };
    await this.options.inFlight.run(task);
    return { ran: true };
  }

  private async waitOutPause(provider: string, signal: AbortSignal): Promise<void> {
    const { clock } = this.options;
    for (;;) {
      const wait = this.pausedFor(provider);
      if (wait <= 0 || signal.aborted) return;
      await clock.sleep(wait, signal);
    }
  }

  private takeToken(provider: string, signal: AbortSignal): Promise<void> {
    return this.options.clock.sleep(this.bucket(provider).take(), signal);
  }

  private limit(provider: string): ProviderLimit {
    return this.options.limits[provider] ?? DEFAULT_PROVIDER_LIMIT;
  }

  private lane(provider: string): Semaphore {
    let lane = this.lanes.get(provider);
    if (!lane) {
      lane = new Semaphore(1);
      this.lanes.set(provider, lane);
    }
    return lane;
  }

  private bucket(provider: string): TokenBucket {
    let bucket = this.buckets.get(provider);
    if (!bucket) {
      bucket = new TokenBucket(this.limit(provider), () => this.options.clock.now());
      this.buckets.set(provider, bucket);
    }
    return bucket;
  }
}

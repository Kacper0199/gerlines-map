import type Valkey from "iovalkey";

/**
 * Stable u32 trip keys (FORMAT.md 3.1): assigned once per trip instance in the order given (the
 * engine passes instance-id order), never reused.
 */
export interface KeyStore {
  /** Existing keys, and new ones for ids without a key, in the order of `instanceIds`. */
  keysFor(instanceIds: readonly string[]): Promise<Map<string, number>>;
  /** The instances the given keys stand for, where known. */
  instancesOf(keys: readonly number[]): Promise<Map<number, string>>;
  /**
   * New keys for instances whose stored key the engine refused (it stands for another train),
   * replacing their mappings, in the order of `instanceIds`.
   */
  renew(instanceIds: readonly string[]): Promise<Map<string, number>>;
  /**
   * Records mappings read back from elsewhere (the id lists beside the frames) where the store has
   * none for that key or that instance, never replacing one it holds.
   */
  adopt?(entries: readonly (readonly [key: number, instanceId: string])[]): Promise<void>;
}

const MAX_KEY = 0xffffffff;

/** Keys in memory, counting up from `first` (renders and tests: deterministic). */
export class MemoryKeyStore implements KeyStore {
  private next: number;
  private readonly byInstance = new Map<string, number>();
  private readonly byKey = new Map<number, string>();

  constructor(first = 1) {
    this.next = first;
  }

  async keysFor(instanceIds: readonly string[]): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    for (const id of instanceIds) {
      result.set(id, this.byInstance.get(id) ?? this.reserve(id));
    }
    return result;
  }

  async renew(instanceIds: readonly string[]): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    for (const id of instanceIds) {
      const old = this.byInstance.get(id);
      if (old !== undefined && this.byKey.get(old) === id) this.byKey.delete(old);
      result.set(id, this.reserve(id));
    }
    return result;
  }

  async adopt(entries: readonly (readonly [key: number, instanceId: string])[]): Promise<void> {
    for (const [key, id] of entries) {
      if (!this.byKey.has(key)) this.byKey.set(key, id);
      if (!this.byInstance.has(id)) this.byInstance.set(id, key);
    }
  }

  private reserve(id: string): number {
    if (this.next > MAX_KEY) throw new RangeError("trip keys exhausted");
    const key = this.next++;
    this.byInstance.set(id, key);
    this.byKey.set(key, id);
    return key;
  }

  async instancesOf(keys: readonly number[]): Promise<Map<number, string>> {
    const result = new Map<number, string>();
    for (const key of keys) {
      const id = this.byKey.get(key);
      if (id !== undefined) result.set(key, id);
    }
    return result;
  }

  /** Every key handed out that still stands for its instance, in key order. */
  entries(): [key: number, instanceId: string][] {
    return [...this.byKey];
  }
}

/**
 * A key store that remembers which instance each key it handed out or answered stood for, and
 * answers restored keys from the id list read back beside the chain's frames (`restoreChain`),
 * ahead of the store it wraps: the list was written with the frames clients hold, so a store that
 * was lost, flushed or restored from an older snapshot costs no published plan. Those answers are
 * written back to the store where it has no mapping (the API resolves a frame key there). The engine still
 * claims a restored key only when the record is that train. A key keeps the first instance it was
 * seen with (keys are never reused, so a later different answer is a stale mapping).
 */
export class ListedKeyStore implements KeyStore {
  readonly inner: KeyStore;
  private readonly listed: ReadonlyMap<number, string>;
  private readonly known = new Map<number, string>();
  private fresh = new Set<number>();

  constructor(inner: KeyStore, listed: ReadonlyMap<number, string> = new Map()) {
    this.inner = inner;
    this.listed = listed;
  }

  async keysFor(instanceIds: readonly string[]): Promise<Map<string, number>> {
    const keys = await this.inner.keysFor(instanceIds);
    for (const [id, key] of keys) this.note(key, id);
    return keys;
  }

  async renew(instanceIds: readonly string[]): Promise<Map<string, number>> {
    const keys = await this.inner.renew(instanceIds);
    for (const [id, key] of keys) this.note(key, id);
    return keys;
  }

  async instancesOf(keys: readonly number[]): Promise<Map<number, string>> {
    const unlisted = keys.filter((key) => !this.listed.has(key));
    const stored = await this.inner.instancesOf(unlisted);
    const result = new Map<number, string>();
    const adopted: [number, string][] = [];
    for (const key of keys) {
      const id = this.listed.get(key) ?? stored.get(key);
      if (id === undefined) continue;
      result.set(key, id);
      this.note(key, id);
      if (this.listed.has(key)) adopted.push([key, id]);
    }
    await this.inner.adopt?.(adopted);
    return result;
  }

  /** The instance behind each of `keys` that this store knows, in the order given. */
  idsOf(keys: Iterable<number>): [key: number, instanceId: string][] {
    const result: [number, string][] = [];
    for (const key of keys) {
      const id = this.known.get(key);
      if (id !== undefined) result.push([key, id]);
    }
    return result;
  }

  /**
   * Forgets every key that is not in `keys` (the keys of the newest keyframe) and was not seen since
   * the call before (a key handed out for a delta still to come).
   */
  retain(keys: Iterable<number>): void {
    const kept = new Set(keys);
    for (const key of this.known.keys()) {
      if (!kept.has(key) && !this.fresh.has(key)) this.known.delete(key);
    }
    this.fresh = new Set();
  }

  private note(key: number, id: string): void {
    if (this.known.has(key)) return;
    this.known.set(key, id);
    this.fresh.add(key);
  }
}

export const KEY_PREFIX = "live:key:";
export const INSTANCE_PREFIX = "live:inst:";
export const KEY_COUNTER = "live:keyseq";
/** Mappings expire three days after their last write; a key is never handed out twice anyway. */
export const KEY_TTL_S = 3 * 86_400;

/**
 * Counts `ARGV[3]` keys up from `KEYS[1]`: a missing counter starts at `ARGV[1]`, and a counter
 * below `ARGV[2]` (a Valkey back from an older snapshot) is raised to it first, in one step.
 */
const RESERVE_KEYS = `
local held = tonumber(redis.call('GET', KEYS[1])) or (tonumber(ARGV[1]) - 1)
local floor = tonumber(ARGV[2]) - 1
if held < floor then held = floor end
held = held + tonumber(ARGV[3])
redis.call('SET', KEYS[1], string.format('%d', held))
return held
`;

export interface ValkeyKeyFloors {
  /** Where a missing counter starts (a new or lost Valkey): derived from the clock. */
  readonly start: number;
  /** No key below it is handed out, whatever the counter holds: above the restored chain's keys. */
  readonly minimum?: number;
  /**
   * The floor a lost Valkey would restart from now (seconds since the sequence epoch); a counter
   * above it means a store lost together with its frames could hand those keys out again.
   */
  readonly clockFloor?: () => number;
}

/**
 * Keys in Valkey (design note §3): `live:key:<uuid>` → key and `live:inst:<key>` → uuid, counter
 * `live:keyseq` (outside the `live:key:` prefix, so a scan of the mappings never returns it). A
 * missing counter starts at `start`; no key is handed out below `minimum` or below a key this
 * process handed out before, so a Valkey lost or rolled back under a running or restarted engine
 * never gives a key of the chain to another train.
 */
export class ValkeyKeyStore implements KeyStore {
  private readonly client: Valkey;
  private readonly start: number;
  private readonly minimum: number;
  private readonly clockFloor: (() => number) | undefined;
  /** Key batches that ended above the clock-derived floor (keys outrun the clock). */
  aheadOfClock = 0;
  /** The highest key handed out by this process, 0 before the first. */
  lastKey = 0;

  constructor(client: Valkey, floors: ValkeyKeyFloors) {
    this.client = client;
    this.start = floors.start;
    this.minimum = floors.minimum ?? 1;
    this.clockFloor = floors.clockFloor;
  }

  async keysFor(instanceIds: readonly string[]): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (instanceIds.length === 0) return result;
    const existing = await this.client.mget(instanceIds.map((id) => `${KEY_PREFIX}${id}`));
    const missing: string[] = [];
    instanceIds.forEach((id, i) => {
      const value = existing[i];
      if (value === null || value === undefined) missing.push(id);
      else result.set(id, Number(value));
    });
    if (missing.length === 0) return result;
    for (const [id, key] of await this.reserve(missing)) result.set(id, key);
    return result;
  }

  /** New keys for `instanceIds`; an old key's `live:inst:` mapping is deleted where it names the instance. */
  async renew(instanceIds: readonly string[]): Promise<Map<string, number>> {
    if (instanceIds.length === 0) return new Map();
    const old = await this.client.mget(instanceIds.map((id) => `${KEY_PREFIX}${id}`));
    const held = instanceIds.flatMap((id, i) =>
      old[i] ? [{ id, mapping: `${INSTANCE_PREFIX}${old[i]}` }] : [],
    );
    if (held.length > 0) {
      const named = await this.client.mget(held.map((entry) => entry.mapping));
      const stale = held.filter((entry, i) => named[i] === entry.id).map((entry) => entry.mapping);
      if (stale.length > 0) await this.client.del(...stale);
    }
    return this.reserve(instanceIds);
  }

  /** New keys from the counter for `instanceIds`, written both ways (an old mapping is replaced). */
  private async reserve(instanceIds: readonly string[]): Promise<Map<string, number>> {
    const minimum = Math.max(this.minimum, this.lastKey + 1);
    const last = Number(
      await this.client.eval(RESERVE_KEYS, 1, KEY_COUNTER, this.start, minimum, instanceIds.length),
    );
    if (!Number.isSafeInteger(last)) throw new RangeError(`key counter answered ${last}`);
    if (last > MAX_KEY) throw new RangeError("trip keys exhausted");
    this.lastKey = last;
    if (this.clockFloor && last > this.clockFloor()) this.aheadOfClock++;
    const first = last - instanceIds.length + 1;
    const result = new Map<string, number>();
    const pipeline = this.client.pipeline();
    instanceIds.forEach((id, i) => {
      const key = first + i;
      result.set(id, key);
      pipeline.set(`${KEY_PREFIX}${id}`, String(key), "EX", KEY_TTL_S);
      pipeline.set(`${INSTANCE_PREFIX}${key}`, id, "EX", KEY_TTL_S);
    });
    await pipeline.exec();
    return result;
  }

  /** SET NX both ways with the mappings' TTL: a mapping Valkey holds is never replaced. */
  async adopt(entries: readonly (readonly [key: number, instanceId: string])[]): Promise<void> {
    if (entries.length === 0) return;
    const pipeline = this.client.pipeline();
    for (const [key, id] of entries) {
      pipeline.set(`${INSTANCE_PREFIX}${key}`, id, "EX", KEY_TTL_S, "NX");
      pipeline.set(`${KEY_PREFIX}${id}`, String(key), "EX", KEY_TTL_S, "NX");
    }
    await pipeline.exec();
  }

  async instancesOf(keys: readonly number[]): Promise<Map<number, string>> {
    const result = new Map<number, string>();
    if (keys.length === 0) return result;
    const values = await this.client.mget(keys.map((key) => `${INSTANCE_PREFIX}${key}`));
    keys.forEach((key, i) => {
      const id = values[i];
      if (id) result.set(key, id);
    });
    return result;
  }
}

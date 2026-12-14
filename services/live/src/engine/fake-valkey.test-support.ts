import type Valkey from "iovalkey";

/** The few Valkey commands the key store uses, in memory; `flush` loses everything, as FLUSHDB. */
export class FakeValkey {
  readonly values = new Map<string, string>();
  readonly ttls = new Map<string, number>();

  async mget(keys: string[]): Promise<(string | null)[]> {
    return keys.map((key) => this.values.get(key) ?? null);
  }

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  /** SET with the options the key store passes: `EX <seconds>` and `NX`, in any order. */
  async set(key: string, value: string, ...options: (string | number)[]): Promise<"OK" | null> {
    if (options.includes("NX") && this.values.has(key)) return null;
    this.values.set(key, value);
    const ex = options.indexOf("EX");
    if (ex >= 0) this.ttls.set(key, Number(options[ex + 1]));
    return "OK";
  }

  async del(...keys: string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) if (this.values.delete(key)) removed++;
    return removed;
  }

  async incrby(key: string, by: number): Promise<number> {
    const next = Number(this.values.get(key) ?? "0") + by;
    this.values.set(key, String(next));
    return next;
  }

  /** The key store's one script: raise the counter to its floors, then count up. */
  async eval(
    _script: string,
    _keys: number,
    counter: string,
    start: number | string,
    minimum: number | string,
    by: number | string,
  ): Promise<number> {
    const held = this.values.get(counter);
    const floor =
      held === undefined
        ? Math.max(Number(start), Number(minimum))
        : Math.max(Number(held) + 1, Number(minimum));
    this.values.set(counter, String(floor - 1));
    return this.incrby(counter, Number(by));
  }

  flush(): void {
    this.values.clear();
    this.ttls.clear();
  }

  pipeline() {
    const queued: (() => Promise<unknown>)[] = [];
    const chain = {
      set: (key: string, value: string, ...options: (string | number)[]) => {
        queued.push(() => this.set(key, value, ...options));
        return chain;
      },
      exec: async () => {
        for (const run of queued) await run();
        return [];
      },
    };
    return chain;
  }

  asValkey(): Valkey {
    return this as unknown as Valkey;
  }
}

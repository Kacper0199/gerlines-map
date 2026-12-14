interface Held<T> {
  readonly value: Promise<T>;
  readonly until: number;
}

/**
 * Keeps the last answers for a while and runs one read per key at a time, so every visitor who looks at the same
 * moment costs one query. A failed read is not kept.
 */
export function recent<T>(options: {
  readonly size: number;
  readonly ttlMs: number;
  readonly now: () => number;
}): (key: string, read: () => Promise<T>) => Promise<T> {
  const held = new Map<string, Held<T>>();
  return (key, read) => {
    const now = options.now();
    const found = held.get(key);
    if (found && found.until > now) return found.value;
    held.delete(key);
    const value = read();
    held.set(key, { value, until: now + options.ttlMs });
    value.catch(() => {
      if (held.get(key)?.value === value) held.delete(key);
    });
    const oldest = held.keys().next().value;
    if (held.size > options.size && oldest !== undefined) held.delete(oldest);
    return value;
  };
}

/** A value made on first use and kept: formatters and collators cost startup time when made as a module loads. */
export function madeOnce<T>(make: () => T): () => T {
  let value: T | undefined;
  let made = false;
  return () => {
    if (!made) {
      value = make();
      made = true;
    }
    return value as T;
  };
}

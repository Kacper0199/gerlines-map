export interface AddressSyncStarters<Url extends { stop(): void }> {
  addPopListener(listener: () => void): () => void;
  url(): Url;
  panels(traversals: () => number): { stop(): void };
}

/**
 * Starts the address syncs with the Back and Forward counter heard before any of them, so a write another listener
 * queues on a step reads the entry it came back to instead of rewriting it.
 */
export function startAddressSyncs<Url extends { stop(): void }>(
  starters: AddressSyncStarters<Url>,
): { readonly url: Url; stop(): void } {
  let traversals = 0;
  const stopCount = starters.addPopListener(() => {
    traversals += 1;
  });
  const url = starters.url();
  const panels = starters.panels(() => traversals);
  return {
    url,
    stop() {
      stopCount();
      url.stop();
      panels.stop();
    },
  };
}

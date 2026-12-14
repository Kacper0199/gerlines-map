/**
 * Milliseconds that only grow, for limits, cache lifetimes and waits. `Date.now` is the world's clock: a replay that
 * starts again moves it back by hours, and the instant the map shows is data, never a duration.
 */
export const monotonicNow = (): number => performance.now();

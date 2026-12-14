export const HEAT_LEVELS = 5;

/** How much of the delay colour each level holds over the surface, from the best fifth to the worst. */
const MIX = [22, 38, 56, 76, 100] as const;

/**
 * Late and very late arrivals as two steps of that hue: the Delay mode's red and magenta lie too close in the dark
 * theme to stand side by side in a fill (OKLab distance 14, the floor is 15), these two are 24 apart or more.
 */
export const LATE_FILL = {
  late6: "color-mix(in oklab, var(--gl-delay-major) 60%, var(--gl-surface))",
  late16: "var(--gl-delay-major)",
} as const;

/**
 * The bounds that split `values` into fifths, ascending and without repeats, so few different values give fewer
 * classes. The scale follows the values shown, and its legend names the bounds.
 */
export function heatBounds(values: readonly number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length < 2) return [];
  const bounds = Array.from(
    { length: HEAT_LEVELS - 1 },
    (_, index) => sorted[Math.ceil(((index + 1) * sorted.length) / HEAT_LEVELS)] ?? 0,
  );
  return bounds.filter((bound, index) => bound > (bounds[index - 1] ?? sorted[0] ?? 0));
}

/** The level of a share on time: 0 the palest for the best class, `bounds.length` the strongest for the worst. */
export function heatLevel(share: number, bounds: readonly number[]): number {
  return bounds.filter((bound) => share < bound).length;
}

/** One hue from the surface up: the fewer on time, the stronger. The strongest class always takes the whole colour. */
export function heatColour(level: number, classes: number): string {
  const step = classes <= 1 ? 2 : Math.round((level * (MIX.length - 1)) / (classes - 1));
  return `color-mix(in oklab, var(--gl-delay-major) ${MIX[step] ?? 100}%, var(--gl-surface))`;
}

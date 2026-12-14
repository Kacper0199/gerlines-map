const STEPS = [0.05, 0.1, 0.2, 0.25, 0.5, 1];

/** A maximum share rounded up so that half of it is also a clean tick. */
export function niceMax(max: number): number {
  if (max <= 0) return 0.1;
  const step = STEPS.find((candidate) => max <= candidate * 2) ?? 1;
  return Math.min(1, Math.ceil(max / step - 1e-9) * step);
}

export function tickValues(max: number): number[] {
  return [0, max / 2, max];
}

/** A column from the baseline up, with the radius only on the data end (top). */
export function columnPath(
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): string {
  const base = y + height;
  const r = Math.min(radius, width / 2, height);
  if (height <= radius * 1.5 || r <= 0) {
    return `M${x} ${base}V${y}H${x + width}V${base}Z`;
  }
  return `M${x} ${base}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}H${x + width - r}A${r} ${r} 0 0 1 ${x + width} ${y + r}V${base}Z`;
}

const BAND_BAR_MAX_PX = 24;
const BAND_GAP_PX = 8;

export interface BandColumn {
  readonly slotX: number;
  readonly slotWidth: number;
  readonly center: number;
  readonly barX: number;
  readonly barWidth: number;
}

/** Ordered bands side by side in equal slots, each with a column of at most 24 px in its middle. */
export function bandColumns(count: number, plotWidth: number): BandColumn[] {
  const slotWidth = count === 0 ? 0 : plotWidth / count;
  const barWidth = Math.max(2, Math.min(BAND_BAR_MAX_PX, Math.floor(slotWidth - BAND_GAP_PX)));
  return Array.from({ length: count }, (_, index) => {
    const slotX = index * slotWidth;
    const center = slotX + slotWidth / 2;
    return { slotX, slotWidth, center, barX: center - barWidth / 2, barWidth };
  });
}

/** The centre of a label of `width` near `center`, moved in so it stays inside the plot. */
export function labelX(center: number, width: number, plotWidth: number): number {
  return Math.max(width / 2, Math.min(plotWidth - width / 2, center));
}

const MIN_BAND_PX = 2;

/** A column height on the band axis: a real value never drops under 2 px, a zero draws nothing. */
export function bandHeight(value: number, top: number, plotHeight: number): number {
  if (value <= 0 || top <= 0) return 0;
  return Math.max(MIN_BAND_PX, (value / top) * plotHeight);
}

const LABEL_HEIGHT = 11;
const LABEL_LIFT = 4;
const LINE_CLEARANCE = 3;

/**
 * Where the number of an extreme hour goes: above the tallest bar within one hour of it, so it
 * never prints over a neighbour. Null when the average line crosses that spot; the readout
 * still gives the value.
 */
export function extremeLabelY(
  shares: readonly (number | null)[],
  index: number,
  average: number | null,
  plotTop: number,
  plotHeight: number,
): number | null {
  const near = [shares[index - 1], shares[index], shares[index + 1]].flatMap((value) =>
    value === null || value === undefined ? [] : [value],
  );
  if (near.length === 0) return null;
  const yOf = (share: number) => plotTop + plotHeight - share * plotHeight;
  const y = yOf(Math.max(...near)) - LABEL_LIFT;
  if (average !== null) {
    const line = yOf(average);
    if (line > y - LABEL_HEIGHT - LINE_CLEARANCE && line < y + LINE_CLEARANCE) return null;
  }
  return y;
}

/** A count rounded up to 1, 2, 4, 5 or 10 times a power of ten, at least 2, so half of it is a clean tick too. */
export function niceCount(max: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(1, max)));
  const step = [1, 2, 4, 5, 10].find((candidate) => max <= candidate * power) ?? 10;
  return Math.max(2, step * power);
}

/** Stacked areas from the baseline up, one path per part, straight between the points and never past a value. */
export function riverBands(
  parts: readonly (readonly number[])[],
  xOf: (index: number) => number,
  yOf: (value: number) => number,
): string[] {
  const length = parts[0]?.length ?? 0;
  let below: readonly number[] = Array.from({ length }, () => 0);
  return parts.map((part) => {
    const floor = below;
    const above = part.map((value, index) => value + (floor[index] ?? 0));
    below = above;
    const point = (value: number, index: number) =>
      `${xOf(index).toFixed(1)} ${yOf(value).toFixed(1)}`;
    return `M${above.map(point).join("L")}L${floor.map(point).reverse().join("L")}Z`;
  });
}

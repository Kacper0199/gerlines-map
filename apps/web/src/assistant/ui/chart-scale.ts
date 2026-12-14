import type { AssistantDataParts } from "@gerlines/assistant-contract";

export type ChartPoint = AssistantDataParts["chart"]["points"][number];

export interface Extent {
  readonly min: number;
  readonly max: number;
}

/** The span of the bars: always with zero, and the whole hundred for percentages. */
export function barExtent(points: readonly ChartPoint[], unit: string | null): Extent {
  const values = points.flatMap((point) => (point.value === null ? [] : [point.value]));
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values, ...(unit === "%" ? [100] : []));
  return { min, max: max === min ? min + 1 : max };
}

/** Where a bar starts and how long it is, in percent of the track. */
export function barSpan(value: number, { min, max }: Extent): { left: number; width: number } {
  const share = (from: number) => ((from - min) / (max - min)) * 100;
  const zero = share(0);
  const end = share(value);
  return { left: Math.min(zero, end), width: Math.abs(end - zero) };
}

export interface LinePoint {
  readonly x: number;
  readonly y: number;
}

/** The points of a line in plot pixels; null where the data hold no value, so the line breaks there. */
export function linePoints(
  points: readonly ChartPoint[],
  width: number,
  height: number,
): (LinePoint | null)[] {
  const values = points.flatMap((point) => (point.value === null ? [] : [point.value]));
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const step = width / points.length;
  return points.map(({ value }, index) =>
    value === null
      ? null
      : { x: step * (index + 0.5), y: height - ((value - min) / span) * height },
  );
}

export function linePath(points: readonly (LinePoint | null)[]): string {
  return points
    .map((point, index) =>
      point === null
        ? ""
        : `${index > 0 && points[index - 1] ? "L" : "M"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`,
    )
    .join("");
}

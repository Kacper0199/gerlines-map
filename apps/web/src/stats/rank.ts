import type { StatsSummary } from "@gerlines/schema/stats";

export type RankColumn = "name" | "punctual" | "cancelled" | "mean";

export interface RankRow {
  readonly id: string;
  readonly name: string;
  readonly summary: StatsSummary;
}

const VALUE: Record<Exclude<RankColumn, "name">, (summary: StatsSummary) => number | null> = {
  punctual: (summary) => summary.punctual6,
  cancelled: (summary) => summary.cancelledShare,
  mean: (summary) => summary.meanDelayS,
};

/** Rows by one column, the worst first for figures and the alphabet for names; rows without a value come last. */
export function ranked<Row extends RankRow>(
  rows: readonly Row[],
  column: RankColumn,
  locale: string,
): Row[] {
  const byName = (a: RankRow, b: RankRow) => a.name.localeCompare(b.name, locale);
  if (column === "name") return [...rows].sort(byName);
  const direction = column === "punctual" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = VALUE[column](a.summary);
    const right = VALUE[column](b.summary);
    if (left === null || right === null) {
      return left === right ? byName(a, b) : left === null ? 1 : -1;
    }
    return (left - right) * direction || byName(a, b);
  });
}

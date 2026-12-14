import type { Copy } from "@gerlines/i18n";
import { CATEGORY_COLOR_NAMES, FOREIGN_OPACITY } from "@gerlines/ui";
import type { ColourMode } from "../../../modes/colour-mode.ts";
import type { DelayClass } from "../../../modes/delay.ts";
import {
  hasNeutralMark,
  NEUTRAL_GROUP_SIZE,
  operatorColourCss,
} from "../../../modes/operator-colours.ts";
import {
  groupName,
  isColouredGroup,
  OPERATOR_GROUPS,
  type OperatorGroup,
} from "../../../modes/operator-groups.ts";
import type { CategoryKey } from "../../../motion/categories.ts";
import type { DataStatus } from "../../../motion/protocol.ts";

export const LEGEND_CATEGORIES: readonly CategoryKey[] = [
  "hsr",
  "ld",
  "night",
  "rfast",
  "reg",
  "sbahn",
  "foreign",
];

const LEGEND_DELAY_CLASSES: readonly DelayClass[] = [
  "ok",
  "minor",
  "major",
  "severe",
  "none",
  "foreign",
];

const DELAY_COLOUR: Readonly<Record<DelayClass, string>> = {
  ok: "var(--gl-delay-ok)",
  minor: "var(--gl-delay-minor)",
  major: "var(--gl-delay-major)",
  severe: "var(--gl-delay-severe)",
  none: "var(--gl-cat-foreign)",
  foreign: "var(--gl-cat-foreign)",
};

export interface LegendEntry {
  readonly id: string;
  readonly name: string;
  /** A CSS colour: the mark of the map in the active colour mode. */
  readonly colour: string;
  /** Null while the count is not known: shown as missing, never as zero. */
  readonly count: number | null;
  readonly hollow: boolean;
  readonly opacity: number;
  /** The size of the mark against a full one: the neutral operator groups draw smaller, as on the map. */
  readonly scale: number;
  readonly shown: boolean;
  /** Present when the row can hide and show its trains on the map. */
  readonly toggle: "category" | "operator" | null;
}

export interface LegendState {
  readonly colourMode: ColourMode;
  readonly status: DataStatus;
  readonly hiddenCategories: readonly CategoryKey[];
  readonly hiddenOperatorGroups: readonly OperatorGroup[];
}

/** The counts are those of a frame once the first keyframe is applied; before that they are not shown. */
export function countsKnown(status: DataStatus): boolean {
  return status.state !== "loading" && status.dataTimeMs !== undefined && status.framed !== false;
}

export function categoryEntries(
  state: Pick<LegendState, "status" | "hiddenCategories">,
  copy: Pick<Copy, "categories">,
): LegendEntry[] {
  const known = countsKnown(state.status);
  return LEGEND_CATEGORIES.map((category) => ({
    id: category,
    name: copy.categories[category].legend,
    colour: `var(--gl-${CATEGORY_COLOR_NAMES[category]})`,
    count: known ? state.status.counts[category] : null,
    hollow: category === "night",
    opacity: category === "foreign" ? FOREIGN_OPACITY : 1,
    scale: 1,
    shown: !state.hiddenCategories.includes(category),
    toggle: "category",
  }));
}

function delayEntries(state: LegendState, copy: Pick<Copy, "legend">): LegendEntry[] {
  const counts = countsKnown(state.status) ? state.status.delayCounts : undefined;
  return LEGEND_DELAY_CLASSES.map((name) => ({
    id: name,
    name: copy.legend.delay[name],
    colour: DELAY_COLOUR[name],
    count: counts ? counts[name] : null,
    hollow: false,
    opacity: name === "foreign" ? FOREIGN_OPACITY : 1,
    scale: 1,
    shown: true,
    toggle: null,
  }));
}

function operatorEntries(state: LegendState, copy: Pick<Copy, "operatorMode">): LegendEntry[] {
  const counts = countsKnown(state.status) ? state.status.operatorCounts : undefined;
  return OPERATOR_GROUPS.map((group) => ({
    id: group,
    name: isColouredGroup(group)
      ? groupName(group)
      : group === "other"
        ? copy.operatorMode.other
        : copy.operatorMode.unknown,
    colour: operatorColourCss(group),
    count: counts ? counts[group] : null,
    hollow: false,
    opacity: 1,
    scale: hasNeutralMark(group) ? NEUTRAL_GROUP_SIZE : 1,
    shown: !state.hiddenOperatorGroups.includes(group),
    toggle: "operator",
  }));
}

/** The legend of the active colour mode: one entry per colour the map draws, in legend order. */
export function legendEntries(
  state: LegendState,
  copy: Pick<Copy, "categories" | "legend" | "operatorMode">,
): LegendEntry[] {
  if (state.colourMode === "delay") return delayEntries(state, copy);
  if (state.colourMode === "operator") return operatorEntries(state, copy);
  return categoryEntries(state, copy);
}

export interface BarSegment {
  readonly id: string;
  readonly colour: string;
  readonly hollow: boolean;
  readonly opacity: number;
  /** Share of the bar, 0 to 1. */
  readonly share: number;
  readonly shown: boolean;
}

/** The stacked bar: one segment per entry with trains, in legend order; nothing while a count is missing. */
export function barSegments(entries: readonly LegendEntry[]): BarSegment[] {
  if (entries.some((entry) => entry.count === null)) return [];
  const total = entries.reduce((sum, entry) => sum + (entry.count ?? 0), 0);
  if (total <= 0) return [];
  return entries
    .filter((entry) => (entry.count ?? 0) > 0)
    .map((entry) => ({
      id: entry.id,
      colour: entry.colour,
      hollow: entry.hollow,
      opacity: entry.opacity,
      share: (entry.count ?? 0) / total,
      shown: entry.shown,
    }));
}

/**
 * Two columns, read down the first and then the second, when the widest row of each fits beside the other with every name
 * whole; one column when not. `needs` are the rows' widths with their names unbroken, in reading order.
 */
export function legendColumns(needs: readonly number[], available: number, gapPx: number): 1 | 2 {
  const half = Math.ceil(needs.length / 2);
  const first = Math.max(0, ...needs.slice(0, half));
  const second = Math.max(0, ...needs.slice(half));
  if (first === 0 && second === 0) return 2;
  return first + gapPx + second <= available + 0.5 ? 2 : 1;
}

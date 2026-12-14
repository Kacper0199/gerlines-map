import type { PanelId } from "../../../state/panel-store.ts";

/** The views of the side panel's navigation stack. Home is always its root. */
export type PanelViewKind = "home" | "train" | "station" | PanelId;

export interface PanelStackInput {
  readonly selectedId: string | null;
  readonly stationId: string | null;
  /** The panel in the slot, and the one that waits behind a train or station card. */
  readonly activePanel: PanelId | null;
  readonly waitingPanel: PanelId | null;
  /** The panel the shown one was opened from and Back returns to (the lines explorer under a line). */
  readonly parentPanel?: PanelId | null;
  /** The station whose board the shown train was opened from: Back leads to it. */
  readonly returnStationId?: string | null;
  /** The planner was entered from a station's reach: Back leads to that station. */
  readonly fromReach?: boolean;
}

/**
 * The stack from its root to the view on top. A train or a station sits above the panel it was opened from, which
 * sits above home, so Back walks one step down and Close returns to home.
 */
export function panelStack(input: PanelStackInput): readonly PanelViewKind[] {
  const stack: PanelViewKind[] = ["home"];
  const card: PanelViewKind | null =
    input.selectedId !== null ? "train" : input.stationId !== null ? "station" : null;
  const panel = input.activePanel ?? (card !== null ? input.waitingPanel : null);
  if (panel !== null && input.parentPanel) stack.push(input.parentPanel);
  if (panel === "journeys" && input.fromReach) stack.push("station");
  if (panel !== null) stack.push(panel);
  if (card === "train" && input.returnStationId) stack.push("station");
  if (card !== null) stack.push(card);
  return stack;
}

export function topView(stack: readonly PanelViewKind[]): PanelViewKind {
  return stack[stack.length - 1] ?? "home";
}

/** The view Back leads to: the one under the top, home when nothing else is under it. */
export function backTarget(stack: readonly PanelViewKind[]): PanelViewKind {
  return stack[stack.length - 2] ?? "home";
}

export type StackMove = "forward" | "back" | "none";

/** Which way the panel moved between two stacks, for the direction of the transition. */
export function stackMove(
  previous: readonly PanelViewKind[],
  next: readonly PanelViewKind[],
): StackMove {
  if (topView(previous) === topView(next)) return "none";
  if (next.length > previous.length) return "forward";
  if (next.length < previous.length) return "back";
  return previous.includes(topView(next)) ? "back" : "forward";
}

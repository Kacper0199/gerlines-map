import type { Copy } from "@gerlines/i18n";

/** The two sides of the pill switch on top of the side panel (DESIGN.md, Side switch). */
export const SIDES = ["explore", "assistant"] as const;
export type Side = (typeof SIDES)[number];

export const DEFAULT_SIDE: Side = "explore";

export interface SideSwitchSegment {
  readonly side: Side;
  readonly label: string;
}

export interface SideSwitchModel {
  readonly label: string;
  readonly segments: readonly SideSwitchSegment[];
}

export function sideSwitchModel(copy: Pick<Copy, "sideSwitch">): SideSwitchModel {
  const { label, explore, assistant } = copy.sideSwitch;
  return {
    label,
    segments: [
      { side: "explore", label: explore },
      { side: "assistant", label: assistant },
    ],
  };
}

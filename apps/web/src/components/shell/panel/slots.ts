import type { ComponentType } from "react";
import { AssistantPanel } from "../../../assistant/AssistantPanel.tsx";

export interface AssistantSlotProps {
  /** True in the phone sheet, false in the side panel of the desktop and the tablet. */
  readonly phone: boolean;
}

/**
 * The AI Assistant side of the panel. It fills the panel under the switch (a flex column of the panel's height, 400 px
 * wide on desktop) and owns its scrolling; it loads its chat code lazily, since most visits never open it.
 */
export const ASSISTANT_SLOT: { Panel: ComponentType<AssistantSlotProps> } = {
  Panel: AssistantPanel,
};

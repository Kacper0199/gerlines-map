import type { ComponentType } from "react";
import {
  LinesDrawer,
  StationPickerDrawer,
  StationPickerSummary,
  TrainPickerDrawer,
  TrainPickerSummary,
} from "../../../lines/drawers.tsx";

/** The drawers of the panel home whose content is built outside the shell. */
export type HomeDrawerId = "pickTrain" | "pickStation" | "lines";

export interface HomeDrawerSlot {
  /**
   * The drawer's body. It mounts when the drawer first opens and stays mounted while the home view lives, so load
   * heavy content lazily inside it. It is laid out in the drawer's 12 px inset, at most 376 px wide on desktop.
   */
  readonly Body: ComponentType;
  /**
   * The words at the right of the drawer's head (Main stations, 2,694 running, Biggest first). A component, so it
   * may read stores and copy; render plain text only.
   */
  readonly Summary?: ComponentType;
}

/**
 * The content of the drawers Pick a train, Pick a station and Lines. A drawer without an entry is shown as
 * not available yet, with the Soon tag. To fill one, add its entry here:
 *
 *   lines: { Body: LinesDrawer },
 */
export const HOME_DRAWERS: Partial<Record<HomeDrawerId, HomeDrawerSlot>> = {
  pickTrain: { Body: TrainPickerDrawer, Summary: TrainPickerSummary },
  pickStation: { Body: StationPickerDrawer, Summary: StationPickerSummary },
  lines: { Body: LinesDrawer },
};

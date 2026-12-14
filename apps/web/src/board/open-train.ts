import { isTripInstanceId } from "../components/train/SelectedTrain.tsx";
import { liveKeyOf } from "../live/train-ids.ts";
import { type StationSelection, usePlaceStore } from "../state/place-store.ts";
import { useAppStore } from "../state/store.ts";
import { useBoardStore } from "./store.ts";

let stopWaiting: (() => void) | undefined;

/** A shared train id turns into the frame key of the same train once its detail is there. */
const sameTrain = (before: string, after: string) =>
  before === after || (isTripInstanceId(before) && liveKeyOf(after) !== null);

/**
 * Opens a train from a board. One selection holds at a time, so the station steps aside; it comes back when the train
 * card closes with nothing else chosen meanwhile, and the board stands where it was.
 */
export function openTrainFromBoard(
  station: StationSelection,
  tripInstanceId: string,
  rowKey: string,
): void {
  stopWaiting?.();
  useBoardStore.getState().remember({ openedKey: rowKey });
  useAppStore.getState().select(tripInstanceId);
  usePlaceStore.getState().selectStation(null);
  usePlaceStore.getState().setReturnStation(station);
  let current = tripInstanceId;
  const stopApp = useAppStore.subscribe(({ selectedId }) => {
    if (selectedId === current) return;
    if (selectedId !== null && sameTrain(current, selectedId)) {
      current = selectedId;
      return;
    }
    stopWaiting?.();
    if (selectedId === null) usePlaceStore.getState().selectStation(station);
  });
  const stopPlace = usePlaceStore.subscribe((state) => {
    if (state.station !== null || state.pendingStationId !== null) stopWaiting?.();
  });
  stopWaiting = () => {
    stopWaiting = undefined;
    stopApp();
    stopPlace();
    usePlaceStore.getState().setReturnStation(null);
  };
}

import { useCopy, useFormatters } from "@gerlines/i18n/react";
import { useShellWords } from "@gerlines/i18n/shell-words";
import { lazy, Suspense } from "react";
import { heldSinceMs } from "../components/shell/live-label.ts";
import { useAppStore } from "../state/store.ts";
import { LinesShape, PickerShape } from "./picker-shape.tsx";
import { useLinesStore } from "./store.ts";

const LinesExplorer = lazy(() =>
  import("./LinesExplorer.tsx").then((module) => ({ default: module.LinesExplorer })),
);
const TrainPicker = lazy(() =>
  import("./Pickers.tsx").then((module) => ({ default: module.TrainPicker })),
);
const StationPicker = lazy(() =>
  import("./Pickers.tsx").then((module) => ({ default: module.StationPicker })),
);

/** The body of the Lines drawer of the panel home: the explorer in the drawer's own inset. */
export function LinesDrawer() {
  return (
    <Suspense fallback={<LinesShape label={useShellWords().lines.linesLoading} />}>
      <LinesExplorer compact />
    </Suspense>
  );
}

/** The body of the Pick a train drawer. */
export function TrainPickerDrawer() {
  return (
    <Suspense fallback={<PickerShape label={useShellWords().lines.trainsLoading} />}>
      <TrainPicker />
    </Suspense>
  );
}

/**
 * Beside the drawer's title: how many trains run, or in an outage the time the count is from, as the home view says: the
 * trains drawn and those still waiting for their track, one count on both.
 */
export function TrainPickerSummary() {
  const { lines } = useShellWords();
  const { shell } = useCopy();
  const { clock, count } = useFormatters();
  const heldSince = useAppStore((state) => heldSinceMs(state.status));
  const trips = useAppStore((state) =>
    state.status.framed === false || state.status.dataTimeMs === undefined
      ? null
      : state.status.trips + state.status.untracked,
  );
  if (trips === null) return null;
  return heldSince === null
    ? lines.trainsRunning(count(trips))
    : `${count(trips)} ${shell.home.asOf(clock(heldSince))}`;
}

/** The body of the Pick a station drawer. */
export function StationPickerDrawer() {
  return (
    <Suspense fallback={<PickerShape label={useShellWords().lines.stationsLoading} column />}>
      <StationPicker />
    </Suspense>
  );
}

/** Beside the drawer's title: the order the stations are listed in. */
export function StationPickerSummary() {
  const { lines } = useShellWords();
  const sort = useLinesStore((state) => state.stationSort);
  return lines.stationSorts[sort];
}

import { type StationCardCopy, stationCardCopyFor } from "./copy-station-card.ts";
import { useLocale } from "./react.ts";

export { type StationCardCopy, stationCardCopyFor } from "./copy-station-card.ts";

export function useStationCardCopy(): StationCardCopy {
  return stationCardCopyFor(useLocale());
}

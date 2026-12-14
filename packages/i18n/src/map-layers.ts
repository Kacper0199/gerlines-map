import { type MapLayersCopy, mapLayersCopyFor } from "./copy-map-layers.ts";
import { useLocale } from "./react.ts";

export { type MapLayersCopy, mapLayersCopyFor } from "./copy-map-layers.ts";

export function useMapLayersCopy(): MapLayersCopy {
  return mapLayersCopyFor(useLocale());
}

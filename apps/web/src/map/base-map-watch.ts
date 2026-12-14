import type { Map as MapLibreMap, RasterTileSource, VectorTileSource } from "maplibre-gl";
import { create } from "zustand";

/** The sources whose tiles are the ground of a map style; trains, tracks and the outline come from elsewhere. */
const BASE_SOURCES: ReadonlySet<string> = new Set(["openmaptiles", "satellite-base", "satellite"]);
/** One lost tile is a gap, this many in a row without one that arrives are an outage. */
export const TILES_LOST = 3;

interface BaseMapStore {
  readonly missing: boolean;
  /** Grows with every answer to a failed retry, so the next one is planned. */
  readonly failures: number;
  readonly retry: () => void;
}

export const useBaseMap = create<BaseMapStore>()(() => ({
  missing: false,
  failures: 0,
  retry: () => undefined,
}));

interface SourceEvent {
  readonly sourceId?: string;
  readonly tile?: { readonly state?: string };
}

export type WatchedMap = Pick<MapLibreMap, "getSource"> & {
  on(type: "error" | "sourcedata", listener: (event: SourceEvent) => void): unknown;
};

function reload(source: ReturnType<MapLibreMap["getSource"]>): void {
  if (source?.type === "vector") {
    const vector = source as VectorTileSource;
    if (vector.url) vector.setUrl(vector.url);
  } else if (source?.type === "raster") {
    const raster = source as RasterTileSource;
    raster.setTiles(raster.tiles);
  }
}

/** Tells the page when the tiles of the base map do not come, and when they do again. */
export function watchBaseMap(map: WatchedMap): void {
  const lost = new Map<string, number>();
  const down = new Set<string>();
  const publish = () => useBaseMap.setState({ missing: down.size > 0 });
  const retry = () => {
    for (const id of [...down]) {
      const source = map.getSource(id);
      if (source) reload(source);
      else down.delete(id);
    }
    lost.clear();
    publish();
  };
  useBaseMap.setState({ missing: false, failures: 0, retry });
  map.on("error", ({ sourceId, tile }) => {
    if (sourceId === undefined || !BASE_SOURCES.has(sourceId)) return;
    const count = (lost.get(sourceId) ?? 0) + (tile ? 1 : TILES_LOST);
    lost.set(sourceId, count);
    if (count < TILES_LOST) return;
    lost.set(sourceId, 0);
    down.add(sourceId);
    publish();
    useBaseMap.setState((state) => ({ failures: state.failures + 1 }));
  });
  map.on("sourcedata", ({ sourceId, tile }) => {
    if (sourceId === undefined || tile?.state !== "loaded") return;
    lost.delete(sourceId);
    if (down.delete(sourceId)) publish();
  });
}

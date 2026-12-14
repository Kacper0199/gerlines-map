import type { Map as MapLibreMap } from "maplibre-gl";
import { type RefObject, useEffect } from "react";
import type { TrainMap } from "../../map/train-map.ts";

export interface CameraView {
  readonly center: [number, number];
  readonly zoom: number;
  readonly pitch: number;
  readonly bearing: number;
}

const RETURN_MS = 700;

let readMap: () => MapLibreMap | null = () => null;

/** Lets the screen actions read and restore the camera; mounted once beside the map. */
export function AssistantMapPort({ handle }: { handle: RefObject<TrainMap | null> }) {
  useEffect(() => {
    readMap = () => handle.current?.maplibre ?? null;
    return () => {
      readMap = () => null;
    };
  }, [handle]);
  return null;
}

export function cameraNow(): CameraView | null {
  const map = readMap();
  if (map === null) return null;
  const center = map.getCenter();
  return {
    center: [center.lng, center.lat],
    zoom: map.getZoom(),
    pitch: map.getPitch(),
    bearing: map.getBearing(),
  };
}

/** Moves the camera back after the selection's own camera move of the same undo has started, so this one wins. */
export function restoreCamera(view: CameraView | null): void {
  if (view === null) return;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      readMap()?.easeTo({ ...view, duration: reduced ? 0 : RETURN_MS });
    }),
  );
}

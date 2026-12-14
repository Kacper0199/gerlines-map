import type { Copy } from "@gerlines/i18n";
import type { DataState, DataStatus } from "../../motion/protocol.ts";

const NATIONAL_STAGE_ZOOM = 8;
const REGION_STAGE_ZOOM = 10;

/** The state of the data in words: Live, Recorded sample, Data is stale, or what failed; Loading trains also while their tracks are read. */
export function liveLabel(copy: Pick<Copy, "live">, status: DataStatus): string {
  const drawing = status.state === "live" || status.state === "recorded";
  if (drawing && status.tracksReady === false) return copy.live.loading;
  const labels: Record<DataState, string> = {
    loading: copy.live.loading,
    live: copy.live.live,
    recorded: copy.live.recorded,
    stale: copy.live.stale,
    error: status.error ? copy.live.errors[status.error] : copy.live.error,
  };
  return labels[status.state];
}

/** The time the counts are from while no newer frame comes, or null while they are the present of the map. */
export function heldSinceMs(status: DataStatus): number | null {
  const held = status.state === "error" || status.state === "stale";
  return held ? (status.frameTimeMs ?? null) : null;
}

export function stageLabel(copy: Pick<Copy, "stage">, zoom: number): string {
  if (zoom < NATIONAL_STAGE_ZOOM) {
    return copy.stage.national;
  }
  return zoom < REGION_STAGE_ZOOM ? copy.stage.region : copy.stage.city;
}

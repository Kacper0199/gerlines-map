import type { DataStatus } from "../motion/protocol.ts";

/** How long the live data must stay failed before the map stops waiting for tracks. */
export const ERROR_SETTLES_MS = 5_000;

/** Whether the map may stop waiting for tracks: almost every train has one, or the live data failed for a while. */
export class TracksSettled {
  private errorSince: number | undefined;

  settled(status: DataStatus, now: number): boolean {
    if (status.state !== "error") {
      this.errorSince = undefined;
      return status.state !== "loading" && status.tracksReady !== false;
    }
    this.errorSince ??= now;
    return now - this.errorSince >= ERROR_SETTLES_MS;
  }
}

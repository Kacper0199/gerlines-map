import type { LineProfile, LineTrips } from "@gerlines/schema/line-runs";
import type { LineDetail } from "@gerlines/schema/lines";
import { create } from "zustand";
import type { AnswerWithRetry } from "./use-answer.ts";

/** Days of runs the bands are counted from. */
export const PROFILE_DAYS = 28;

const IDLE = { status: "idle", retry: () => undefined } as const;

/**
 * The answers of the open line. The runtime that draws the line on the map reads them from the API and keeps them
 * here, so the panel shows the same answers and none is asked twice.
 */
export interface LineData {
  readonly detail: AnswerWithRetry<LineDetail>;
  readonly profile: AnswerWithRetry<LineProfile>;
  readonly trips: AnswerWithRetry<LineTrips>;
  /** The map draws the line: its track is measured. Null until the detail is read. */
  readonly onMap: boolean | null;
}

export const NO_LINE_DATA: LineData = { detail: IDLE, profile: IDLE, trips: IDLE, onMap: null };

export const useLineData = create<LineData>()(() => NO_LINE_DATA);

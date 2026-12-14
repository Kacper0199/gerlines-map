import { encodeDelta, encodeKeyframe } from "@gerlines/live-frame";

/** The six rendered hours of the fixture day end at this instant (Unix seconds). */
export const HOURS_END = Date.parse("2026-10-25T14:00:00Z") / 1000;
export const HOURS_REVISION = "0000000000e2";
const HOUR = 3600;
const STEP = 10;
const KEYFRAME_EVERY = 6;
const SHAPE_EPOCH = 3;

export const HOUR_STARTS = Array.from({ length: 6 }, (_, index) => HOURS_END - (6 - index) * HOUR);

const baseOf = (sequence: number) =>
  Math.floor((sequence - 1) / KEYFRAME_EVERY) * KEYFRAME_EVERY + 1;

/** The index of one rendered hour: a head every ten seconds over a time line in which no train runs. */
function index(start: number): unknown {
  const heads = Array.from({ length: HOUR / STEP }, (_, i) => {
    const sequence = i + 1;
    const base = baseOf(sequence);
    return [start + STEP * sequence, sequence, base, Math.max(1, base - 5), 1];
  });
  return {
    data: {
      format: 1,
      start,
      end: start + HOUR,
      revision: HOURS_REVISION,
      shapeEpoch: SHAPE_EPOCH,
      heads,
    },
  };
}

function frame(start: number, kind: string, sequence: number): Uint8Array | null {
  if (sequence < 1 || sequence > HOUR / STEP) return null;
  const common = {
    sequence,
    timetableVersion: 1,
    shapeEpoch: SHAPE_EPOCH,
    timeBase: start + STEP * sequence,
    trips: [],
  };
  if (kind === "k") {
    return sequence === baseOf(sequence) ? encodeKeyframe({ kind: "keyframe", ...common }) : null;
  }
  return sequence > 1
    ? encodeDelta({ kind: "delta", ...common, baseSequence: sequence - 1, removed: [] })
    : null;
}

/**
 * The rendered hours of the fixture day, played as hours in which no train runs, so a selected train is not in their
 * frames. Answers the hour's index and its frames; null for any other path.
 */
export function emptyHour(path: string): { json: unknown } | { bytes: Uint8Array } | null {
  const match = /^\/playback\/v1\/w\/(\d+)(?:\/([0-9a-f]{12})\/(k|d)\/(\d+)\.bin)?$/.exec(path);
  const start = Number(match?.[1]);
  if (!match || !HOUR_STARTS.includes(start)) return null;
  if (match[2] === undefined) return { json: index(start) };
  if (match[2] !== HOURS_REVISION) return null;
  const bytes = frame(start, match[3] ?? "", Number(match[4]));
  return bytes === null ? null : { bytes };
}

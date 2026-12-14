import { knownTripOfFrameKey } from "../../live/playback/active-window.ts";
import { liveKeyOf } from "../../live/train-ids.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(id: string | null): id is string {
  return id !== null && UUID.test(id);
}

/** The trip instance of a selection id, null while a frame key has not been looked up. */
export function tripOfSelection(selectedId: string | null): string | null {
  const key = liveKeyOf(selectedId);
  const id = key === null ? selectedId : knownTripOfFrameKey(key);
  return isUuid(id) ? id : null;
}

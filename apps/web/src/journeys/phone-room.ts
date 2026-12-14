export interface PhoneEdges {
  readonly height: number;
  /** Lower edge of the search pill, and of the quick entries under it. */
  readonly pillBottom: number;
  readonly entriesBottom: number;
  /** Upper edge of the time dock, or of the sheet's credit line where the dock steps aside. */
  readonly floatTop: number;
}

const AIR = 12;
const SIDE = 32;
/** The column of map buttons at the right edge. */
const BUTTONS = 64;
/** With less room than this under the quick entries, the route takes their row as well. */
const ROOM_MIN = 180;

/** The map area a route is fitted into on the phone: always above the dock, under the quick entries where it fits. */
export function phoneRouteRoom({ height, pillBottom, entriesBottom, floatTop }: PhoneEdges): {
  top: number;
  bottom: number;
  left: number;
  right: number;
} {
  const roomy = floatTop - entriesBottom >= ROOM_MIN;
  return {
    top: Math.round(roomy ? entriesBottom : pillBottom) + AIR,
    bottom: Math.round(height - floatTop) + AIR,
    left: SIDE,
    right: BUTTONS,
  };
}

const PILL_BOTTOM = 76;
const CREDITS = 60;

/** Where the shell's parts stand now; a part that is not drawn leaves its place to the next one. */
export function measurePhoneEdges(doc: Document = document): PhoneEdges | null {
  const height = window.innerHeight;
  const rectOf = (slot: string) => {
    const rect = doc.querySelector(`[data-slot=${slot}]`)?.getBoundingClientRect();
    return rect && rect.height > 0 ? rect : null;
  };
  const sheet = rectOf("phone-sheet");
  const dock = rectOf("time-dock");
  const floatTop = dock?.top ?? (sheet === null ? null : sheet.top - CREDITS);
  if (floatTop === null) return null;
  return {
    height,
    pillBottom: PILL_BOTTOM,
    entriesBottom: rectOf("quick-entries")?.bottom ?? PILL_BOTTOM,
    floatTop,
  };
}

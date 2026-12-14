export interface Viewport {
  readonly width: number;
  readonly height: number;
  /** A card or panel holds the left slot, so the map view must stay clear of it. */
  readonly leftSlotOpen?: boolean;
  /** The height of the time dock grown into the playback bar in place of the measured one; null while it is a pill. */
  readonly dock?: number | null;
}

export interface ViewPadding {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

const PHONE_TOP = 132;
const DEFAULT_SHEET_HEIGHT = 184;
const ABOVE_SHEET = 112;
const EDGE = 12;
const PANEL_WIDTH = 400;
const NARROW_PANEL_WIDTH = 360;
const NARROW_MAX_WIDTH = 1100;
const MAP_BUTTON = 44;
const DOCK_TOP = 104;

/** Under the search pill alone, and above the sheet with only the credit line over it. */
const PHONE_PILL = 76;
const PHONE_CREDITS = 60;
const HALF_SHEET_SHARE = 0.56;
const HALF_MIN = 320;
/** Below this height between the search pill and the credit line a panel's half leaves the camera where it was. */
export const COUNTRY_ROOM_MIN = 220;

let measuredSheetPeek: number | null = null;

export function setSheetPeek(height: number | null): void {
  measuredSheetPeek = height;
}

const DOCK_PILL = 56;
/** However tall the dock grows over a raised sheet, the country keeps this much height. */
const COUNTRY_MIN = 200;

type DockListener = (before: number | null, after: number | null) => void;

let grownDock: number | null = null;
const dockListeners = new Set<DockListener>();

/** The height the grown time dock has now, null once it is a pill again. */
export function setGrownDock(height: number | null): void {
  if (height === grownDock) return;
  const before = grownDock;
  grownDock = height;
  for (const listener of dockListeners) listener(before, height);
}

export function watchGrownDock(listener: DockListener): () => void {
  dockListeners.add(listener);
  return () => dockListeners.delete(listener);
}

/** The view also clears the grown dock; a caller without a viewport gets the room over the pill. */
function aboveDock(padding: ViewPadding, viewport: Viewport | undefined): ViewPadding {
  const dock = viewport?.dock === undefined ? grownDock : viewport.dock;
  if (viewport === undefined || dock === null) return padding;
  const room = viewport.height - padding.top - COUNTRY_MIN;
  const bottom = Math.min(padding.bottom + Math.max(0, dock - DOCK_PILL), room);
  return { ...padding, bottom: Math.max(padding.bottom, bottom) };
}

/**
 * The free map area of the desktop shell: right of the side panel (400 px, 360 px up to 1100 px wide, 12 px from the
 * edge and 12 px of air), left of the column of map buttons, above the time dock. The panel is always there, so the
 * view is the same with and without a card in it.
 */
function desktopPadding(viewport: Viewport | undefined): ViewPadding {
  const narrow = viewport !== undefined && viewport.width <= NARROW_MAX_WIDTH;
  return {
    top: 24,
    bottom: DOCK_TOP,
    left: (narrow ? NARROW_PANEL_WIDTH : PANEL_WIDTH) + 2 * EDGE,
    right: MAP_BUTTON + 2 * EDGE,
  };
}

/**
 * The phone's room over a sheet at its half while the empty planner is open: the quick entries and the time dock step
 * aside, so the whole country fits between the search pill and the credit line.
 */
export function planningPadding(viewport: Viewport): ViewPadding {
  const sheet = Math.max(HALF_MIN, Math.round(viewport.height * HALF_SHEET_SHARE));
  return { top: PHONE_PILL, bottom: sheet + PHONE_CREDITS, left: 12, right: 12 };
}

type RoomListener = (before: boolean, after: boolean) => void;

let panelRoom = false;
let roomOverPeek = false;
const roomListeners = new Set<RoomListener>();

/**
 * A panel that looks at the whole country (Statistics, Lines, Trains in view) stands at its half on the phone: the
 * quick entries and the time dock have stepped aside, so the map frames the country as it does over the planner. A
 * line takes the same room over the sheet's peek, where its card rests (`overPeek`); it frames itself, so the country
 * is not fitted again for it.
 */
export function setPanelRoom(on: boolean, overPeek = false): void {
  roomOverPeek = on && overPeek;
  if (on === panelRoom) return;
  const before = panelRoom;
  panelRoom = on;
  if (roomOverPeek) return;
  for (const listener of roomListeners) listener(before, on);
}

export function watchPanelRoom(listener: RoomListener): () => void {
  roomListeners.add(listener);
  return () => roomListeners.delete(listener);
}

/** The height the map keeps for the country between the top and the bottom of `padding`. */
export function countryRoom(padding: ViewPadding, viewport: Viewport): number {
  return viewport.height - padding.top - padding.bottom;
}

/**
 * The padding a view of the whole country may be fitted into. Where the shell leaves less than 200 px of height (a
 * card at its half on a short phone), the country does not fit at any zoom the map has: asked for it, the map lands
 * on its smallest zoom far south of the country. The room is then taken from under the sheet instead, so the country
 * stays where a reader looks for it.
 */
export function countryPadding(padding: ViewPadding, viewport: Viewport): ViewPadding {
  if (countryRoom(padding, viewport) >= COUNTRY_MIN) return padding;
  return { ...padding, bottom: Math.max(0, viewport.height - padding.top - COUNTRY_MIN) };
}

/**
 * The room a tilted fit takes on the phone. Seen at the relief's tilt the country is wider than it is deep, so it fills
 * the width and would run under the column of map buttons at the right edge; a flat view is bound by its height and
 * keeps its room as it is.
 */
export function besideMapButtons(room: ViewPadding): ViewPadding {
  return { ...room, right: Math.max(room.right, MAP_BUTTON + 2 * EDGE) };
}

/** The phone's room over a resting sheet while the dock and the quick entries have stepped aside for the reach. */
export function reachPadding(): ViewPadding {
  const sheet = measuredSheetPeek ?? DEFAULT_SHEET_HEIGHT;
  return {
    top: PHONE_PILL,
    bottom: sheet + PHONE_CREDITS,
    left: EDGE,
    right: MAP_BUTTON + 2 * EDGE,
  };
}

/**
 * The room the shell leaves for the map. On the phone: under the search pill and the quick entries, and above the
 * sheet at the height it rests at (its half at most) with the time dock and the credit line over it. `_withCard` is
 * kept for the callers: the phone sheet and the desktop panel are always there, so it changes nothing.
 */
export function viewPadding(phone: boolean, _withCard: boolean, viewport?: Viewport): ViewPadding {
  if (phone && panelRoom) {
    if (viewport !== undefined && !roomOverPeek) return planningPadding(viewport);
    const sheet = measuredSheetPeek ?? DEFAULT_SHEET_HEIGHT;
    return { top: PHONE_PILL, bottom: sheet + PHONE_CREDITS, left: 12, right: 12 };
  }
  if (phone) {
    const sheet = measuredSheetPeek ?? DEFAULT_SHEET_HEIGHT;
    const dock = viewport === undefined || viewport.dock !== undefined ? viewport?.dock : grownDock;
    return aboveDock(
      {
        top: dock == null ? PHONE_TOP : PHONE_PILL,
        bottom: sheet + ABOVE_SHEET,
        left: 12,
        right: 12,
      },
      viewport,
    );
  }
  return aboveDock(desktopPadding(viewport), viewport);
}

/**
 * The padding a fit asks for so the bounds land in `room`. MapLibre adds the map's own padding to the one a fit is
 * given, so the room it already keeps clear is taken out; a side where the map's padding reaches past the room goes
 * negative, which narrows the map's padding back to the room for that fit.
 */
export function fitPaddingWithin(room: ViewPadding, own: Partial<ViewPadding>): ViewPadding {
  return {
    top: room.top - (own.top ?? 0),
    bottom: room.bottom - (own.bottom ?? 0),
    left: room.left - (own.left ?? 0),
    right: room.right - (own.right ?? 0),
  };
}

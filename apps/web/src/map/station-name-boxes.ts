import type { ScreenBox } from "./badge-stack.ts";

/** The main station name's text size (`stations-1-name-close`: 11 px at zoom 8 to 14 px at 12 and on). */
export function mainNamePx(zoom: number): number {
  return Math.min(14, Math.max(11, 11 + ((zoom - 8) * 3) / 4));
}

/** Ems from the station's point to its name (`text-radial-offset` of the main names). */
const RADIAL_EMS = 0.75;
/** Longest line before the name wraps, ems (`text-max-width`). */
const LINE_EMS = 9;
const LINE_HEIGHT = 1.2;
/** The station's ring and the halo around the letters, pixels. */
const RING_PX = 9;
const HALO_PX = 2;

export interface PlacedName {
  readonly x: number;
  readonly y: number;
  readonly name: string;
}

/**
 * The boxes on screen a main station's ring and name take, so no badge covers them. The name stands to the right of the
 * ring, its first choice of place; `measure` gives the width of a text at a size in pixels.
 */
export function stationNameBoxes(
  names: readonly PlacedName[],
  zoom: number,
  measure: (text: string, px: number) => number,
): ScreenBox[] {
  const px = mainNamePx(zoom);
  return names.map(({ x, y, name }) => {
    const width = measure(name, px);
    const lines = Math.max(1, Math.ceil(width / (LINE_EMS * px)));
    const half = (lines * LINE_HEIGHT * px) / 2 + HALO_PX;
    return {
      left: x - RING_PX,
      right: x + RADIAL_EMS * px + Math.min(width, LINE_EMS * px) + HALO_PX,
      top: Math.min(y - RING_PX, y - half),
      bottom: Math.max(y + RING_PX, y + half),
    };
  });
}

let context: CanvasRenderingContext2D | null | undefined;

/** The width of a main station's name in the map's bold face (Noto Sans Bold, or the system's bold sans before it loads). */
export function measureNameText(text: string, px: number): number {
  if (context === undefined)
    context =
      typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!context) return text.length * 0.6 * px;
  context.font = `700 ${px}px "Noto Sans", system-ui, sans-serif`;
  return context.measureText(text).width;
}

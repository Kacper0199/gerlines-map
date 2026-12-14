import { colourDistance, type Picture, type Rgb } from "./pixels.ts";

/** The arrow of a train as the atlas draws it, around its anchor, in the 64 units of an atlas cell, tip first. */
const ARROW: readonly (readonly [number, number])[] = [
  [0, -27],
  [23, 26],
  [0, 14],
  [-23, 26],
];
const ATLAS_CELL = 64;
/** The shares of its own size a mark is drawn at on a tilted map, from far to near. */
const SHARES = [0.8, 0.9, 1, 1.1, 1.25];
/** After the coarse search the size share and the angle are refined twice, by these steps around the best so far. */
const REFINEMENTS: readonly (readonly [number, number])[] = [
  [0.025, 0.5],
  [0.01, 0.125],
];

interface Mask {
  readonly side: number;
  readonly count: number;
  readonly bits: Uint8Array;
}

/** The pixels within `reach` of a place whose colour is the mark's. */
function maskAround(
  picture: Picture,
  centre: { x: number; y: number },
  reach: number,
  colour: Rgb,
  tolerance: number,
): Mask {
  const side = 2 * reach + 1;
  const bits = new Uint8Array(side * side);
  let count = 0;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const far = colourDistance(picture, centre.x - reach + x, centre.y - reach + y, colour);
      if (far >= tolerance) continue;
      bits[y * side + x] = 1;
      count += 1;
    }
  }
  return { side, count, bits };
}

function insideShape(shape: readonly (readonly [number, number])[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = shape.length - 1; i < shape.length; j = i++) {
    const [xi, yi] = shape[i] as readonly [number, number];
    const [xj, yj] = shape[j] as readonly [number, number];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The share of the mask and the arrow turned by `theta` that they have in common (intersection over union). */
function overlap(
  mask: Mask,
  anchor: { x: number; y: number },
  theta: number,
  unit: number,
): number {
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const shape = ARROW.map(
    ([x, y]) =>
      [anchor.x + unit * (x * cos - y * sin), anchor.y + unit * (x * sin + y * cos)] as const,
  );
  let both = 0;
  let either = mask.count;
  for (let y = 0; y < mask.side; y++) {
    for (let x = 0; x < mask.side; x++) {
      if (!insideShape(shape, x, y)) continue;
      if (mask.bits[y * mask.side + x]) both += 1;
      else either += 1;
    }
  }
  return both / either;
}

export interface ArrowFit {
  /** Where the arrow's tip points on screen, degrees clockwise from up. */
  readonly heading: number;
  /** How well the arrow's shape covers the pixels found, 0 to 1. */
  readonly fit: number;
}

/**
 * Finds which way the arrow drawn at a place points: the pixels in its colour are matched with the arrow's shape at
 * every fifth degree and a few size shares, then the best pair is refined to an eighth of a degree and a hundredth of the size. `sizePx` is the arrow's own
 * size in the picture's pixels; null where too few pixels have the colour.
 */
export function readArrow(
  picture: Picture,
  place: { x: number; y: number },
  sizePx: number,
  colour: Rgb,
): ArrowFit | null {
  const reach = Math.ceil(sizePx * 0.95);
  const centre = { x: Math.round(place.x), y: Math.round(place.y) };
  const mask = maskAround(picture, centre, reach, colour, 70);
  if (mask.count < 60) return null;
  const anchor = { x: place.x - centre.x + reach, y: place.y - centre.y + reach };
  const bestOf = (poses: readonly Pose[], start: Fit): Fit =>
    poses.reduce<Fit>((best, pose) => {
      const theta = (pose.degrees * Math.PI) / 180;
      const fit = overlap(mask, anchor, theta, (sizePx * pose.share) / ATLAS_CELL);
      return fit > best.fit ? { ...pose, fit } : best;
    }, start);
  const everywhere = SHARES.flatMap((share) =>
    Array.from({ length: 72 }, (_, turn) => ({ degrees: 5 * turn, share })),
  );
  let best = bestOf(everywhere, { fit: -1, degrees: 0, share: 1 });
  for (const [shareStep, degreeStep] of REFINEMENTS) {
    best = bestOf(posesAround(best, shareStep, degreeStep), best);
  }
  return { heading: ((best.degrees % 360) + 360) % 360, fit: best.fit };
}

interface Pose {
  readonly degrees: number;
  readonly share: number;
}

interface Fit extends Pose {
  readonly fit: number;
}

/** Five size shares and twenty-one angles around a pose, by the steps given. */
function posesAround(pose: Pose, shareStep: number, degreeStep: number): Pose[] {
  const poses: Pose[] = [];
  for (let s = -2; s <= 2; s++) {
    for (let d = -10; d <= 10; d++) {
      poses.push({ degrees: pose.degrees + d * degreeStep, share: pose.share + s * shareStep });
    }
  }
  return poses;
}

/** The width and height of what is drawn in a colour within `reach` of a place, in the picture's pixels. */
export function colourBox(
  picture: Picture,
  place: { x: number; y: number },
  reach: number,
  colour: Rgb,
): { width: number; height: number } {
  const centre = { x: Math.round(place.x), y: Math.round(place.y) };
  const mask = maskAround(picture, centre, reach, colour, 90);
  let left = mask.side;
  let right = -1;
  let top = mask.side;
  let bottom = -1;
  for (let y = 0; y < mask.side; y++) {
    for (let x = 0; x < mask.side; x++) {
      if (!mask.bits[y * mask.side + x]) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return { width: Math.max(0, right - left + 1), height: Math.max(0, bottom - top + 1) };
}

/** The side of the largest solid square that ends at a pixel, given the pixels before it. */
function squareEndingAt(runs: Uint16Array, width: number, x: number, y: number): number {
  if (x === 0 || y === 0) return 1;
  const left = runs[y * width + x - 1] as number;
  const up = runs[(y - 1) * width + x] as number;
  const corner = runs[(y - 1) * width + x - 1] as number;
  return 1 + Math.min(left, up, corner);
}

/** Whether the picture holds a solid square of `side` pixels in a colour: a line thinner than that never does. */
export function hasSolidBlock(picture: Picture, colour: Rgb, side: number): boolean {
  const runs = new Uint16Array(picture.width * picture.height);
  for (let y = 0; y < picture.height; y++) {
    for (let x = 0; x < picture.width; x++) {
      if (colourDistance(picture, x, y, colour) >= 60) continue;
      const run = squareEndingAt(runs, picture.width, x, y);
      runs[y * picture.width + x] = run;
      if (run >= side) return true;
    }
  }
  return false;
}

/** The smallest angle between two headings, in degrees. */
export function headingGap(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

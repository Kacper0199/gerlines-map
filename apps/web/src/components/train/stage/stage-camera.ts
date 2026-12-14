const RADIANS = Math.PI / 180;

const FOV_DEG = 24;
const PITCH_DEG = 11;
const HALF_WIDTH_M = 1.9;
const BOTTOM_M = -0.6;
const TOP_M = 4.5;
const NEAR_M = 1;
const FARTHEST_M = 2000;
/** Room around the train, as a share of the picture. */
const MARGIN = 1.1;

type Vector = readonly [number, number, number];

export interface StageView {
  /** Column-major clip from world: the train's middle at the origin, x towards its nose, z up from the rail. */
  readonly clip: Float32Array;
  readonly eye: Vector;
}

const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

interface Bounds {
  readonly left: number;
  readonly right: number;
  readonly low: number;
  readonly high: number;
}

/** The train's box as seen from `distance`, as tangents off the line of sight; null with the eye inside it. */
function boundsFrom(corners: readonly Vector[], distance: number): Bounds | null {
  let left = Infinity;
  let right = -Infinity;
  let low = Infinity;
  let high = -Infinity;
  for (const [across, up, towards] of corners) {
    const depth = distance - towards;
    if (depth < NEAR_M) return null;
    left = Math.min(left, across / depth);
    right = Math.max(right, across / depth);
    low = Math.min(low, up / depth);
    high = Math.max(high, up / depth);
  }
  return { left, right, low, high };
}

/**
 * The camera of the stage, `turnDeg` round from straight ahead of the nose. It stands at the nearest place from which
 * the train's box fits the picture and shifts the picture to the middle of the box, so a turning train fills it at
 * every angle.
 */
export function stageView(turnDeg: number, lengthM: number, aspect: number): StageView {
  const turn = turnDeg * RADIANS;
  const pitch = PITCH_DEG * RADIANS;
  const back: Vector = [
    Math.cos(turn) * Math.cos(pitch),
    Math.sin(turn) * Math.cos(pitch),
    Math.sin(pitch),
  ];
  const right: Vector = [-Math.sin(turn), Math.cos(turn), 0];
  const up: Vector = [
    -Math.cos(turn) * Math.sin(pitch),
    -Math.sin(turn) * Math.sin(pitch),
    Math.cos(pitch),
  ];
  const tall = Math.tan((FOV_DEG / 2) * RADIANS);
  const wide = tall * aspect;
  const corners = [-lengthM / 2, lengthM / 2].flatMap((x) =>
    [-HALF_WIDTH_M, HALF_WIDTH_M].flatMap((y) =>
      [BOTTOM_M, TOP_M].map((z): Vector => {
        const at: Vector = [x, y, z];
        return [dot(at, right), dot(at, up), dot(at, back)];
      }),
    ),
  );
  const fits = (distance: number) => {
    const seen = boundsFrom(corners, distance);
    if (seen === null) return false;
    const across = ((seen.right - seen.left) / (2 * wide)) * MARGIN;
    return across <= 1 && ((seen.high - seen.low) / (2 * tall)) * MARGIN <= 1;
  };
  let inside = 0;
  let distance = FARTHEST_M;
  for (let step = 0; step < 30; step += 1) {
    const middle = (inside + distance) / 2;
    if (fits(middle)) distance = middle;
    else inside = middle;
  }
  const seen = boundsFrom(corners, distance) as Bounds;
  const aside = (seen.left + seen.right) / 2 / wide;
  const above = (seen.low + seen.high) / 2 / tall;
  const eye: Vector = [back[0] * distance, back[1] * distance, back[2] * distance];
  const far = distance + lengthM + 200;
  const depth = -(far + NEAR_M) / (far - NEAR_M);
  const shift = (-2 * far * NEAR_M) / (far - NEAR_M);
  const column = (axis: 0 | 1 | 2) => [
    right[axis] / wide + aside * back[axis],
    up[axis] / tall + above * back[axis],
    back[axis] * depth,
    -back[axis],
  ];
  return {
    clip: Float32Array.from([
      ...column(0),
      ...column(1),
      ...column(2),
      -aside * distance,
      -above * distance,
      -distance * depth + shift,
      distance,
    ]),
    eye,
  };
}

/** An angle as 0 to 359 whole degrees, for the slider that names the turn. */
export function wholeTurn(deg: number): number {
  return ((Math.round(deg) % 360) + 360) % 360;
}

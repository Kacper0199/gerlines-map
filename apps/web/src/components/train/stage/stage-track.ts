type Triple = readonly [number, number, number];

/** Floats per vertex of a solid: position, normal and colour. */
export const SOLID_STRIDE = 9;

const GAUGE_HALF_M = 0.7525;
const RAIL_HALF_M = 0.045;
const RAIL_DEPTH_M = 0.17;
const SLEEPER_STEP_M = 0.63;
const SLEEPER_HALF_LENGTH_M = 1.3;
const SLEEPER_HALF_WIDTH_M = 0.13;
const SLEEPER_TOP_M = -RAIL_DEPTH_M;
const BED_TOP_M = SLEEPER_TOP_M - 0.05;
export const GROUND_M = BED_TOP_M - 0.45;
const BED_HALF_TOP_M = 1.75;
const BED_HALF_FOOT_M = 2.55;

export interface TrackColours {
  readonly bed: Triple;
  readonly sleeper: Triple;
  readonly rail: Triple;
}

function quad(out: number[], corners: readonly Triple[], normal: Triple, colour: Triple): void {
  for (const index of [0, 1, 2, 0, 2, 3]) {
    out.push(...(corners[index] as Triple), ...normal, ...colour);
  }
}

/** A bar along the track or across it: its top, its two sides and its two ends; nobody sees it from below. */
function bar(out: number[], low: Triple, high: Triple, colour: Triple): void {
  const [x0, y0, z0] = low;
  const [x1, y1, z1] = high;
  const faces: readonly (readonly [Triple, readonly Triple[]])[] = [
    [
      [0, 0, 1],
      [
        [x0, y0, z1],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z1],
      ],
    ],
    ...([y0, y1] as const).map((y, side): [Triple, Triple[]] => [
      [0, side === 0 ? -1 : 1, 0],
      [
        [x0, y, z0],
        [x1, y, z0],
        [x1, y, z1],
        [x0, y, z1],
      ],
    ]),
    ...([x0, x1] as const).map((x, end): [Triple, Triple[]] => [
      [end === 0 ? -1 : 1, 0, 0],
      [
        [x, y0, z0],
        [x, y1, z0],
        [x, y1, z1],
        [x, y0, z1],
      ],
    ]),
  ];
  for (const [normal, corners] of faces) quad(out, corners, normal, colour);
}

/** A straight standard gauge track along x, the top of its rails at z 0, from `-halfM` to `halfM`. */
export function trackGeometry(halfM: number, { bed, sleeper, rail }: TrackColours): Float32Array {
  const out: number[] = [];
  quad(
    out,
    [
      [-halfM, -BED_HALF_TOP_M, BED_TOP_M],
      [halfM, -BED_HALF_TOP_M, BED_TOP_M],
      [halfM, BED_HALF_TOP_M, BED_TOP_M],
      [-halfM, BED_HALF_TOP_M, BED_TOP_M],
    ],
    [0, 0, 1],
    bed,
  );
  for (const side of [-1, 1]) {
    quad(
      out,
      [
        [-halfM, side * BED_HALF_TOP_M, BED_TOP_M],
        [halfM, side * BED_HALF_TOP_M, BED_TOP_M],
        [halfM, side * BED_HALF_FOOT_M, GROUND_M],
        [-halfM, side * BED_HALF_FOOT_M, GROUND_M],
      ],
      [0, side * 0.5, 0.87],
      bed,
    );
    const middle = side * GAUGE_HALF_M;
    bar(out, [-halfM, middle - RAIL_HALF_M, SLEEPER_TOP_M], [halfM, middle + RAIL_HALF_M, 0], rail);
  }
  const sleepers = Math.floor(halfM / SLEEPER_STEP_M);
  for (let index = -sleepers; index <= sleepers; index += 1) {
    const x = index * SLEEPER_STEP_M;
    bar(
      out,
      [x - SLEEPER_HALF_WIDTH_M, -SLEEPER_HALF_LENGTH_M, BED_TOP_M],
      [x + SLEEPER_HALF_WIDTH_M, SLEEPER_HALF_LENGTH_M, SLEEPER_TOP_M],
      sleeper,
    );
  }
  return Float32Array.from(out);
}

import type { Page } from "@playwright/test";
import type { SteppedPicture, SteppingProbe } from "../../src/map/stepped-frames.ts";

type SteppedWindow = { gerlinesStep?: SteppingProbe };

export interface Picture {
  readonly time: number;
  readonly lng: number;
  readonly lat: number;
  readonly elevation: number;
  readonly clamped: boolean;
}

const METRES_PER_DEGREE = 111_195;
/**
 * Two frames of a 60 Hz screen. A browser that draws WebGL in software (the headless shell, the CI runner without a
 * GPU) shows a picture every 66 to 133 ms. The fallback makes each frame when the worker handles its tick, and that
 * frame waits for the next picture, so there a picture may show the train up to one picture late or early: two
 * pictures in a row show the same place and the next shows two steps (measured with the headless shell at 1440x900:
 * a picture every 83 ms, nine pictures in ten within 67 to 100 ms of their time). On a GPU the pictures come every
 * 16 ms.
 */
const SCREEN_PACE_MS = 2 * (1000 / 60);
/**
 * The pace is judged when the browser draws at least eight pictures a second. The CI runner (two cores, SwiftShader)
 * drew one every 317 to 400 ms with gaps of 1.2 s; the worker then answers one tick a picture, so its positions come
 * a picture of travel apart and each picture shows none, one, two or three of them: the train looks still and then
 * leaps on the runner's own beat, a picture late or early by a third of a second, which says nothing of the app.
 */
const JUDGED_INTERVAL_MS = 1000 / 8;
const AROUND = 4;

export interface PaceReading {
  readonly pictures: number;
  /** The mean time between two pictures, ms. */
  readonly interval: number;
  /** Metres a second along the line from the first picture to the last. */
  readonly speed: number;
  /** The pictures (from 1) that show the train further back than the picture before, with how far, metres. */
  readonly backwards: readonly { readonly picture: number; readonly metres: number }[];
  /** Whether the browser drew enough pictures to judge the pace; `why` says what was or was not judged. */
  readonly judged: boolean;
  readonly why: string;
  /** Nine pictures in ten show the train within this many ms of where it is at their time. */
  readonly offBeat: number;
  /** The picture furthest off its beat, ms: stepped frames, all made on one beat, are judged by it. */
  readonly worst: number;
  readonly bound: number;
}

/** Metres along the line from the first to the last picture, for each picture. */
export function along(rows: readonly Picture[]): number[] {
  const first = rows[0] as Picture;
  const last = rows[rows.length - 1] as Picture;
  const east = METRES_PER_DEGREE * Math.cos((first.lat * Math.PI) / 180);
  const dx = (last.lng - first.lng) * east;
  const dy = (last.lat - first.lat) * METRES_PER_DEGREE;
  const length = Math.hypot(dx, dy) || 1;
  return rows.map(
    (row) =>
      ((row.lng - first.lng) * east * dx + (row.lat - first.lat) * METRES_PER_DEGREE * dy) / length,
  );
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1] ?? Number.NaN;
}

/** The speed between the first and the last picture, metres a second. */
export function speedOf(rows: readonly Picture[]): number {
  const metres = along(rows);
  const seconds = ((rows[rows.length - 1] as Picture).time - (rows[0] as Picture).time) / 1000;
  return (metres[metres.length - 1] as number) / seconds;
}

/**
 * Reads how a followed train moves from picture to picture. Each picture should show the train where it is at the
 * picture's time: the distance it moved since the picture before, at the pace of the pictures around it, should take
 * as long as the time between the two pictures. A picture that shows it standing or leaping is off that beat.
 */
export function readPace(rows: readonly Picture[]): PaceReading {
  const metres = along(rows);
  const span = (rows[rows.length - 1] as Picture).time - (rows[0] as Picture).time;
  const interval = span / Math.max(1, rows.length - 1);
  const intervals = rows.slice(1).map((row, index) => row.time - (rows[index] as Picture).time);
  const usual = median(intervals);
  const backwards: { picture: number; metres: number }[] = [];
  const offBeats: number[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const step = (metres[i] as number) - (metres[i - 1] as number);
    if (step < -0.01) backwards.push({ picture: i, metres: -step });
    const from = Math.max(0, i - AROUND);
    const to = Math.min(rows.length - 1, i + AROUND - 1);
    const pace =
      ((metres[to] as number) - (metres[from] as number)) /
      ((rows[to] as Picture).time - (rows[from] as Picture).time);
    if (pace > 0) offBeats.push(Math.abs(step / pace - (intervals[i - 1] as number)));
  }
  const sorted = offBeats.sort((a, b) => a - b);
  const offBeat = sorted[Math.floor(sorted.length * 0.9)] ?? Number.NaN;
  const worst = sorted[sorted.length - 1] ?? Number.NaN;
  const drawnInStep = usual <= SCREEN_PACE_MS + 0.01;
  const bound = Math.max(6, (drawnInStep ? 0.6 : 1.6) * usual);
  const judged = interval <= JUDGED_INTERVAL_MS;
  const why = !judged
    ? `the browser drew a picture every ${interval.toFixed(0)} ms, too few to judge the pace (at least eight a second)`
    : drawnInStep
      ? `nine pictures in ten show the train within six tenths of a frame (${usual.toFixed(1)} ms) of where it is at their time`
      : `the browser draws a picture every ${usual.toFixed(1)} ms, so nine pictures in ten show the train within one picture and six tenths of where it is at their time`;
  return {
    pictures: rows.length,
    interval,
    speed: speedOf(rows),
    backwards,
    judged,
    why,
    offBeat,
    worst,
    bound,
  };
}

/**
 * The time a stepped frame moves the map's motion clock on by: a frame of a 30 Hz display. A picture that shows the
 * train standing is then 33 ms off its beat against a bound of 20 ms, as sure a catch as at 60 Hz, and the map draws
 * half the pictures: a renderer without a GPU spends about a third of a second on each.
 */
export const STEP_MS = 1000 / 30;
const STEPS_PER_CALL = 30;

/** Whether the build carries the stepping hook (`GERLINES_E2E_HOOKS=on`, as `pnpm e2e` and the CI build set it). */
export function hasStepping(page: Page): Promise<boolean> {
  return page.evaluate(() => typeof (window as SteppedWindow).gerlinesStep?.frames === "function");
}

/**
 * Steps the map's motion `count` frames of `ms` each and returns what every frame handed the renderer. The page draws
 * nothing on the display's own beat meanwhile, so every run of the same steps draws the same frames, however slow the
 * renderer is.
 */
export async function steppedFrames(
  page: Page,
  count: number,
  ms = STEP_MS,
): Promise<SteppedPicture[]> {
  const rows: SteppedPicture[] = [];
  for (let done = 0; done < count; done += STEPS_PER_CALL) {
    const batch = Math.min(STEPS_PER_CALL, count - done);
    rows.push(
      ...(await page.evaluate(
        ([frames, frameMs]) =>
          (window as SteppedWindow).gerlinesStep?.frames(frames as number, frameMs as number) ?? [],
        [batch, ms],
      )),
    );
  }
  return rows;
}

/** Lets the map's motion run on the display's beat again. */
export async function releaseSteps(page: Page): Promise<void> {
  await page.evaluate(() => (window as SteppedWindow).gerlinesStep?.release());
}

/** The camera of each stepped frame as a picture. */
export function cameraPictures(rows: readonly SteppedPicture[]): Picture[] {
  return rows.map(({ time, lng, lat, elevation, clamped }) => ({
    time,
    lng,
    lat,
    elevation,
    clamped,
  }));
}

/** The followed train as each stepped frame drew it, for the frames that drew it. */
export function trainPictures(rows: readonly SteppedPicture[]): Picture[] {
  return rows.flatMap(({ time, train, elevation, clamped }) =>
    train ? [{ time, lng: train.lon, lat: train.lat, elevation, clamped }] : [],
  );
}

/**
 * Waits until the page has drawn `frames` animation frames and `ms` of its own time has passed. A check the app makes
 * in its frame loop after a dwell of `ms` has then had its chance, so what it has not done by then it does not do;
 * and a pointer that stood still that long lets go without speed. A slow page waits longer by itself.
 */
export function framesPass(page: Page, frames: number, ms = 0): Promise<void> {
  return page.evaluate(
    ([count, wait]) =>
      new Promise<void>((done) => {
        const start = performance.now();
        let seen = 0;
        const next = () => {
          seen += 1;
          if (seen >= count && performance.now() - start >= wait) done();
          else requestAnimationFrame(next);
        };
        requestAnimationFrame(next);
      }),
    [frames, ms] as const,
  );
}

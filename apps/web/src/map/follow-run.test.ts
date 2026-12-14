import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { FOLLOW_MAX_ZOOM, FOLLOW_MIN_ZOOM } from "./camera-constants.ts";
import { type ChasePose, shortestTurn } from "./chase-rig.ts";
import { FollowController, type FollowSelected, type FollowView } from "./follow-controller.ts";
import {
  type FrameView,
  freeRect,
  projectGround,
  type ScreenRect,
  safeFrame,
} from "./follow-framing.ts";
import type { ViewPadding } from "./view-padding.ts";

/** Each property follows the train for 130 s of frames, some dozens of times: seconds on a busy machine. */
const PROPERTY_TIMEOUT_MS = 90_000;
/** The seeds the properties run with; `CAMERA_SEED=<n>` runs them with another one, to look further. */
const SEEDS: readonly number[] = process.env.CAMERA_SEED
  ? [Number(process.env.CAMERA_SEED)]
  : [88, 1207];
const SEED = SEEDS[0] as number;
const METRES_PER_DEGREE = 111_195;
const ORIGIN = { lon: 9.5, lat: 51 };
const EAST_M = METRES_PER_DEGREE * Math.cos((ORIGIN.lat * Math.PI) / 180);

const STRAIGHT_M = 2000;
const CURVE_RADIUS_M = 300;
const CURVE_M = (CURVE_RADIUS_M * Math.PI) / 2;

/** A track of 2 km east, a left curve of 300 m radius through 90 degrees, and on north; metres from its start. */
function trackAt(s: number): { x: number; y: number; heading: number } {
  if (s <= STRAIGHT_M) return { x: s, y: 0, heading: 90 };
  if (s <= STRAIGHT_M + CURVE_M) {
    const angle = (s - STRAIGHT_M) / CURVE_RADIUS_M;
    return {
      x: STRAIGHT_M + CURVE_RADIUS_M * Math.sin(angle),
      y: CURVE_RADIUS_M * (1 - Math.cos(angle)),
      heading: 90 - (angle * 180) / Math.PI,
    };
  }
  return {
    x: STRAIGHT_M + CURVE_RADIUS_M,
    y: CURVE_RADIUS_M + (s - STRAIGHT_M - CURVE_M),
    heading: 0,
  };
}

function place(point: { x: number; y: number }): { lon: number; lat: number } {
  return { lon: ORIGIN.lon + point.x / EAST_M, lat: ORIGIN.lat + point.y / METRES_PER_DEGREE };
}

function metres(from: { lon: number; lat: number }, to: { lon: number; lat: number }) {
  return { east: (to.lon - from.lon) * EAST_M, north: (to.lat - from.lat) * METRES_PER_DEGREE };
}

type Phase = "run" | "stop" | "reversed" | "teleported";

/**
 * The journey of the test train in seconds: it runs east and through the curve, stands for 10 s, reverses (the head
 * is now what was the tail, 170 m back, and it runs the other way) and is then put 2 km further on (a correction no
 * camera should glide over).
 */
function trainAt(t: number, lengthM: number) {
  const speed = 40;
  let s: number;
  let direction: 1 | -1 = 1;
  let phase: Phase = "run";
  if (t < 60) s = 200 + speed * t;
  else if (t < 70) {
    s = 200 + speed * 60;
    phase = "stop";
  } else if (t < 100) {
    direction = -1;
    s = 200 + speed * 60 - 170 - speed * (t - 70);
    phase = "reversed";
  } else {
    direction = -1;
    s = 200 + speed * 60 - 170 - speed * 30 + 2000 - speed * (t - 100);
    phase = "teleported";
  }
  const at = trackAt(s);
  const selected: FollowSelected = {
    ...place(at),
    vertex: 0,
    legKey: "1/1",
    bearing: direction === 1 ? at.heading : at.heading + 180,
    lengthM,
    behind: (back) => place(trackAt(s - direction * back)),
  };
  return { selected, phase };
}

interface Sample {
  readonly at: number;
  readonly dt: number;
  readonly pose: ChasePose;
  readonly head: { lon: number; lat: number };
  readonly centre: { lon: number; lat: number };
  readonly phase: Phase;
}

function inside(point: { x: number; y: number }, rect: ScreenRect, slack: number): boolean {
  return (
    point.x >= rect.left - slack &&
    point.x <= rect.right + slack &&
    point.y >= rect.top - slack &&
    point.y <= rect.bottom + slack
  );
}

function headOnScreen(sample: Sample, viewport: { width: number; height: number }) {
  const view: FrameView = {
    ...viewport,
    padding: sample.pose.padding,
    pitch: sample.pose.pitch,
    zoom: sample.pose.zoom,
    lat: sample.pose.lat,
  };
  const away = metres({ lon: sample.pose.lng, lat: sample.pose.lat }, sample.head);
  const bearing = (sample.pose.bearing * Math.PI) / 180;
  const right = away.east * Math.cos(bearing) - away.north * Math.sin(bearing);
  const ahead = away.east * Math.sin(bearing) + away.north * Math.cos(bearing);
  return { view, point: projectGround(view, right, ahead) };
}

interface RunOptions {
  readonly viewport: { width: number; height: number };
  readonly padding: ViewPadding;
  readonly lengthM: number;
  readonly frameTimes: readonly number[];
  readonly steer?: (controller: FollowController, t: number, step: number) => void;
  readonly view?: FollowView;
  /** What the map hands the camera in a frame: the train as it is, without its track, or no train at all. */
  readonly seen?: (t: number) => "whole" | "no track" | "gone";
}

/** Follows the test train for 130 s of frames and returns what the camera did in each. */
function run(options: RunOptions): Sample[] {
  let now = 0;
  let stands: ChasePose = {
    ...{ lng: ORIGIN.lon + 0.004, lat: ORIGIN.lat + 0.002 },
    zoom: 11.5,
    bearing: 0,
    pitch: 55,
    padding: options.padding,
  };
  const controller = new FollowController({
    map: {
      jumpTo: (jump) => {
        const to = jump as {
          center: [number, number];
          zoom: number;
          bearing: number;
          pitch: number;
          padding: ViewPadding;
        };
        stands = {
          lng: to.center[0],
          lat: to.center[1],
          zoom: to.zoom,
          bearing: to.bearing,
          pitch: to.pitch,
          padding: to.padding,
        };
      },
      easeTo: vi.fn(),
      setPadding: vi.fn(),
      cameraForBounds: () => null,
      isMoving: () => false,
      pose: () => stands,
    },
    padding: () => options.padding,
    followPitch: () => 60,
    viewport: () => options.viewport,
    maxZoom: 17,
    liftZoomLimit: vi.fn(),
    flightMs: (ms) => ms,
    endGesture: vi.fn(),
    onFollowEnd: vi.fn(),
    now: () => now,
  });
  controller.setFollowing(true, null, options.view ? { view: options.view } : {});
  const samples: Sample[] = [];
  let step = 0;
  while (now < 130_000) {
    const dt = options.frameTimes[step % options.frameTimes.length] as number;
    now += dt;
    const t = now / 1000;
    options.steer?.(controller, t, step);
    const { selected, phase } = trainAt(t, options.lengthM);
    let centre = { lon: selected.lon, lat: selected.lat };
    const behind = selected.behind as NonNullable<FollowSelected["behind"]>;
    const seen = options.seen?.(t) ?? "whole";
    const { behind: _track, ...bare } = selected;
    const whole: FollowSelected = {
      ...selected,
      behind: (back) => {
        centre = behind(back);
        return centre;
      },
    };
    controller.frame(seen === "gone" ? null : seen === "no track" ? bare : whole, undefined, false);
    samples.push({ at: t, dt: dt / 1000, pose: stands, head: selected, centre, phase });
    step += 1;
  }
  return samples;
}

const DESKTOP = {
  viewport: { width: 1440, height: 900 },
  padding: { top: 24, bottom: 104, left: 424, right: 68 },
};
const PHONE = {
  viewport: { width: 390, height: 844 },
  padding: { top: 132, bottom: 384, left: 12, right: 12 },
};
/** A short phone with the sheet at half: 336 by 244 px of map are free. */
const SHORT_PHONE = {
  viewport: { width: 360, height: 640 },
  padding: { top: 116, bottom: 280, left: 12, right: 12 },
};

/** Seconds after which the camera has settled: from the start, after the reversal it glides over, after the cut. */
function settled(sample: Sample): boolean {
  if (sample.at < 8) return false;
  if (sample.phase === "reversed") return sample.at > 70 + 7;
  return true;
}

function finite(pose: ChasePose): boolean {
  return [pose.lng, pose.lat, pose.zoom, pose.bearing, pose.pitch].every(Number.isFinite);
}

const frameTimesArbitrary = fc.array(fc.integer({ min: 4, max: 250 }), {
  minLength: 3,
  maxLength: 40,
});

describe("Follow over a whole journey", () => {
  it.each(SEEDS)(
    "keeps the head inside the safe frame once it has settled, in every view, on the desktop and two phones (seed %i)",
    (seed) => {
      fc.assert(
        fc.property(
          frameTimesArbitrary,
          fc.constantFrom(DESKTOP, PHONE, SHORT_PHONE),
          fc.constantFrom(25, 100, 200, 400, 740),
          fc.constantFrom<FollowView>("behind", "around", "north"),
          (frameTimes, screen, lengthM, view) => {
            const samples = run({ ...screen, lengthM, frameTimes, view });
            for (const sample of samples) {
              if (!settled(sample)) continue;
              const { view, point } = headOnScreen(sample, screen.viewport);
              expect(inside(point, safeFrame(view), 1.5), `t=${sample.at}`).toBe(true);
            }
          },
        ),
        { seed, numRuns: 40 },
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it.each(SEEDS)(
    "holds still while the train is not drawn, goes on without its track, and frames it again after (seed %i)",
    (seed) => {
      fc.assert(
        fc.property(
          frameTimesArbitrary,
          fc.constantFrom(DESKTOP, PHONE, SHORT_PHONE),
          fc.constantFrom(25, 200, 740),
          fc.constantFrom<FollowView>("behind", "around", "north"),
          fc.integer({ min: 10, max: 40 }),
          fc.integer({ min: 1, max: 9 }),
          (frameTimes, screen, lengthM, view, from, lasts) => {
            const gone = (t: number) => t >= from && t < from + lasts;
            const bare = (t: number) => t >= 45 && t < 55;
            const samples = run({
              ...screen,
              lengthM,
              frameTimes,
              view,
              seen: (t) => (gone(t) ? "gone" : bare(t) ? "no track" : "whole"),
            });
            samples.forEach((sample, index) => {
              const before = samples[index - 1];
              const { pose, at } = sample;
              expect(finite(pose), `t=${at}`).toBe(true);
              if (before && gone(at) && gone(before.at)) {
                expect(pose, `t=${at}`).toEqual(before.pose);
              }
              const back = at >= from + lasts + 8 && (at < 45 || at >= 55 + 8);
              if (!(back && settled(sample))) return;
              const { view: frame, point } = headOnScreen(sample, screen.viewport);
              expect(inside(point, safeFrame(frame), 1.5), `t=${at}`).toBe(true);
            });
          },
        ),
        { seed, numRuns: 25 },
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    "keeps a train without its track on the free map area: the camera then centres the head itself",
    () => {
      fc.assert(
        fc.property(
          frameTimesArbitrary,
          fc.constantFrom(DESKTOP, PHONE, SHORT_PHONE),
          fc.constantFrom(100, 400, 740),
          fc.constantFrom<FollowView>("behind", "around", "north"),
          (frameTimes, screen, lengthM, view) => {
            const samples = run({ ...screen, lengthM, frameTimes, view, seen: () => "no track" });
            for (const sample of samples) {
              if (!settled(sample)) continue;
              const { view: frame, point } = headOnScreen(sample, screen.viewport);
              expect(inside(point, safeFrame(frame), 1.5), `t=${sample.at}`).toBe(true);
            }
          },
        ),
        { seed: SEED, numRuns: 20 },
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    "keeps the head in the frame while the view changes and a hand turns it",
    () => {
      const views: FollowView[] = ["around", "north", "behind", "around", "behind", "north"];
      fc.assert(
        fc.property(
          frameTimesArbitrary,
          fc.constantFrom(DESKTOP, PHONE, SHORT_PHONE),
          fc.constantFrom(25, 100, 400, 740),
          (frameTimes, screen, lengthM) => {
            const changes: number[] = [];
            let next = 12;
            let turns = 0;
            const samples = run({
              ...screen,
              lengthM,
              frameTimes,
              steer: (controller, t) => {
                if (t < next) return;
                next += 9;
                turns += 1;
                if (turns % 2 === 0)
                  return void controller.turnBy(turns % 4 === 0 ? 70 : -110, true);
                controller.setView(views[changes.length % views.length] as FollowView);
                changes.push(t);
              },
            });
            const gliding = (at: number) =>
              changes.some((change) => at >= change && at < change + 6);
            for (const sample of samples.filter((entry) => settled(entry) && !gliding(entry.at))) {
              const { view, point } = headOnScreen(sample, screen.viewport);
              expect(inside(point, safeFrame(view), 1.5), `t=${sample.at}`).toBe(true);
            }
            expect(changes.length).toBeGreaterThan(5);
          },
        ),
        { seed: SEED, numRuns: 25 },
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    "circles at 4.5 degrees a second at most, lets a view change never step, and stays inside its limits",
    () => {
      fc.assert(
        fc.property(frameTimesArbitrary, fc.constantFrom(25, 100, 400), (frameTimes, lengthM) => {
          let changed = false;
          const samples = run({
            ...DESKTOP,
            lengthM,
            frameTimes,
            steer: (controller, t) => {
              if (changed || t < 12) return;
              changed = true;
              controller.setView("around");
            },
          });
          for (let i = 1; i < samples.length; i += 1) {
            const before = samples[i - 1] as Sample;
            const { pose, dt, at } = samples[i] as Sample;
            const turned = Math.abs(shortestTurn(before.pose.bearing, pose.bearing));
            const frame = Math.min(0.1, dt);
            expect(turned, `t=${at}`).toBeLessThanOrEqual(90 * frame + 1e-6);
            expect(Math.abs(pose.zoom - before.pose.zoom), `t=${at}`).toBeLessThanOrEqual(
              6 * frame + 1e-9,
            );
            expect(Math.abs(pose.pitch - before.pose.pitch), `t=${at}`).toBeLessThan(40 * frame);
            if (at < 30) continue;
            expect(turned, `t=${at}`).toBeLessThanOrEqual(4.5 * frame * 1.001 + 1e-6);
            expect(pose.pitch).toBeGreaterThanOrEqual(52 - 1e-6);
            expect(pose.pitch).toBeLessThanOrEqual(60 + 1e-6);
            expect(pose.zoom).toBeGreaterThanOrEqual(18.4 - 0.12 - 1e-6);
            expect(pose.zoom).toBeLessThanOrEqual(19.6 + 0.12 + 1e-6);
          }
        }),
        { seed: SEED, numRuns: 25 },
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    "keeps the head inside the free map area while the reader zooms in and out",
    () => {
      fc.assert(
        fc.property(
          frameTimesArbitrary,
          fc.constantFrom(DESKTOP, PHONE, SHORT_PHONE),
          fc.constantFrom(25, 100, 400, 740),
          fc.array(fc.double({ min: -1.5, max: 1.5, noNaN: true }), {
            minLength: 4,
            maxLength: 12,
          }),
          (frameTimes, screen, lengthM, zooms) => {
            let next = 10;
            let used = 0;
            const samples = run({
              ...screen,
              lengthM,
              frameTimes,
              steer: (controller, t) => {
                if (t < next) return;
                next += 4;
                controller.zoomBy(zooms[used % zooms.length] as number);
                used += 1;
              },
            });
            for (const sample of samples) {
              if (!settled(sample)) continue;
              const { view, point } = headOnScreen(sample, screen.viewport);
              expect(inside(point, freeRect(view), 1.5), `t=${sample.at}`).toBe(true);
            }
          },
        ),
        { seed: SEED, numRuns: 25 },
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    "never steps: the camera moves with the train and closes any gap at the pace of its spring",
    () => {
      fc.assert(
        fc.property(frameTimesArbitrary, fc.constantFrom(25, 100, 400), (frameTimes, lengthM) => {
          const samples = run({ ...DESKTOP, lengthM, frameTimes });
          let peak = 0;
          for (let i = 1; i < samples.length; i += 1) {
            const before = samples[i - 1] as Sample;
            const after = samples[i] as Sample;
            const camera = metres(
              { lon: before.pose.lng, lat: before.pose.lat },
              { lon: after.pose.lng, lat: after.pose.lat },
            );
            const target = metres(before.centre, after.centre);
            const gapBefore = metres(before.centre, { lon: before.pose.lng, lat: before.pose.lat });
            const gapAfter = metres(after.centre, { lon: after.pose.lng, lat: after.pose.lat });
            const cut = after.phase === "teleported" && before.phase !== "teleported";
            const late = after.dt >= 0.25;
            const jumped = after.phase === "reversed" && before.phase !== "reversed";
            const moved = Math.hypot(camera.east, camera.north);
            if (jumped && !late) {
              const earlier = samples[i - 2] as Sample;
              const last = metres(
                { lon: earlier.pose.lng, lat: earlier.pose.lat },
                { lon: before.pose.lng, lat: before.pose.lat },
              );
              const pace = Math.hypot(last.east, last.north) / before.dt;
              const gentle = 300 * Math.min(0.1, after.dt) ** 2;
              expect(moved, `reversal at t=${after.at}`).toBeLessThan(
                pace * after.dt + 0.5 + gentle,
              );
            }
            peak = Math.max(peak, Math.hypot(gapBefore.east, gapBefore.north));
            if (cut || jumped || late || before.at < 0.5) {
              peak = Math.hypot(gapAfter.east, gapAfter.north);
              continue;
            }
            const closing = Math.hypot(camera.east - target.east, camera.north - target.north);
            expect(closing, `t=${after.at}`).toBeLessThan(5 * peak * after.dt + 0.01);
          }
        }),
        { seed: SEED, numRuns: 25 },
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    "keeps the bearing speed, the pitch and the zoom inside their limits, and every number finite",
    () => {
      fc.assert(
        fc.property(frameTimesArbitrary, fc.constantFrom(25, 400), (frameTimes, lengthM) => {
          const samples = run({ ...DESKTOP, lengthM, frameTimes });
          for (let i = 1; i < samples.length; i += 1) {
            const before = samples[i - 1] as Sample;
            const { pose, dt, at } = samples[i] as Sample;
            const values = [pose.lng, pose.lat, pose.zoom, pose.bearing, pose.pitch];
            expect(values.every(Number.isFinite), `t=${at}`).toBe(true);
            expect(pose.zoom).toBeGreaterThanOrEqual(FOLLOW_MIN_ZOOM);
            expect(pose.zoom).toBeLessThanOrEqual(FOLLOW_MAX_ZOOM + 1e-9);
            if (at > 3) {
              expect(pose.pitch).toBeGreaterThanOrEqual(30);
              expect(pose.pitch).toBeLessThanOrEqual(60 + 1e-9);
            }
            const turned = Math.abs(shortestTurn(before.pose.bearing, pose.bearing));
            expect(turned, `t=${at}`).toBeLessThanOrEqual(90 * Math.min(0.1, dt) + 1e-6);
          }
        }),
        { seed: SEED, numRuns: 25 },
      );
    },
    PROPERTY_TIMEOUT_MS,
  );
});

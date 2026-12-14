import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ChasePose } from "./chase-rig.ts";
import {
  COVER_SHARE,
  cameraAbove,
  cameraFoot,
  FLOOR_SHARE,
  LOOK_HEIGHT_RATE,
  LookHeight,
  regrounded,
  STAND_BACK_MAX_ZOOM,
  STAND_BACK_SHARE,
  StandBack,
  standBackZoom,
  wantedHeight,
} from "./look-height.ts";
import { metresPerPixel } from "./terrain/elevation.ts";

const FRAME = 1 / 60;
const PADDING = { top: 0, bottom: 0, left: 0, right: 0 };
const VIEW_HEIGHT = 900;
const METRES_PER_DEGREE = 111_195;

function pose(over: Partial<ChasePose> = {}): ChasePose {
  return { lng: 8.2, lat: 48.1, zoom: 18.2, bearing: 0, pitch: 60, padding: PADDING, ...over };
}

/** Where the camera stands for a pose that looks at a point `height` metres up: east, north (metres from the pose) and altitude. */
function cameraOf(at: ChasePose, height: number, from: ChasePose = at): [number, number, number] {
  const distance = 1.5 * VIEW_HEIGHT * metresPerPixel(at.zoom, at.lat);
  const pitch = (at.pitch * Math.PI) / 180;
  const bearing = (at.bearing * Math.PI) / 180;
  const east = (at.lng - from.lng) * METRES_PER_DEGREE * Math.cos((from.lat * Math.PI) / 180);
  const north = (at.lat - from.lat) * METRES_PER_DEGREE;
  return [
    east - distance * Math.sin(pitch) * Math.sin(bearing),
    north - distance * Math.sin(pitch) * Math.cos(bearing),
    height + distance * Math.cos(pitch),
  ];
}

describe("cameraAbove", () => {
  it("is the camera's height over the point it looks at: 110 m at zoom 18.2 and pitch 60 on a 900 px map", () => {
    const above = cameraAbove(pose(), VIEW_HEIGHT);
    expect(above).toBeCloseTo(1.5 * VIEW_HEIGHT * metresPerPixel(18.2, 48.1) * 0.5, 6);
    expect(above).toBeGreaterThan(100);
    expect(above).toBeLessThan(120);
  });

  it("halves with every zoom level and is the whole distance straight down", () => {
    expect(cameraAbove(pose({ zoom: 19.2 }), VIEW_HEIGHT)).toBeCloseTo(
      cameraAbove(pose(), VIEW_HEIGHT) / 2,
      6,
    );
    expect(cameraAbove(pose({ pitch: 0 }), VIEW_HEIGHT)).toBeCloseTo(
      2 * cameraAbove(pose(), VIEW_HEIGHT),
      6,
    );
  });
});

describe("cameraFoot", () => {
  it("is the point on the map under the camera: behind the centre, against the bearing", () => {
    const north = cameraFoot(pose({ bearing: 0 }), VIEW_HEIGHT);
    const back = 1.5 * VIEW_HEIGHT * metresPerPixel(18.2, 48.1) * Math.sin(Math.PI / 3);
    expect(north.lng).toBeCloseTo(8.2, 9);
    expect((48.1 - north.lat) * METRES_PER_DEGREE).toBeCloseTo(back, 3);
    const east = cameraFoot(pose({ bearing: 90 }), VIEW_HEIGHT);
    expect(east.lat).toBeCloseTo(48.1, 9);
    expect(east.lng).toBeLessThan(8.2);
    const down = cameraFoot(pose({ pitch: 0 }), VIEW_HEIGHT);
    expect(down.lat).toBeCloseTo(48.1, 9);
  });
});

describe("wantedHeight", () => {
  it("is the train's height on the ground, on a bridge and in a cutting", () => {
    expect(wantedHeight(420, 420, 110)).toBe(420);
    expect(wantedHeight(420, 360, 110)).toBe(420);
    expect(wantedHeight(420, 430, 110)).toBe(420);
  });

  it("stays the train's height under a ridge the camera clears: 50 m over the track from 110 m above it", () => {
    expect(wantedHeight(420, 470, 110)).toBe(420);
    expect(COVER_SHARE).toBeGreaterThan(0.5);
    expect(COVER_SHARE).toBeLessThan(FLOOR_SHARE);
  });

  it("is the relief less a share of the camera's height where a ridge stands over a tunnel", () => {
    expect(wantedHeight(420, 700, 110)).toBeCloseTo(700 - COVER_SHARE * 110, 9);
  });

  it("is the train's height while the relief under the camera is not known", () => {
    expect(wantedHeight(420, null, 110)).toBe(420);
  });

  it("is the relief for a train without a height", () => {
    expect(wantedHeight(undefined, 512, 110)).toBe(512);
    expect(wantedHeight(Number.NaN, 512, 110)).toBe(512);
  });

  it("is nothing when neither is known", () => {
    expect(wantedHeight(undefined, null, 110)).toBeUndefined();
  });
});

describe("LookHeight", () => {
  it("starts where it was seeded and moves nothing in a frame without time", () => {
    const look = new LookHeight();
    expect(look.seeded).toBe(false);
    look.seed(300);
    expect(look.seeded).toBe(true);
    expect(look.step(340, null, 110, 0)).toBe(300);
  });

  it("closes on a new height gently and without passing it: 95 % of the way in two seconds", () => {
    const look = new LookHeight();
    look.seed(300);
    const first = look.step(340, null, 110, FRAME);
    expect(first - 300).toBeGreaterThan(0);
    expect(first - 300).toBeLessThan(40 * FRAME * LOOK_HEIGHT_RATE * 0.1);
    let highest = first;
    for (let i = 1; i < 120; i += 1) highest = Math.max(highest, look.step(340, null, 110, FRAME));
    expect(highest).toBeLessThanOrEqual(340);
    expect(highest).toBeGreaterThan(300 + 0.95 * 40);
  });

  it("takes a jump of the height wanted as a glide: no frame moves it by more than a fortieth of the jump", () => {
    const look = new LookHeight();
    look.seed(300);
    let last = 300;
    let most = 0;
    for (let i = 0; i < 600; i += 1) {
      const wanted = i < 60 ? 300 : 330;
      const value = look.step(wanted, null, 110, FRAME);
      most = Math.max(most, Math.abs(value - last));
      last = value;
    }
    expect(most).toBeLessThan(30 / 40);
    expect(last).toBeCloseTo(330, 3);
  });

  it("ends in the same place whatever the frame rate", () => {
    const fast = new LookHeight();
    const slow = new LookHeight();
    fast.seed(100);
    slow.seed(100);
    for (let i = 0; i < 120; i += 1) fast.step(180, null, 110, 1 / 120);
    for (let i = 0; i < 30; i += 1) slow.step(180, null, 110, 1 / 30);
    expect(fast.value).toBeCloseTo(slow.value, 6);
  });

  it("never looks deeper under the relief than a share of the camera's height, so the camera stays above it", () => {
    const look = new LookHeight();
    look.seed(300);
    const value = look.step(300, 800, 110, FRAME);
    expect(value).toBeCloseTo(800 - FLOOR_SHARE * 110, 9);
    const next = look.step(300, 800, 110, FRAME);
    expect(next).toBeGreaterThanOrEqual(value);
  });

  it("is put on the height wanted at once when asked to (reduced motion)", () => {
    const look = new LookHeight();
    look.seed(300);
    expect(look.step(455, null, 110, FRAME, true)).toBe(455);
    expect(look.step(455, null, 110, FRAME)).toBe(455);
  });

  it("forgets its height when released", () => {
    const look = new LookHeight();
    look.seed(300);
    look.release();
    expect(look.seeded).toBe(false);
  });

  it("whatever the heights wanted do, it never moves faster than half its rate times their range", () => {
    const heights = fc.array(fc.double({ min: 0, max: 900, noNaN: true }), {
      minLength: 20,
      maxLength: 200,
    });
    fc.assert(
      fc.property(heights, (wanted) => {
        const look = new LookHeight();
        look.seed(wanted[0] as number);
        let last = look.value;
        let low = last;
        let high = last;
        for (const height of wanted) {
          low = Math.min(low, height);
          high = Math.max(high, height);
          const value = look.step(height, null, 110, FRAME);
          const fastest = 0.5 * LOOK_HEIGHT_RATE * (high - low);
          expect(Math.abs(value - last) / FRAME).toBeLessThanOrEqual(fastest + 1e-9);
          expect(value).toBeGreaterThanOrEqual(low - 1e-9);
          expect(value).toBeLessThanOrEqual(high + 1e-9);
          last = value;
        }
      }),
      { numRuns: 200, seed: 20261208 },
    );
  });
});

describe("regrounded", () => {
  it("puts the point looked at on the relief and leaves the camera where it is", () => {
    const stands = pose({ bearing: 35 });
    const next = regrounded(stands, 462, () => 420, VIEW_HEIGHT);
    expect(next).not.toBeNull();
    const before = cameraOf(stands, 462);
    const after = cameraOf({ ...stands, ...next }, 420, stands);
    expect(after[0]).toBeCloseTo(before[0], 1);
    expect(after[1]).toBeCloseTo(before[1], 1);
    expect(after[2]).toBeCloseTo(before[2], 1);
    expect(next?.zoom).toBeLessThan(stands.zoom);
  });

  it("looks further along its bearing when the relief lies below the point, nearer when it lies above", () => {
    const stands = pose({ bearing: 0 });
    const lower = regrounded(stands, 462, () => 420, VIEW_HEIGHT);
    const higher = regrounded(stands, 400, () => 420, VIEW_HEIGHT);
    expect(lower?.lat).toBeGreaterThan(stands.lat);
    expect(higher?.lat).toBeLessThan(stands.lat);
    expect(higher?.zoom).toBeGreaterThan(stands.zoom);
  });

  it("keeps the centre and changes the zoom alone for a camera that looks straight down", () => {
    const stands = pose({ pitch: 0 });
    const next = regrounded(stands, 462, () => 420, VIEW_HEIGHT);
    expect(next?.lng).toBeCloseTo(stands.lng, 9);
    expect(next?.lat).toBeCloseTo(stands.lat, 9);
    expect(next?.zoom).toBeLessThan(stands.zoom);
  });

  it("finds the relief on a slope", () => {
    const stands = pose({ bearing: 0 });
    const slope = (_lng: number, lat: number) => 420 + (lat - stands.lat) * METRES_PER_DEGREE * 0.1;
    const next = regrounded(stands, 440, slope, VIEW_HEIGHT);
    expect(next).not.toBeNull();
    const before = cameraOf(stands, 440);
    const after = cameraOf({ ...stands, ...next }, slope(next?.lng ?? 0, next?.lat ?? 0), stands);
    expect(
      Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2]),
    ).toBeLessThan(0.5);
  });

  it("changes nothing where the point already lies on the relief", () => {
    const stands = pose();
    const next = regrounded(stands, 420, () => 420, VIEW_HEIGHT);
    expect(next?.lng).toBeCloseTo(stands.lng, 12);
    expect(next?.lat).toBeCloseTo(stands.lat, 12);
    expect(next?.zoom).toBeCloseTo(stands.zoom, 12);
  });

  it("gives nothing where the relief is not known, or for a camera on the horizon", () => {
    expect(regrounded(pose(), 462, () => null, VIEW_HEIGHT)).toBeNull();
    expect(regrounded(pose(), 462, () => undefined, VIEW_HEIGHT)).toBeNull();
    expect(regrounded(pose({ pitch: 89.5 }), 462, () => 420, VIEW_HEIGHT)).toBeNull();
    expect(regrounded(pose(), 462, () => 9000, VIEW_HEIGHT)).toBeNull();
  });
});

describe("standBackZoom", () => {
  it("is nothing where the relief over the train is within the share of the camera's height", () => {
    expect(standBackZoom(0, 110)).toBe(0);
    expect(standBackZoom(-40, 110)).toBe(0);
    expect(standBackZoom(STAND_BACK_SHARE * 110, 110)).toBe(0);
  });

  it("is the zoom levels that bring the camera's height to the cover over the share, at most the limit", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 2000, noNaN: true }),
        fc.double({ min: 20, max: 2000, noNaN: true }),
        (cover, above) => {
          const back = standBackZoom(cover, above);
          expect(back).toBeGreaterThanOrEqual(0);
          expect(back).toBeLessThanOrEqual(STAND_BACK_MAX_ZOOM);
          if (back > 0 && back < STAND_BACK_MAX_ZOOM)
            expect(cover / (above * 2 ** back)).toBeCloseTo(STAND_BACK_SHARE, 9);
        },
      ),
    );
  });

  it("is nothing for heights that are not numbers", () => {
    expect(standBackZoom(Number.NaN, 110)).toBe(0);
    expect(standBackZoom(300, Number.NaN)).toBe(0);
    expect(standBackZoom(300, 0)).toBe(0);
  });
});

describe("StandBack", () => {
  it("leaves and comes back gently, never below nothing, and is put on its target at once when cut", () => {
    const back = new StandBack();
    const first = back.step(2, FRAME);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(0.01);
    for (let i = 0; i < 60 * 4; i += 1) back.step(2, FRAME);
    expect(back.value).toBeCloseTo(2, 2);
    let lowest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 60 * 6; i += 1) lowest = Math.min(lowest, back.step(0, FRAME));
    expect(lowest).toBeGreaterThanOrEqual(0);
    expect(back.value).toBeLessThan(0.01);
    expect(back.step(1.5, FRAME, true)).toBe(1.5);
    back.reset();
    expect(back.value).toBe(0);
  });
});

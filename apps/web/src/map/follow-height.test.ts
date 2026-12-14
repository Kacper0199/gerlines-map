import { describe, expect, it } from "vitest";
import type { ChasePose } from "./chase-rig.ts";
import { FollowController, type FollowMap, type FollowSelected } from "./follow-controller.ts";
import { cameraAbove, FLOOR_SHARE, STAND_BACK_SHARE } from "./look-height.ts";

const PADDING = { top: 24, bottom: 72, left: 412, right: 248 };
const VIEWPORT = { width: 1440, height: 900 };
const FRAME_MS = 1000 / 60;
const METRES_PER_DEGREE = 111_195;

interface Jump {
  readonly center: [number, number];
  readonly zoom: number;
  readonly bearing?: number;
  readonly pitch?: number;
  readonly elevation?: number;
}

type Ground = (lng: number, lat: number) => number | null | undefined;

function setup(
  over: {
    ground?: Ground;
    hold?: boolean;
    moving?: boolean;
    reducedMotion?: boolean;
    start?: Partial<ChasePose>;
  } = {},
) {
  let now = 1000;
  let ground: Ground | undefined = over.ground;
  let moving = over.moving ?? false;
  const jumps: Jump[] = [];
  const holds: boolean[] = [];
  const calls: string[] = [];
  let stands: ChasePose = {
    lng: 8.2,
    lat: 48.1,
    zoom: 18.2,
    bearing: 90,
    pitch: 60,
    padding: PADDING,
    ...over.start,
  };
  const map: FollowMap = {
    jumpTo: (options) => {
      const jump = options as unknown as Jump;
      jumps.push(jump);
      calls.push("jumpTo");
      stands = {
        ...stands,
        lng: jump.center[0],
        lat: jump.center[1],
        zoom: jump.zoom,
        bearing: jump.bearing ?? stands.bearing,
        pitch: jump.pitch ?? stands.pitch,
      };
    },
    easeTo: () => calls.push("easeTo"),
    setPadding: () => undefined,
    cameraForBounds: () => undefined,
    isMoving: () => moving,
    pose: () => stands,
    ...(over.ground ? { ground: (lng: number, lat: number) => ground?.(lng, lat) } : {}),
    ...(over.hold === false
      ? {}
      : {
          holdHeight: (held: boolean) => {
            holds.push(held);
            calls.push(held ? "hold" : "give back");
          },
        }),
  };
  const controller = new FollowController({
    map,
    padding: () => PADDING,
    followPitch: () => 60,
    reducedMotion: () => over.reducedMotion ?? false,
    maxZoom: 17,
    liftZoomLimit: () => undefined,
    viewport: () => VIEWPORT,
    flightMs: (ms) => ms,
    endGesture: () => undefined,
    onFollowEnd: () => undefined,
    now: () => now,
  });
  const train = (over: Partial<FollowSelected> = {}): FollowSelected => ({
    lon: 8.2,
    lat: 48.1,
    vertex: 1,
    legKey: "3/7",
    bearing: 75,
    z: 600,
    ...over,
  });
  return {
    controller,
    jumps,
    holds,
    calls,
    train,
    last: () => jumps[jumps.length - 1] as Jump,
    frames: (count: number, selected: FollowSelected | null = train()) => {
      for (let i = 0; i < count; i += 1) {
        now += FRAME_MS;
        controller.frame(selected, undefined, false);
      }
    },
    setGround: (next: Ground | undefined) => {
      ground = next;
    },
    setMoving: (next: boolean) => {
      moving = next;
    },
    stands: () => stands,
  };
}

describe("Follow on a flat map", () => {
  it("leaves the height the camera looks at to the map", () => {
    const t = setup();
    t.controller.setFollowing(true, t.train());
    t.frames(30);
    expect(t.jumps.every((jump) => !("elevation" in jump))).toBe(true);
    expect(t.holds).toEqual([]);
  });

  it("does the same on a map that says it has no relief", () => {
    const t = setup({ ground: () => undefined });
    t.controller.setFollowing(true, t.train());
    t.frames(30);
    expect(t.jumps.every((jump) => !("elevation" in jump))).toBe(true);
    expect(t.holds).toEqual([]);
  });

  it("does the same on a map that cannot hand the height over", () => {
    const t = setup({ ground: () => 590, hold: false });
    t.controller.setFollowing(true, t.train());
    t.frames(30);
    expect(t.jumps.every((jump) => !("elevation" in jump))).toBe(true);
  });
});

describe("Follow on the relief", () => {
  it("takes the height over where the map's centre stands, before its first move, and closes on the train's height", () => {
    const t = setup({ ground: () => 590 });
    t.controller.setFollowing(true, t.train());
    t.frames(1);
    expect(t.calls.slice(0, 2)).toEqual(["hold", "jumpTo"]);
    expect(t.holds).toEqual([true]);
    expect(t.last().elevation).toBeGreaterThanOrEqual(590);
    expect(t.last().elevation).toBeLessThan(590.1);
    t.frames(60 * 5);
    expect(t.last().elevation).toBeCloseTo(600, 2);
    expect(t.holds).toEqual([true]);
  });

  it("holds the train's height while the relief under the track steps: a 13 m step of the terrain moves the camera by nothing", () => {
    const t = setup({ ground: () => 600 });
    t.controller.setFollowing(true, t.train());
    t.frames(60 * 5);
    const before = t.last().elevation as number;
    t.setGround(() => 587);
    t.frames(1);
    expect(t.last().elevation).toBeCloseTo(before, 6);
    t.setGround(() => 606);
    t.frames(30);
    expect(t.last().elevation).toBeCloseTo(before, 6);
  });

  it("takes a jump of the train's height as a glide: under 15 cm in the first frame of a 10 m jump, there within seconds", () => {
    const t = setup({ ground: () => 600 });
    t.controller.setFollowing(true, t.train());
    t.frames(60 * 5);
    let last = t.last().elevation as number;
    let most = 0;
    for (let i = 0; i < 60 * 4; i += 1) {
      t.frames(1, t.train({ z: 610 }));
      const height = t.last().elevation as number;
      most = Math.max(most, Math.abs(height - last));
      if (i === 0) expect(height - last).toBeLessThan(0.15);
      last = height;
    }
    expect(most).toBeLessThan(0.25);
    expect(last).toBeCloseTo(610, 1);
  });

  it("stands back under a ridge over a tunnel and keeps looking at the train, never deeper under the relief than the camera can stand above", () => {
    const t = setup({ ground: () => 600 });
    t.controller.setFollowing(true, t.train());
    t.frames(60 * 5);
    const close = t.stands().zoom;
    t.setGround(() => 900);
    t.frames(1);
    const above = cameraAbove(t.stands(), VIEWPORT.height);
    expect(t.last().elevation).toBeGreaterThanOrEqual(900 - FLOOR_SHARE * above - 1e-6);
    t.frames(60 * 6);
    expect(t.last().elevation).toBeCloseTo(600, 1);
    expect(t.stands().zoom).toBeLessThan(close);
    expect(300).toBeLessThanOrEqual(
      STAND_BACK_SHARE * cameraAbove(t.stands(), VIEWPORT.height) + 0.5,
    );
  });

  it("keeps a train in the picture through a long tunnel under a ridge 600 m high that rises at 20 m/s, backing away and coming close again gently", () => {
    const t = setup({ ground: () => 600 });
    t.controller.setFollowing(true, t.train());
    t.frames(60 * 5);
    const close = t.stands().zoom;
    let seconds = 0;
    const ridge = () => {
      if (seconds < 30) return 600 + 20 * seconds;
      if (seconds < 45) return 1200;
      if (seconds < 75) return 1200 - 20 * (seconds - 45);
      return 600;
    };
    t.setGround(() => ridge());
    let { zoom } = t.stands();
    let height = t.last().elevation as number;
    let zoomStep = 0;
    let heightStep = 0;
    let offTrain = 0;
    let clearance = Number.POSITIVE_INFINITY;
    for (let frame = 0; frame < 60 * 85; frame += 1) {
      seconds = frame / 60;
      t.frames(1);
      const now = t.stands();
      const elevation = t.last().elevation as number;
      const above = cameraAbove(now, VIEWPORT.height);
      zoomStep = Math.max(zoomStep, Math.abs(now.zoom - zoom));
      heightStep = Math.max(heightStep, Math.abs(elevation - height));
      offTrain = Math.max(offTrain, Math.abs(elevation - 600) / above);
      clearance = Math.min(clearance, (elevation + above - ridge()) / above);
      zoom = now.zoom;
      height = elevation;
    }
    expect(offTrain, "the point looked at stays on the train").toBeLessThan(0.02);
    expect(zoomStep, "the camera backs away and comes close gently").toBeLessThan(0.02);
    expect(heightStep).toBeLessThan(0.5);
    expect(clearance, "the camera stays above the ridge").toBeGreaterThan(0.3);
    expect(t.stands().zoom).toBeCloseTo(close, 2);
  });

  it("stays on the train under a ridge the camera clears, so a train in a shallow tunnel keeps its place", () => {
    const t = setup({ ground: () => 600 });
    t.controller.setFollowing(true, t.train());
    t.frames(60 * 5);
    t.setGround(() => 650);
    t.frames(60 * 3);
    expect(t.last().elevation).toBeCloseTo(600, 3);
  });

  it("looks at the relief under the camera too: a ridge behind the train lifts the camera before it is inside", () => {
    const t = setup({ ground: () => 600 });
    t.controller.setFollowing(true, t.train());
    t.frames(60 * 5);
    const centre = t.stands();
    t.setGround((lng, lat) =>
      Math.hypot(lng - centre.lng, lat - centre.lat) * 111_195 > 60 ? 900 : 600,
    );
    t.frames(60 * 6);
    expect(t.last().elevation).toBeCloseTo(600, 1);
    expect(300).toBeLessThanOrEqual(
      STAND_BACK_SHARE * cameraAbove(t.stands(), VIEWPORT.height) + 0.5,
    );
  });

  it("keeps the height while the relief under the camera is not known yet", () => {
    const t = setup({ ground: () => 600 });
    t.controller.setFollowing(true, t.train());
    t.frames(60 * 5);
    t.setGround(() => null);
    t.frames(60);
    expect(t.last().elevation).toBeCloseTo(600, 2);
    expect(t.holds).toEqual([true]);
  });

  it("waits with taking the height over until the relief or the train's height is known", () => {
    const t = setup({ ground: () => null });
    t.controller.setFollowing(true, t.train({ z: Number.NaN }));
    t.frames(10, t.train({ z: Number.NaN }));
    expect(t.holds).toEqual([]);
    expect(t.jumps.every((jump) => !("elevation" in jump))).toBe(true);
    t.setGround(() => 590);
    t.frames(1, t.train({ z: Number.NaN }));
    expect(t.holds).toEqual([true]);
    expect(t.last().elevation).toBeCloseTo(590, 6);
  });

  it("gives the height back when the relief is switched off under a followed train", () => {
    const t = setup({ ground: () => 600 });
    t.controller.setFollowing(true, t.train());
    t.frames(30);
    t.setGround(() => undefined);
    t.frames(1);
    expect(t.holds).toEqual([true, false]);
    expect("elevation" in t.last()).toBe(false);
  });

  it("is put on the train's height at once under reduced motion", () => {
    const t = setup({ ground: () => 590, reducedMotion: true });
    t.controller.setFollowing(true, t.train());
    t.frames(1);
    expect(t.last().elevation).toBe(600);
  });

  it("moves the height by the time that passed, not by the number of frames", () => {
    const slow = setup({ ground: () => 590 });
    const fast = setup({ ground: () => 590 });
    slow.controller.setFollowing(true, slow.train());
    fast.controller.setFollowing(true, fast.train());
    slow.frames(1);
    fast.frames(1);
    for (let i = 0; i <= 30; i += 1) {
      slow.controller.frame(slow.train(), undefined, false, 2000 + i * 33.4);
    }
    for (let i = 0; i <= 60; i += 1) {
      fast.controller.frame(fast.train(), undefined, false, 2000 + i * 16.7);
    }
    expect(slow.last().elevation).toBeCloseTo(fast.last().elevation as number, 6);
  });
});

describe("Follow and a train that has no place for a moment", () => {
  it("leaves the camera where it is while the train's position is not a number, and goes on with it afterwards", () => {
    const t = setup({ ground: () => 600 });
    t.controller.setFollowing(true, t.train());
    t.frames(60 * 4);
    const count = t.jumps.length;
    const before = t.last();
    t.frames(5, t.train({ lon: Number.NaN, lat: Number.NaN, bearing: Number.NaN, z: Number.NaN }));
    expect(t.jumps).toHaveLength(count);
    t.frames(3, t.train({ lon: 8.2001 }));
    const after = t.last();
    expect(Number.isFinite(after.center[0] + after.center[1] + after.zoom)).toBe(true);
    expect(after.center[0]).toBeGreaterThanOrEqual(before.center[0]);
    expect(Number.isFinite(after.elevation as number)).toBe(true);
  });

  it("takes a frame time that is not a number as no frame time", () => {
    const t = setup();
    t.controller.setFollowing(true, t.train());
    t.frames(30);
    t.controller.frame(t.train(), undefined, false, Number.NaN);
    t.frames(2);
    const jump = t.last();
    expect(Number.isFinite(jump.center[0] + jump.center[1] + jump.zoom)).toBe(true);
  });
});

describe("Follow giving the height back", () => {
  function settledOnBridge() {
    const t = setup({ ground: () => 560 });
    t.controller.setFollowing(true, t.train());
    t.frames(60 * 8);
    expect(t.last().elevation).toBeCloseTo(600, 2);
    return t;
  }

  it("puts the centre on the relief with the camera where it is when Follow is switched off", () => {
    const t = settledOnBridge();
    const before = t.stands();
    const count = t.jumps.length;
    t.controller.setFollowing(false, t.train());
    expect(t.holds).toEqual([true, false]);
    expect(t.calls.slice(-2)).toEqual(["jumpTo", "give back"]);
    expect(t.jumps).toHaveLength(count + 1);
    const moved = t.last();
    expect("elevation" in moved).toBe(false);
    expect(moved.zoom).toBeLessThan(before.zoom);
    const pitch = (before.pitch * Math.PI) / 180;
    const bearing = (before.bearing * Math.PI) / 180;
    const along = 40 * Math.tan(pitch);
    const east =
      (moved.center[0] - before.lng) * METRES_PER_DEGREE * Math.cos((before.lat * Math.PI) / 180);
    const north = (moved.center[1] - before.lat) * METRES_PER_DEGREE;
    expect(east).toBeCloseTo(along * Math.sin(bearing), 0);
    expect(north).toBeCloseTo(along * Math.cos(bearing), 0);
  });

  it("only gives it back while a hand or a flight moves the map: the map puts its centre back itself", () => {
    const t = settledOnBridge();
    const count = t.jumps.length;
    t.setMoving(true);
    t.controller.dragStart();
    expect(t.holds).toEqual([true, false]);
    expect(t.jumps).toHaveLength(count);
  });

  it("gives it back when another train is selected, and once only", () => {
    const t = settledOnBridge();
    t.controller.reset();
    t.controller.reset();
    t.controller.setFollowing(false, null);
    expect(t.holds).toEqual([true, false]);
  });

  it("keeps the height under the pointers that steer Follow", () => {
    const t = settledOnBridge();
    t.controller.pointerDown(1);
    t.frames(10);
    expect(t.holds).toEqual([true]);
    t.controller.pointerUp(1);
    t.frames(10);
    expect(t.holds).toEqual([true]);
    expect(t.last().elevation).toBeCloseTo(600, 2);
  });

  it("takes the height over again when Follow starts again", () => {
    const t = settledOnBridge();
    t.controller.setFollowing(false, t.train());
    t.controller.setFollowing(true, t.train());
    t.frames(1);
    expect(t.holds).toEqual([true, false, true]);
    expect(t.last().elevation).toBeCloseTo(560, 0);
  });
});

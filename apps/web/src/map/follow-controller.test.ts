import { describe, expect, it, vi } from "vitest";
import { FOLLOW_MAX_ZOOM, FOLLOW_ORBIT_DEG, FOLLOW_ZOOM } from "./camera-constants.ts";
import { type ChasePose, shortestTurn } from "./chase-rig.ts";
import {
  FollowController,
  type FollowMap,
  type FollowSelected,
  routeMargin,
} from "./follow-controller.ts";
import type { ViewPadding } from "./view-padding.ts";

const PADDING = { top: 24, bottom: 72, left: 412, right: 248 };
const PATH = Float32Array.from([8, 48, 9, 49, 10, 50, 11, 51]);
const SELECTED: FollowSelected = { lon: 9.5, lat: 49.5, vertex: 1, legKey: "3/7", bearing: 90 };
const ROUTE = { legKey: "3/7", path: PATH };
const FRAME_MS = 1000 / 60;

interface Jump {
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
  padding: typeof PADDING;
}

function setup(
  over: {
    moving?: boolean;
    camera?: object | undefined;
    followPitch?: number;
    routePitch?: number;
    followPadding?: (headingUp: boolean) => typeof PADDING;
    guestCamera?: () => boolean;
    reducedMotion?: boolean;
    start?: Partial<ChasePose>;
    viewport?: { width: number; height: number };
    ceiling?: () => number;
    routePadding?: ViewPadding;
    cameras?: readonly ({ center: [number, number]; zoom: number } | undefined)[];
  } = {},
) {
  let now = 1000;
  const calls: string[] = [];
  const jumps: Jump[] = [];
  let stands: ChasePose = {
    lng: 9.52,
    lat: 49.51,
    zoom: 11.5,
    bearing: 0,
    pitch: 55,
    padding: PADDING,
    ...over.start,
  };
  const map: FollowMap = {
    jumpTo: vi.fn((options) => {
      calls.push("jumpTo");
      const jump = options as unknown as Jump;
      jumps.push(jump);
      stands = {
        lng: jump.center[0],
        lat: jump.center[1],
        zoom: jump.zoom,
        bearing: jump.bearing,
        pitch: jump.pitch,
        padding: jump.padding,
      };
    }),
    easeTo: vi.fn((options) => {
      calls.push("easeTo");
      const to = options as { bearing?: number; zoom?: number };
      stands = { ...stands, bearing: to.bearing ?? stands.bearing, zoom: to.zoom ?? stands.zoom };
    }),
    setPadding: vi.fn(() => calls.push("setPadding")),
    cameraForBounds: vi.fn(() => {
      calls.push("cameraForBounds");
      if (over.cameras)
        return over.cameras[calls.filter((call) => call === "cameraForBounds").length - 1];
      return "camera" in over ? over.camera : { center: [10, 49], zoom: 7 };
    }) as FollowMap["cameraForBounds"],
    isMoving: vi.fn(() => over.moving ?? false),
    pose: () => stands,
  };
  const onFollowEnd = vi.fn();
  const requestFollow = vi.fn();
  const onView = vi.fn();
  const endGesture = vi.fn();
  const liftZoomLimit = vi.fn();
  const controller = new FollowController({
    map,
    padding: () => over.routePadding ?? PADDING,
    ...(over.followPadding ? { followPadding: over.followPadding } : {}),
    followPitch: (always) => over.followPitch ?? (always ? 60 : undefined),
    routePitch: () => over.routePitch,
    reducedMotion: () => over.reducedMotion ?? false,
    maxZoom: 17,
    liftZoomLimit,
    flightMs: (ms) => ms,
    endGesture,
    onFollowEnd,
    requestFollow,
    onView,
    ...(over.guestCamera ? { guestCamera: over.guestCamera } : {}),
    ...(over.viewport
      ? { viewport: () => over.viewport as { width: number; height: number } }
      : {}),
    ...(over.ceiling ? { ceiling: over.ceiling } : {}),
    now: () => now,
  });
  const frames = (count: number, selected: FollowSelected | null = SELECTED) => {
    for (let i = 0; i < count; i += 1) {
      now += FRAME_MS;
      controller.frame(selected, undefined, false);
    }
  };
  return {
    controller,
    map,
    calls,
    jumps,
    onFollowEnd,
    requestFollow,
    onView,
    endGesture,
    liftZoomLimit,
    frames,
    last: () => jumps[jumps.length - 1] as Jump,
    moveMap: (pose: Partial<ChasePose>) => {
      stands = { ...stands, ...pose };
    },
    tick: (ms: number) => {
      now += ms;
    },
  };
}

describe("FollowController following", () => {
  it("leaves from where the camera stands and ends on the train, close, tilted and looking along the track", () => {
    const t = setup({ followPitch: 60 });
    t.controller.setFollowing(true, SELECTED);
    t.frames(1);
    const first = t.last();
    expect(Math.abs(first.center[0] - 9.52)).toBeLessThan(1e-3);
    expect(Math.abs(first.zoom - 11.5)).toBeLessThan(0.05);
    expect(Math.abs(first.bearing)).toBeLessThan(0.5);
    t.frames(60 * 14);
    const settled = t.last();
    expect(settled.center[0]).toBeCloseTo(9.5, 6);
    expect(settled.center[1]).toBeCloseTo(49.5, 6);
    expect(settled.zoom).toBeCloseTo(FOLLOW_ZOOM, 3);
    expect(settled.pitch).toBeCloseTo(60, 3);
    expect(settled.bearing).toBeCloseTo(90 + FOLLOW_ORBIT_DEG, 2);
    expect(t.map.easeTo).not.toHaveBeenCalled();
  });

  it("never steps between two frames while it engages", () => {
    const t = setup({ followPitch: 60 });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 6);
    for (let i = 1; i < t.jumps.length; i += 1) {
      const before = t.jumps[i - 1] as Jump;
      const after = t.jumps[i] as Jump;
      expect(Math.abs(after.zoom - before.zoom)).toBeLessThan(0.11);
      expect(Math.abs(shortestTurn(before.bearing, after.bearing))).toBeLessThan(1.6);
      expect(Math.abs(after.center[0] - before.center[0])).toBeLessThan(0.02 * 0.035);
    }
  });

  it("closes in to the zoom where the cars have replaced the chevron", () => {
    const t = setup({ start: { zoom: 16.2 } });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 6);
    expect(t.last().zoom).toBeCloseTo(FOLLOW_ZOOM, 3);
  });

  it("keeps the map's own pitch when none is given", () => {
    const t = setup({ start: { pitch: 0 } });
    t.controller.setFollowing(true, SELECTED);
    t.frames(30);
    expect(t.last().pitch).toBe(0);
  });

  it("looks along the track with the padding for that, and north up with the other one", () => {
    const along = { ...PADDING, top: 260 };
    const north = { ...PADDING, bottom: 300 };
    const t = setup({ followPadding: (headingUp) => (headingUp ? along : north) });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 6);
    expect(t.last().padding.top).toBeCloseTo(260, 1);
    expect(t.controller.toggleNorth()).toBe(true);
    t.frames(60 * 14);
    expect(t.last().padding.bottom).toBeCloseTo(300, 1);
    expect(t.last().bearing).toBeCloseTo(0, 2);
    expect(t.controller.looksAlongTrack).toBe(false);
  });

  it("stands aside while a pointer is down and takes the camera up from where the gesture left it", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 8);
    const before = t.jumps.length;
    t.controller.pointerDown(1);
    t.frames(10);
    expect(t.jumps.length).toBe(before);
    t.moveMap({ lng: 9.503, zoom: 14.2 });
    t.controller.pointerUp(1);
    t.frames(1);
    expect(Math.abs(t.last().center[0] - 9.503)).toBeLessThan(2e-4);
    expect(Math.abs(t.last().zoom - 14.2)).toBeLessThan(0.01);
    t.frames(60 * 6);
    expect(t.last().center[0]).toBeCloseTo(9.5, 6);
    expect(t.last().zoom).toBeCloseTo(14.2, 3);
  });

  it("goes on diving after a tap that changed nothing", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(20);
    t.controller.pointerDown(1);
    t.frames(3);
    t.controller.pointerUp(1);
    t.frames(60 * 8);
    expect(t.last().zoom).toBeCloseTo(FOLLOW_ZOOM, 3);
  });

  it("does not move before the first flight to a new selection is done or without a selected frame", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.controller.frame(SELECTED, undefined, true);
    t.controller.frame(null, undefined, false);
    expect(t.map.jumpTo).not.toHaveBeenCalled();
  });

  it("puts the camera on the train at once under reduced motion, north up and without a dive", () => {
    const t = setup({ reducedMotion: true, followPitch: 55 });
    t.controller.setFollowing(true, SELECTED);
    t.frames(1);
    expect(t.last()).toMatchObject({ center: [9.5, 49.5], zoom: 11.5, bearing: 0, pitch: 55 });
  });

  it("ends when the map is dragged or panned with an arrow key, and the map turns back north once it rests", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 6);
    t.controller.moveStart({ key: "+" });
    t.controller.moveStart(undefined);
    expect(t.onFollowEnd).not.toHaveBeenCalled();
    t.controller.pointerDown(1);
    t.controller.dragStart();
    expect(t.onFollowEnd).toHaveBeenCalledTimes(1);
    expect(t.controller.isFollowing).toBe(false);
    t.frames(5);
    expect(t.map.easeTo).not.toHaveBeenCalled();
    t.controller.pointerUp(1);
    t.frames(1);
    expect(t.map.easeTo).toHaveBeenCalledWith(
      expect.objectContaining({ bearing: 0, duration: 600 }),
    );
    t.frames(5);
    expect(t.map.easeTo).toHaveBeenCalledTimes(1);
    t.controller.setFollowing(true, SELECTED);
    t.controller.moveStart({ key: "ArrowLeft" });
    expect(t.onFollowEnd).toHaveBeenCalledTimes(2);
  });

  it("turns the map back north when Follow is switched off, and not a map that is north up", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 6);
    t.controller.setFollowing(false, SELECTED);
    t.frames(1);
    expect(t.map.easeTo).toHaveBeenCalledTimes(1);
    const north = setup({ reducedMotion: true });
    north.controller.setFollowing(true, SELECTED);
    north.frames(3);
    north.controller.setFollowing(false, SELECTED);
    north.frames(3);
    expect(north.map.easeTo).not.toHaveBeenCalled();
  });

  it("starts without a train in a frame and moves on the first frame that has one", () => {
    const t = setup();
    t.controller.setFollowing(true, null);
    t.frames(2, null);
    expect(t.map.jumpTo).not.toHaveBeenCalled();
    t.frames(1);
    expect(t.map.jumpTo).toHaveBeenCalledTimes(1);
  });

  it("forgets everything when the selection changes", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.controller.showRoute(SELECTED, undefined);
    t.controller.reset();
    expect(t.controller.isFollowing).toBe(false);
    t.controller.frame(SELECTED, ROUTE, false);
    expect(t.map.cameraForBounds).not.toHaveBeenCalled();
    expect(t.map.jumpTo).not.toHaveBeenCalled();
  });

  it("lifts the zoom limit while it is closer than the map goes, and drops it only after standing back", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(1);
    expect(t.liftZoomLimit).toHaveBeenLastCalledWith(true);
    t.frames(60 * 8);
    expect(t.last().zoom).toBeGreaterThan(17);
    t.controller.reset();
    t.frames(1, null);
    expect(t.liftZoomLimit).toHaveBeenLastCalledWith(true);
    expect(t.map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ bearing: 0, zoom: 17 }),
    );
    t.frames(1, null);
    expect(t.liftZoomLimit).toHaveBeenLastCalledWith(false);
    expect(t.map.easeTo).toHaveBeenCalledTimes(1);
  });

  it("does not turn a map north that a line or a journey took after Follow ended", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 8);
    t.controller.reset();
    t.controller.handOver();
    t.frames(30, null);
    expect(t.map.easeTo).not.toHaveBeenCalled();
    expect(t.liftZoomLimit).toHaveBeenLastCalledWith(false);
  });

  it("ends a Follow that is on when another view takes the camera, without the way back", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 8);
    t.controller.showRoute(SELECTED, undefined);
    const jumps = t.jumps.length;
    t.controller.handOver();
    expect(t.controller.isFollowing).toBe(false);
    expect(t.onFollowEnd).toHaveBeenCalledTimes(1);
    t.controller.frame(SELECTED, ROUTE, false);
    t.frames(30);
    expect(t.jumps).toHaveLength(jumps);
    expect(t.map.easeTo).not.toHaveBeenCalled();
    expect(t.map.cameraForBounds).not.toHaveBeenCalled();
    expect(t.liftZoomLimit).toHaveBeenLastCalledWith(false);
  });

  it("waits with the way back north while a line that will place the map again has the camera", () => {
    const camera = { guest: false };
    const t = setup({ guestCamera: () => camera.guest });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 8);
    camera.guest = true;
    t.controller.reset();
    t.frames(30, null);
    expect(t.map.easeTo).not.toHaveBeenCalled();
    expect(t.liftZoomLimit).toHaveBeenLastCalledWith(true);
    t.controller.handOver();
    expect(t.liftZoomLimit).toHaveBeenLastCalledWith(false);
    camera.guest = false;
    t.frames(30, null);
    expect(t.map.easeTo).not.toHaveBeenCalled();
  });

  it("takes nothing back when Follow was never on", () => {
    const t = setup();
    t.controller.handOver();
    expect(t.liftZoomLimit).not.toHaveBeenCalled();
    expect(t.onFollowEnd).not.toHaveBeenCalled();
  });

  it("waits with the way back while the map is still moving", () => {
    const t = setup({ moving: true });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 8);
    t.controller.setFollowing(false, SELECTED);
    t.frames(10);
    expect(t.map.easeTo).not.toHaveBeenCalled();
    expect(t.liftZoomLimit).not.toHaveBeenCalledWith(false);
  });
});

describe("FollowController framing and limits", () => {
  const VIEWPORT = { width: 1440, height: 900 };
  const CARD = { top: 24, bottom: 104, left: 424, right: 68 };

  function anchored(lengthM: number) {
    const asked: number[] = [];
    const selected: FollowSelected = {
      ...SELECTED,
      lengthM,
      behind: (metres) => {
        asked.push(metres);
        return { lon: 9.5 - metres * 1e-5, lat: 49.5 };
      },
    };
    return { selected, last: () => asked[asked.length - 1] as number };
  }

  it("takes over a padding a flight left halfway and moves it to its own without ever passing zero or turning back", () => {
    const halfway = { top: 22.0123, bottom: 140.1, left: 389.5, right: 62.5 };
    const chase = { top: 84.77, bottom: 104, left: 424, right: 68 };
    const t = setup({
      viewport: VIEWPORT,
      start: { padding: halfway },
      followPadding: () => chase,
      followPitch: 60,
    });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 4);
    expect(t.jumps.length).toBeGreaterThan(200);
    for (const side of ["top", "bottom", "left", "right"] as const) {
      const low = Math.min(halfway[side], chase[side]);
      const high = Math.max(halfway[side], chase[side]);
      for (const jump of t.jumps) {
        expect(jump.padding[side], side).toBeGreaterThanOrEqual(low);
        expect(jump.padding[side], side).toBeLessThanOrEqual(high);
      }
    }
  });

  it("centres half a short train and at most 90 m of a long one while the frame has room", () => {
    const short = anchored(100);
    const long = anchored(400);
    for (const train of [short, long]) {
      const t = setup({ viewport: VIEWPORT, followPadding: () => CARD, followPitch: 60 });
      t.controller.setFollowing(true, train.selected);
      t.frames(60 * 10, train.selected);
    }
    expect(short.last()).toBe(50);
    expect(long.last()).toBe(90);
  });

  it("slides the centre towards the nose as the view comes closer, so the head stays in the frame", () => {
    const train = anchored(400);
    const t = setup({ viewport: VIEWPORT, followPadding: () => CARD, followPitch: 60 });
    t.controller.setFollowing(true, train.selected);
    t.frames(60 * 10, train.selected);
    t.controller.zoomBy(10);
    let before = train.last();
    for (let i = 0; i < 60 * 8; i += 1) {
      t.frames(1, train.selected);
      expect(train.last()).toBeLessThanOrEqual(before + 1e-9);
      expect(before - train.last()).toBeLessThan(2);
      before = train.last();
    }
    expect(t.last().zoom).toBeCloseTo(FOLLOW_MAX_ZOOM, 3);
    expect(train.last()).toBeCloseTo(19.9, 1);
  });

  it("comes no closer than the ceiling of the base map, and eases out when the ceiling drops", () => {
    let ceiling = 19;
    const t = setup({ ceiling: () => ceiling });
    t.controller.setFollowing(true, SELECTED);
    t.controller.zoomBy(10);
    t.frames(60 * 10);
    expect(t.last().zoom).toBeCloseTo(19, 3);
    ceiling = 18.5;
    const from = t.jumps.length;
    t.frames(60 * 6);
    expect(t.last().zoom).toBeCloseTo(18.5, 3);
    for (let i = from; i < t.jumps.length; i += 1) {
      const step = (t.jumps[i] as Jump).zoom - (t.jumps[i - 1] as Jump).zoom;
      expect(Math.abs(step)).toBeLessThan(0.03);
    }
  });

  it("is on the train at once after five minutes without a frame", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 10);
    t.tick(5 * 60_000);
    const moved = { ...SELECTED, lon: 9.6 };
    t.frames(1, moved);
    expect(t.last().center[0]).toBeCloseTo(9.6, 6);
  });

  it("keeps the zoom and the lifted limit after a drag, and only turns the map back north", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 10);
    t.controller.dragStart();
    t.frames(1);
    const north = (t.map.easeTo as ReturnType<typeof vi.fn>).mock.lastCall?.[0];
    expect(north).toMatchObject({ bearing: 0, duration: 600 });
    expect(north).not.toHaveProperty("zoom");
    t.frames(3);
    expect(t.map.easeTo).toHaveBeenCalledTimes(1);
    expect(t.liftZoomLimit).not.toHaveBeenCalledWith(false);
    expect(t.liftZoomLimit).toHaveBeenCalledTimes(2);
  });

  it("stands back and drops the limit when the selection ends after such a drag", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 10);
    t.controller.dragStart();
    t.frames(3);
    t.controller.reset();
    t.frames(1, null);
    expect(t.map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ zoom: 17 }));
    t.frames(1, null);
    expect(t.liftZoomLimit).toHaveBeenLastCalledWith(false);
  });

  it("takes longer on the way back the closer Follow stood", () => {
    const near = setup();
    near.controller.setFollowing(true, SELECTED);
    near.frames(60 * 10);
    near.controller.setFollowing(false, SELECTED);
    near.frames(1);
    const back = (near.map.easeTo as ReturnType<typeof vi.fn>).mock.lastCall?.[0];
    expect(back).toMatchObject({ zoom: 17, bearing: 0 });
    expect(back.duration).toBeCloseTo(600 + 250 * (FOLLOW_ZOOM - 17.5), 3);
    const close = setup();
    close.controller.setFollowing(true, SELECTED);
    close.controller.zoomBy(10);
    close.frames(60 * 10);
    close.controller.setFollowing(false, SELECTED);
    close.frames(1);
    expect(close.map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ zoom: 17, duration: 1200 }),
    );
  });
});

describe("FollowController turned and tilted by hand", () => {
  function settledBehind(over: Parameters<typeof setup>[0] = {}) {
    const t = setup({ followPitch: 60, ...over });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 14);
    return t;
  }

  it("goes with the pointer: most of a turn is there within 0.4 s, and Follow stays on", () => {
    const t = settledBehind();
    const from = t.last().bearing;
    expect(t.controller.turnBy(20, true)).toBe(true);
    t.frames(24);
    expect(shortestTurn(from, t.last().bearing)).toBeGreaterThan(19);
    expect(shortestTurn(from, t.last().bearing)).toBeLessThanOrEqual(20);
    expect(t.controller.isFollowing).toBe(true);
    expect(t.onFollowEnd).not.toHaveBeenCalled();
  });

  it("eases a turn by a key in on the slow spring", () => {
    const t = settledBehind();
    const from = t.last().bearing;
    t.controller.key("ArrowRight", true);
    t.frames(24);
    expect(shortestTurn(from, t.last().bearing)).toBeLessThan(2);
    t.frames(60 * 14);
    expect(shortestTurn(from, t.last().bearing)).toBeCloseTo(15, 2);
  });

  it("tilts between 30 and 60 degrees with a drag and with Shift and the up and down keys", () => {
    const t = settledBehind();
    t.controller.tiltBy(-12);
    t.frames(60 * 3);
    expect(t.last().pitch).toBeCloseTo(48, 2);
    expect(t.controller.key("ArrowDown", true, true)).toBe(true);
    t.frames(60 * 3);
    expect(t.last().pitch).toBeCloseTo(43, 2);
    t.controller.tiltBy(-100);
    t.frames(60 * 3);
    expect(t.last().pitch).toBeCloseTo(30, 2);
    t.controller.tiltBy(8);
    t.frames(60 * 3);
    expect(t.last().pitch).toBeCloseTo(38, 2);
    t.controller.tiltBy(500);
    t.frames(60 * 3);
    expect(t.last().pitch).toBeCloseTo(60, 2);
  });

  it("keeps the up and down keys for the distance without Shift", () => {
    const t = settledBehind();
    t.controller.key("ArrowUp", true, false);
    t.frames(60 * 6);
    expect(t.last().zoom).toBeCloseTo(FOLLOW_ZOOM + 0.5, 3);
    expect(t.last().pitch).toBeCloseTo(60, 3);
  });

  it("leaves the pitch alone where the tilt is switched off", () => {
    const t = setup({ start: { pitch: 0 } });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 6);
    expect(t.controller.tiltBy(-20)).toBe(true);
    t.frames(60 * 3);
    expect(t.last().pitch).toBe(0);
  });

  it("glides on after a turn that was let go in motion, at most 45 degrees, without swinging back", () => {
    const t = settledBehind();
    const from = t.last().bearing;
    t.controller.turnRelease(100);
    let before = 0;
    for (let i = 0; i < 120; i += 1) {
      t.frames(1);
      const turned = shortestTurn(from, t.last().bearing);
      expect(turned).toBeGreaterThanOrEqual(before - 1e-9);
      before = turned;
    }
    expect(before).toBeCloseTo(30, 1);
    const far = settledBehind();
    const start = far.last().bearing;
    far.controller.turnRelease(4000);
    far.frames(60 * 3);
    expect(shortestTurn(start, far.last().bearing)).toBeCloseTo(45, 1);
  });

  it("does not spin the map after a fling: the turn asked for stays within reach of the camera", () => {
    const t = settledBehind();
    const from = t.last().bearing;
    let turned = 0;
    let before = from;
    for (let i = 0; i < 30; i += 1) {
      t.controller.turnBy(40, true);
      t.frames(1);
      turned += shortestTurn(before, t.last().bearing);
      before = t.last().bearing;
    }
    for (let i = 0; i < 60 * 3; i += 1) {
      t.frames(1);
      const step = shortestTurn(before, t.last().bearing);
      expect(step).toBeGreaterThanOrEqual(-1e-9);
      turned += step;
      before = t.last().bearing;
    }
    expect(turned).toBeGreaterThan(100);
    expect(turned).toBeLessThan(30 * (240 / 60) + 150 + 1);
  });

  it("starts quietly from where the camera stands: no dive, no turn, and the train is closed on gently", () => {
    const t = setup({ followPitch: 60, start: { zoom: 16.4, pitch: 55 } });
    t.controller.setFollowing(true, SELECTED, { view: "north", quiet: true });
    t.frames(30);
    const early = t.last();
    expect(early.zoom).toBeCloseTo(16.4, 6);
    expect(early.pitch).toBeCloseTo(55, 6);
    expect(early.bearing).toBeCloseTo(0, 6);
    expect(Math.abs(early.center[0] - 9.5)).toBeGreaterThan(0.02 * 0.6);
    t.frames(60 * 10);
    expect(t.last().center[0]).toBeCloseTo(9.5, 6);
    expect(t.last().zoom).toBeCloseTo(16.4, 6);
    expect(t.controller.followView).toBe("north");
  });

  it("tilts a quiet Follow from the pitch it found", () => {
    const t = setup({ followPitch: 60, start: { zoom: 16.4, pitch: 55 } });
    t.controller.setFollowing(true, SELECTED, { view: "north", quiet: true });
    t.frames(10);
    t.controller.tiltBy(-10);
    t.frames(60 * 3);
    expect(t.last().pitch).toBeCloseTo(45, 2);
    t.controller.tiltBy(100);
    t.frames(60 * 3);
    expect(t.last().pitch).toBeCloseTo(60, 2);
  });

  it("takes no turn or tilt while Follow is off", () => {
    const t = setup();
    expect(t.controller.turnBy(10, true)).toBe(false);
    expect(t.controller.tiltBy(5)).toBe(false);
    expect(t.controller.turnRelease(90)).toBe(false);
    expect(t.controller.setView("north")).toBe(false);
  });
});

describe("FollowController started by itself", () => {
  const AUTO = { view: "north", quiet: true, auto: true } as const;

  function travelling(zoom = 16.4) {
    const t = setup({ followPitch: 60, start: { zoom, pitch: 55 } });
    t.controller.setFollowing(true, SELECTED, AUTO);
    t.frames(60 * 6);
    return t;
  }

  it("takes the wheel from its first event: the distance changes around the train", () => {
    const t = setup({ followPitch: 60, start: { zoom: 16.4, pitch: 55 } });
    expect(t.controller.zoomBy(0.3)).toBe(false);
    t.controller.setFollowing(true, SELECTED, AUTO);
    expect(t.controller.zoomBy(0.3)).toBe(true);
    t.frames(60 * 8);
    expect(t.last().zoom).toBeCloseTo(16.7, 3);
    expect(t.last().center[0]).toBeCloseTo(9.5, 6);
    expect(t.controller.isFollowing).toBe(true);
  });

  it("goes on to the ceiling when the reader keeps zooming in", () => {
    const t = travelling();
    t.controller.zoomBy(10);
    t.frames(60 * 10);
    expect(t.last().zoom).toBeCloseTo(FOLLOW_MAX_ZOOM, 3);
  });

  it("ends quietly once the reader has zoomed out below 14 and the view rests there, and may start again", () => {
    const t = travelling(17);
    t.controller.zoomBy(-2.9);
    t.frames(60 * 8);
    expect(t.controller.isFollowing).toBe(true);
    t.controller.zoomBy(-1.6);
    t.frames(20);
    expect(t.controller.isFollowing).toBe(true);
    expect(t.last().zoom).toBeGreaterThan(13);
    t.frames(60 * 8);
    expect(t.controller.isFollowing).toBe(false);
    expect(t.last().zoom).toBeCloseTo(12.5, 1);
    expect(t.onFollowEnd).toHaveBeenCalledTimes(1);
    expect(t.controller.autoSuppressed).toBe(false);
    t.frames(3);
    expect(t.map.easeTo).not.toHaveBeenCalled();
  });

  it("stays on when the reader zooms back in before the view has come to rest below 14", () => {
    const t = travelling(15);
    t.controller.zoomBy(-2);
    t.frames(30);
    t.controller.zoomBy(2.5);
    t.frames(60 * 8);
    expect(t.controller.isFollowing).toBe(true);
    expect(t.last().zoom).toBeCloseTo(15.5, 2);
  });

  it("does not end a Follow the reader started when they zoom out", () => {
    const t = setup({ followPitch: 60 });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 6);
    t.controller.zoomBy(-6);
    t.frames(60 * 8);
    expect(t.controller.isFollowing).toBe(true);
  });

  it("is a Follow like any other once the reader picks a view", () => {
    const t = travelling(14.3);
    t.controller.setView("behind");
    t.controller.zoomBy(-2);
    t.frames(60 * 8);
    expect(t.controller.isFollowing).toBe(true);
  });

  it("stays away after the reader took the map by a drag, a pan key or the button, until the selection changes", () => {
    const dragged = travelling();
    dragged.controller.dragStart();
    expect(dragged.controller.autoSuppressed).toBe(true);
    const panned = travelling();
    panned.controller.moveStart({ key: "ArrowLeft" });
    expect(panned.controller.autoSuppressed).toBe(true);
    const switched = travelling();
    switched.controller.setFollowing(false, SELECTED);
    expect(switched.controller.autoSuppressed).toBe(true);
    switched.controller.setFollowing(true, SELECTED, AUTO);
    switched.controller.setFollowing(false, SELECTED);
    switched.controller.reset();
    expect(switched.controller.autoSuppressed).toBe(false);
  });

  it("does not stay away after Route or another view took the camera", () => {
    const routed = travelling();
    routed.controller.showRoute(SELECTED, ROUTE);
    expect(routed.controller.isFollowing).toBe(false);
    expect(routed.controller.autoSuppressed).toBe(false);
    const handed = travelling();
    handed.controller.handOver();
    expect(handed.controller.autoSuppressed).toBe(false);
  });

  it("says whether a pointer is down on the map", () => {
    const t = setup();
    expect(t.controller.pointerHeld).toBe(false);
    t.controller.pointerDown(3);
    expect(t.controller.pointerHeld).toBe(true);
    t.controller.pointerUp(3);
    expect(t.controller.pointerHeld).toBe(false);
  });

  it("goes on under two fingers that steer it: the pinch and the twist are the rig's, around the train", () => {
    const t = setup({ followPitch: 60 });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 10);
    t.controller.pointerDown(1);
    t.controller.pointerDown(2);
    const stood = t.jumps.length;
    t.frames(5);
    expect(t.jumps.length).toBe(stood);
    t.controller.releasePointers();
    expect(t.controller.pointerHeld).toBe(false);
    t.controller.zoomBy(0.4);
    t.controller.turnBy(-25, true);
    t.frames(60 * 6);
    expect(t.jumps.length).toBeGreaterThan(stood);
    expect(t.last().zoom).toBeCloseTo(FOLLOW_ZOOM + 0.4, 3);
    expect(t.last().bearing).toBeCloseTo(90 + FOLLOW_ORBIT_DEG - 25, 2);
    expect(t.last().center[0]).toBeCloseTo(9.5, 6);
    expect(t.controller.isFollowing).toBe(true);
    t.controller.pointerUp(1);
    t.controller.pointerUp(2);
    expect(t.controller.pointerHeld).toBe(false);
  });
});

describe("FollowController views", () => {
  const VIEWPORT = { width: 1440, height: 900 };

  function turned(t: ReturnType<typeof setup>, frames: number): number {
    let before = t.last().bearing;
    let total = 0;
    for (let i = 0; i < frames; i += 1) {
      t.frames(1);
      total += shortestTurn(before, t.last().bearing);
      before = t.last().bearing;
    }
    return total;
  }

  function behind(over: Parameters<typeof setup>[0] = {}) {
    const t = setup({ followPitch: 60, viewport: VIEWPORT, ...over });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 14);
    return t;
  }

  it("circles the train from where the camera looks: no step when it starts, a full turn in about 139 s", () => {
    const t = behind();
    const before = t.last();
    expect(t.controller.setView("around")).toBe(true);
    t.frames(1);
    expect(Math.abs(shortestTurn(before.bearing, t.last().bearing))).toBeLessThan(0.05);
    expect(Math.abs(t.last().zoom - before.zoom)).toBeLessThan(0.01);
    expect(Math.abs(t.last().pitch - before.pitch)).toBeLessThan(0.05);
    expect(t.controller.followView).toBe("around");
    expect(t.onView).toHaveBeenLastCalledWith("around", true);
    const round = turned(t, Math.round((360 / (3 * Math.sqrt(0.75))) * 60));
    expect(round).toBeGreaterThan(352);
    expect(round).toBeLessThan(361);
  });

  it("looks down at 56 degrees with a breath of 4, at the zoom that fits the first cars", () => {
    const t = behind();
    t.controller.setView("around");
    let low = 90;
    let high = 0;
    for (let i = 0; i < 60; i += 1) {
      t.frames(60);
      if (i < 5) continue;
      low = Math.min(low, t.last().pitch);
      high = Math.max(high, t.last().pitch);
    }
    expect(low).toBeGreaterThan(51.9);
    expect(low).toBeLessThan(52.5);
    expect(high).toBeLessThan(60.01);
    expect(high).toBeGreaterThan(59.5);
    expect(Math.abs(t.last().zoom - 19.0)).toBeLessThan(0.15);
  });

  it("lets the circle coast to a stop for 1.2 s after a hand turned it and goes on the hand's way", () => {
    const t = behind();
    t.controller.setView("around");
    t.frames(60 * 6);
    t.controller.turnBy(-30, true);
    t.frames(48);
    const held = t.last().bearing;
    t.frames(18);
    expect(Math.abs(shortestTurn(held, t.last().bearing))).toBeLessThan(1.5);
    t.frames(60 * 5);
    expect(turned(t, 60)).toBeLessThan(-1.4);
  });

  it("moves the circle itself with the left and right keys and nudges its distance with the wheel", () => {
    const t = behind();
    t.controller.setView("around");
    t.frames(60 * 6);
    const zoom = t.last().zoom;
    t.controller.zoomBy(-0.6);
    t.frames(60 * 6);
    expect(t.last().zoom).toBeLessThan(zoom - 0.4);
    t.controller.zoomBy(-30);
    t.frames(60 * 10);
    expect(t.last().zoom).toBeGreaterThanOrEqual(8);
    expect(t.last().zoom).toBeLessThan(8.2);
    t.controller.key("ArrowLeft", true);
    expect(turned(t, 60 * 8)).toBeLessThan(-15);
  });

  it("keeps its circle, its distance and a turn by hand when a tap on the map made the rig stand aside", () => {
    const t = behind();
    t.controller.setView("around");
    t.frames(60 * 6);
    t.controller.zoomBy(-0.6);
    t.controller.turnBy(40, true);
    t.frames(60 * 6);
    const before = t.last();
    t.controller.pointerDown(7);
    t.frames(2);
    t.controller.pointerUp(7);
    t.frames(1);
    expect(Math.abs(shortestTurn(before.bearing, t.last().bearing))).toBeLessThan(0.2);
    const after = turned(t, 60 * 4);
    expect(after).toBeGreaterThan(4);
    expect(after).toBeLessThan(4 * 4.5 + 0.5);
    expect(Math.abs(t.last().zoom - before.zoom)).toBeLessThan(0.15);
  });

  it("says where it is heading at once, whatever the camera has reached: the view and the zoom aimed at", () => {
    const t = setup({ followPitch: 60, viewport: { width: 1440, height: 900 } });
    expect(t.controller.aim).toEqual({ view: "behind", zoom: null });
    t.controller.setFollowing(true, SELECTED);
    t.frames(1);
    expect(t.controller.aim).toEqual({ view: "behind", zoom: FOLLOW_ZOOM });
    expect(t.last().zoom).toBeLessThan(12.5);
    t.controller.zoomBy(0.5);
    expect(t.controller.aim.zoom).toBeCloseTo(FOLLOW_ZOOM + 0.5, 6);
    t.controller.setView("north");
    expect(t.controller.aim.view).toBe("north");
    t.controller.setView("around");
    t.frames(1);
    expect(t.controller.aim.view).toBe("around");
    expect(t.controller.aim.zoom).toBeGreaterThanOrEqual(18.4);
    expect(t.controller.aim.zoom).toBeLessThanOrEqual(19.6);
  });

  it("starts and stops circling with O, and asks for a circling Follow when none is on", () => {
    const t = setup({ followPitch: 60 });
    expect(t.controller.key("o", false)).toBe(false);
    expect(t.controller.key("o", true)).toBe(true);
    expect(t.requestFollow).toHaveBeenLastCalledWith(true, { view: "around" });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 14);
    expect(t.controller.key("O", true)).toBe(true);
    expect(t.controller.followView).toBe("around");
    expect(t.controller.key("o", true)).toBe(true);
    expect(t.controller.followView).toBe("behind");
  });

  it("goes north up from the circle at the zoom it stands at, and back behind with C", () => {
    const t = behind();
    t.controller.setView("around");
    t.frames(60 * 8);
    const zoom = t.last().zoom;
    expect(t.controller.key("n", true)).toBe(true);
    expect(t.controller.followView).toBe("north");
    t.frames(60 * 14);
    expect(t.last().bearing).toBeCloseTo(0, 1);
    expect(Math.abs(t.last().zoom - zoom)).toBeLessThan(0.02);
    t.controller.key("c", true);
    t.frames(60 * 14);
    expect(t.controller.followView).toBe("behind");
    expect(t.last().bearing).toBeCloseTo(90 + FOLLOW_ORBIT_DEG, 1);
    expect(t.last().zoom).toBeCloseTo(FOLLOW_ZOOM, 2);
  });

  it("starts in the view it is asked for", () => {
    const t = setup({ followPitch: 60, viewport: VIEWPORT });
    t.controller.setFollowing(true, SELECTED, { view: "around" });
    t.frames(1);
    expect(Math.abs(t.last().bearing)).toBeLessThan(0.05);
    expect(t.controller.followView).toBe("around");
    expect(turned(t, 60 * 10)).toBeGreaterThan(10);
    const north = setup({ followPitch: 60 });
    north.controller.setFollowing(true, SELECTED, { view: "north" });
    north.frames(60 * 14);
    expect(north.last().bearing).toBeCloseTo(0, 3);
    expect(north.last().zoom).toBeCloseTo(FOLLOW_ZOOM, 3);
  });

  it("reports N, the compass and C as a view for now, and a view picked by name or O as the reader's choice", () => {
    const t = behind();
    t.controller.key("n", true);
    expect(t.onView).toHaveBeenLastCalledWith("north", false);
    t.controller.toggleNorth();
    expect(t.onView).toHaveBeenLastCalledWith("behind", false);
    t.controller.key("o", true);
    expect(t.onView).toHaveBeenLastCalledWith("around", true);
    t.controller.key("c", true);
    expect(t.onView).toHaveBeenLastCalledWith("behind", false);
    t.controller.setView("north");
    expect(t.onView).toHaveBeenLastCalledWith("north", true);
  });

  it("does not circle under reduced motion: the view is north up, cut, and the page hears of it", () => {
    const t = setup({ followPitch: 60, reducedMotion: true });
    t.controller.setFollowing(true, SELECTED, { view: "around" });
    t.frames(2);
    expect(t.controller.followView).toBe("north");
    expect(t.onView).toHaveBeenLastCalledWith("north", false);
    expect(t.last()).toMatchObject({ center: [9.5, 49.5], bearing: 0 });
    expect(t.controller.setView("around")).toBe(false);
    expect(t.controller.key("o", true)).toBe(false);
  });

  it("tilts the map for the circle even with the tilt switched off, and lays it back after", () => {
    const t = setup({ viewport: VIEWPORT, start: { pitch: 0 } });
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 8);
    expect(t.last().pitch).toBe(0);
    t.controller.setView("around");
    t.frames(60 * 8);
    expect(t.last().pitch).toBeGreaterThan(51);
    t.controller.setView("behind");
    t.frames(60 * 8);
    expect(t.last().pitch).toBeCloseTo(0, 2);
    t.controller.setView("around");
    t.frames(60 * 8);
    t.controller.setFollowing(false, SELECTED);
    t.frames(1);
    expect(t.map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ pitch: 0, bearing: 0 }),
    );
  });

  it("turns about the middle of the first car, and glides there from the point Behind centres", () => {
    const asked: number[] = [];
    const train: FollowSelected = {
      ...SELECTED,
      lengthM: 200,
      behind: (metres) => {
        asked.push(metres);
        return { lon: 9.5 - metres * 1e-5, lat: 49.5 };
      },
    };
    const t = setup({ followPitch: 60, viewport: VIEWPORT });
    t.controller.setFollowing(true, train);
    t.frames(60 * 10, train);
    expect(asked[asked.length - 1]).toBeGreaterThan(50);
    const before = t.last().center[0];
    t.controller.setView("around");
    t.frames(1, train);
    expect(asked.slice(-2)).toContain(25);
    expect(Math.abs(t.last().center[0] - before)).toBeLessThan(1e-5 * 0.5);
    t.frames(60 * 8, train);
    expect(t.last().center[0]).toBeCloseTo(9.5 - 25e-5, 6);
  });
});

describe("FollowController steering", () => {
  it("changes the distance with the wheel, the buttons and the keys, within its limits", () => {
    const t = setup();
    expect(t.controller.zoomBy(1)).toBe(false);
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 6);
    expect(t.controller.zoomBy(-2)).toBe(true);
    t.frames(60 * 6);
    expect(t.last().zoom).toBeCloseTo(FOLLOW_ZOOM - 2, 3);
    expect(t.controller.key("+", true)).toBe(true);
    expect(t.controller.key("ArrowUp", true)).toBe(true);
    t.frames(60 * 6);
    expect(t.last().zoom).toBeCloseTo(FOLLOW_ZOOM - 1, 3);
    t.controller.zoomBy(10);
    t.frames(60 * 8);
    expect(t.last().zoom).toBeCloseTo(FOLLOW_MAX_ZOOM, 3);
    t.controller.zoomBy(-30);
    t.frames(60 * 10);
    expect(t.last().zoom).toBeCloseTo(8, 3);
  });

  it("turns the view around the train with the left and right keys and comes back behind it with C", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 14);
    expect(t.controller.key("ArrowRight", true)).toBe(true);
    expect(t.controller.key("ArrowRight", true)).toBe(true);
    t.frames(60 * 14);
    expect(t.last().bearing).toBeCloseTo(120 + FOLLOW_ORBIT_DEG, 2);
    expect(t.onFollowEnd).not.toHaveBeenCalled();
    expect(t.controller.key("c", true)).toBe(true);
    t.frames(60 * 14);
    expect(t.last().bearing).toBeCloseTo(90 + FOLLOW_ORBIT_DEG, 2);
    expect(t.last().zoom).toBeCloseTo(FOLLOW_ZOOM, 3);
  });

  it("switches between along the track and north up with N", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 14);
    expect(t.controller.key("n", true)).toBe(true);
    t.frames(60 * 14);
    expect(t.last().bearing).toBeCloseTo(0, 2);
    t.controller.key("N", true);
    t.frames(60 * 14);
    expect(t.last().bearing).toBeCloseTo(90 + FOLLOW_ORBIT_DEG, 2);
  });

  it("asks to start and to end Follow with F when a train is selected, and takes no other key while off", () => {
    const t = setup();
    expect(t.controller.key("f", false)).toBe(false);
    expect(t.controller.key("f", true)).toBe(true);
    expect(t.requestFollow).toHaveBeenLastCalledWith(true);
    expect(t.controller.key("ArrowLeft", true)).toBe(false);
    expect(t.controller.key("+", true)).toBe(false);
    t.controller.setFollowing(true, SELECTED);
    expect(t.controller.key("F", true)).toBe(true);
    expect(t.requestFollow).toHaveBeenLastCalledWith(false);
    expect(t.controller.key("x", true)).toBe(false);
  });

  it("starts each Follow behind the train again", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.controller.key("ArrowRight", true);
    t.controller.key("n", true);
    t.controller.setFollowing(false, SELECTED);
    t.controller.setFollowing(true, SELECTED);
    expect(t.controller.looksAlongTrack).toBe(true);
    t.frames(60 * 14);
    expect(t.last().bearing).toBeCloseTo(90 + FOLLOW_ORBIT_DEG, 2);
  });
});

describe("FollowController route", () => {
  it("fits the route at the route pitch, north up, with the plain card padding", () => {
    const t = setup({ routePitch: 0, followPadding: () => ({ ...PADDING, top: 200 }) });
    t.controller.showRoute(SELECTED, ROUTE);
    expect(t.map.easeTo).toHaveBeenCalledWith(
      expect.objectContaining({ pitch: 0, bearing: 0, padding: PADDING }),
    );
  });

  it("fits the route ahead with the card padding set on the map and only a margin as option", () => {
    const t = setup();
    t.controller.showRoute(SELECTED, ROUTE);
    expect(t.calls).toEqual(["setPadding", "cameraForBounds", "easeTo"]);
    expect(t.map.setPadding).toHaveBeenCalledWith(PADDING);
    expect(t.map.cameraForBounds).toHaveBeenCalledWith(
      [
        [9.5, 49.5],
        [11, 51],
      ],
      { padding: { top: 56, bottom: 104, left: 32, right: 32 }, maxZoom: 14 },
    );
    expect(t.map.easeTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [10, 49], zoom: 7, padding: PADDING }),
    );
  });

  it("keeps the whole margin where the free map has room and shrinks it above a raised sheet", () => {
    expect(routeMargin(PADDING, { width: 1440, height: 900 })).toEqual({
      top: 56,
      bottom: 104,
      left: 32,
      right: 32,
    });
    const half = { top: 132, bottom: 585, left: 12, right: 12 };
    expect(routeMargin(half, { width: 390, height: 844 })).toEqual({
      top: 15,
      bottom: 28,
      left: 32,
      right: 32,
    });
    expect(routeMargin({ ...half, bottom: 700 }, { width: 390, height: 844 })).toMatchObject({
      top: 1,
      bottom: 3,
    });
    expect(routeMargin({ ...half, bottom: 800 }, { width: 390, height: 844 })).toMatchObject({
      top: 0,
      bottom: 0,
    });
    expect(routeMargin(half, undefined)).toEqual({ top: 56, bottom: 104, left: 32, right: 32 });
  });

  it("fits the route above a phone sheet at its half with the margin the free map can carry", () => {
    const half = { top: 132, bottom: 585, left: 12, right: 12 };
    const t = setup({ viewport: { width: 390, height: 844 }, routePadding: half });
    t.controller.showRoute(SELECTED, ROUTE);
    expect(t.map.cameraForBounds).toHaveBeenCalledWith(expect.anything(), {
      padding: { top: 15, bottom: 28, left: 32, right: 32 },
      maxZoom: 14,
    });
    expect(t.map.easeTo).toHaveBeenCalledTimes(1);
  });

  it("fits without a margin when the map says the route does not fit with one", () => {
    const t = setup({ cameras: [undefined, { center: [10, 49], zoom: 6 }] });
    t.controller.showRoute(SELECTED, ROUTE);
    expect(t.calls).toEqual(["setPadding", "cameraForBounds", "cameraForBounds", "easeTo"]);
    expect(t.map.cameraForBounds).toHaveBeenLastCalledWith(expect.anything(), {
      padding: { top: 0, bottom: 0, left: 0, right: 0 },
      maxZoom: 14,
    });
    expect(t.map.easeTo).toHaveBeenCalledWith(expect.objectContaining({ zoom: 6 }));
  });

  it("waits for the route when it is not known yet and fits once when it arrives", () => {
    const t = setup();
    t.controller.showRoute(SELECTED, undefined);
    expect(t.map.easeTo).not.toHaveBeenCalled();
    t.controller.frame(SELECTED, { legKey: "other", path: PATH }, false);
    expect(t.map.easeTo).not.toHaveBeenCalled();
    t.controller.frame(SELECTED, ROUTE, false);
    t.controller.frame(SELECTED, ROUTE, false);
    expect(t.map.easeTo).toHaveBeenCalledTimes(1);
  });

  it("ends Follow when it fits, and the fit itself turns the map north", () => {
    const t = setup();
    t.controller.setFollowing(true, SELECTED);
    t.frames(60 * 6);
    t.controller.showRoute(SELECTED, ROUTE);
    expect(t.onFollowEnd).toHaveBeenCalledTimes(1);
    expect(t.controller.isFollowing).toBe(false);
    t.frames(5);
    expect(t.map.easeTo).toHaveBeenCalledTimes(1);
  });

  it("does not let a Route pressed earlier end a Follow started since", () => {
    const t = setup();
    t.controller.showRoute(SELECTED, undefined);
    t.controller.setFollowing(true, SELECTED);
    t.controller.frame(SELECTED, ROUTE, false);
    expect(t.map.cameraForBounds).not.toHaveBeenCalled();
    expect(t.controller.isFollowing).toBe(true);
    expect(t.onFollowEnd).not.toHaveBeenCalled();
  });

  it("gives up quietly when the map has no camera for the bounds", () => {
    const t = setup({ camera: undefined });
    t.controller.showRoute(SELECTED, ROUTE);
    expect(t.map.easeTo).not.toHaveBeenCalled();
  });
});

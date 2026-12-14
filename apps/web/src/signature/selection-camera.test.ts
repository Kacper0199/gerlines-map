import { describe, expect, it, vi } from "vitest";
import {
  FOLLOW_PITCH,
  SELECT_MIN_ZOOM,
  SELECT_PITCH,
  TILT_MAX_PITCH,
} from "../map/camera-constants.ts";
import { CameraLimit, CameraOwnership } from "../map/camera-owner.ts";
import { TERRAIN_PITCH } from "../map/terrain/relief-control.ts";
import { SelectionCamera, type SignatureMap } from "./selection-camera.ts";

const PADDING = { top: 24, bottom: 72, left: 412, right: 248 };
const BEFORE_PADDING = { top: 24, bottom: 104, left: 424, right: 68 };
const TRAIN = { lon: 8.68, lat: 50.11, bearing: 90 };

function setup(
  over: {
    reduced?: boolean;
    tilt?: boolean;
    terrain?: boolean;
    pitch?: number;
    zoom?: number;
    /** The camera arrives where a move sends it; otherwise only the pitch a test sets changes. */
    travels?: boolean;
  } = {},
) {
  const state = {
    lng: 10,
    lat: 51,
    pitch: over.pitch ?? 0,
    zoom: over.zoom ?? 5.6,
    padding: BEFORE_PADDING,
    maxPitch: over.terrain ? 60 : 0,
    moving: false,
  };
  const calls: [string, unknown][] = [];
  let once: (() => void)[] = [];
  const setMaxPitch = vi.fn((pitch: number) => {
    state.maxPitch = pitch;
    calls.push(["setMaxPitch", pitch]);
  });
  const arrive = (options: unknown) => {
    if (!over.travels) return;
    const to = options as { center?: [number, number]; zoom?: number; padding?: typeof PADDING };
    if (to.center) [state.lng, state.lat] = to.center;
    state.zoom = to.zoom ?? state.zoom;
    state.padding = to.padding ?? state.padding;
  };
  const moves = (name: string) =>
    vi.fn((options: unknown) => {
      calls.push([name, options]);
      state.moving = true;
      arrive(options);
    });
  const map: SignatureMap = {
    getCenter: () => ({ lng: state.lng, lat: state.lat }),
    getZoom: () => state.zoom,
    getPitch: () => state.pitch,
    getPadding: () => state.padding,
    jumpTo: vi.fn((options) => {
      calls.push(["jumpTo", options]);
      arrive(options);
    }),
    easeTo: moves("easeTo"),
    flyTo: moves("flyTo"),
  };
  const owner = new CameraOwnership();
  const pitchLimit = new CameraLimit({
    rest: () => (over.terrain ? 60 : 0),
    value: () => state.pitch,
    apply: setMaxPitch,
    isMoving: () => state.moving,
    onceMoveEnd: (callback) => {
      once.push(callback);
      return () => {
        once = once.filter((entry) => entry !== callback);
      };
    },
    defer: (callback) => callback(),
  });
  const fade = vi.fn();
  const switches = { tilt: over.tilt ?? true };
  const camera = new SelectionCamera({
    map,
    owner,
    pitchLimit,
    viewport: () => ({ width: 1440, height: 900 }),
    padding: () => PADDING,
    reducedMotion: () => over.reduced ?? false,
    tilt: () => switches.tilt,
    terrain3d: () => over.terrain ?? false,
    endGesture: vi.fn(),
    fade,
    now: () => 5000,
    maxZoom: 17,
  });
  return {
    camera,
    map,
    owner,
    pitchLimit,
    state,
    calls,
    fade,
    setMaxPitch,
    switches,
    /** The move under way ends with the camera at `pitch`. */
    moveEnd(pitch: number) {
      state.pitch = pitch;
      state.moving = false;
      const due = once;
      once = [];
      for (const callback of due) callback();
    },
    waiting: () => once.length,
  };
}

describe("SelectionCamera.go", () => {
  it("takes the camera and lifts the pitch limit before it flies to the train tilted and closer in", () => {
    const t = setup();
    const flight = t.camera.go(TRAIN);
    expect(t.owner.owner).toBe("selection");
    expect(t.calls[0]).toEqual(["setMaxPitch", TILT_MAX_PITCH]);
    expect(t.map.flyTo).toHaveBeenCalledWith(
      expect.objectContaining({
        center: [8.68, 50.11],
        zoom: SELECT_MIN_ZOOM,
        pitch: SELECT_PITCH,
        padding: PADDING,
      }),
    );
    expect(flight.durationMs).toBeGreaterThanOrEqual(700);
    expect(flight.startedAt).toBe(5000);
    expect(flight.reachMetres).toBeGreaterThan(10_000);
  });

  it("eases for a train in the view", () => {
    const t = setup({ zoom: 13 });
    t.camera.go({ ...TRAIN, lon: 10.001, lat: 51.001 });
    expect(t.map.easeTo).toHaveBeenCalledWith(
      expect.objectContaining({ zoom: 13, pitch: SELECT_PITCH }),
    );
    expect(t.map.flyTo).not.toHaveBeenCalled();
  });

  it("cuts with a fade under reduced motion, and flies nowhere", () => {
    const t = setup({ reduced: true });
    const flight = t.camera.go(TRAIN);
    expect(flight.durationMs).toBe(0);
    expect(t.map.flyTo).not.toHaveBeenCalled();
    expect(t.map.easeTo).not.toHaveBeenCalled();
    expect(t.map.jumpTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [8.68, 50.11], pitch: SELECT_PITCH }),
    );
    expect(t.fade).toHaveBeenCalledTimes(1);
  });

  it("leaves the pitch alone when the tilt is switched off", () => {
    const t = setup({ tilt: false });
    t.camera.go(TRAIN);
    expect(t.setMaxPitch).not.toHaveBeenCalled();
    expect(t.map.flyTo).toHaveBeenCalledWith(expect.objectContaining({ pitch: 0 }));
  });

  it("shifts the train off the middle of the free area for a north or south heading", () => {
    const t = setup();
    t.camera.go({ ...TRAIN, bearing: 0 });
    const options = (t.map.flyTo as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(options.padding.top).toBeGreaterThan(PADDING.top);
  });

  it("keeps a higher limit a line holds and flies to its own pitch under it", () => {
    const t = setup({ pitch: 62 });
    t.pitchLimit.hold("line", 68);
    t.camera.go(TRAIN);
    expect(t.state.maxPitch).toBe(68);
    expect(t.map.flyTo).toHaveBeenCalledWith(expect.objectContaining({ pitch: TILT_MAX_PITCH }));
  });
});

describe("SelectionCamera.release", () => {
  it("eases back to a flat map after a selection tilted it, then drops the pitch limit", () => {
    const t = setup();
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.release();
    expect(t.owner.owner).toBe("free");
    expect(t.map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ pitch: 0, duration: 600 }),
    );
    expect(t.state.maxPitch).toBe(TILT_MAX_PITCH);
    t.moveEnd(0);
    expect(t.setMaxPitch).toHaveBeenLastCalledWith(0);
  });

  it("goes back to the tilt the relief had before the selection", () => {
    const t = setup({ terrain: true, pitch: 50 });
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.release();
    expect(t.map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ pitch: 50 }));
    expect(t.waiting()).toBe(0);
    expect(t.state.maxPitch).toBe(60);
  });

  it("does nothing when no selection tilted the map", () => {
    const t = setup();
    t.camera.release();
    expect(t.map.easeTo).not.toHaveBeenCalled();
  });

  it("keeps the pitch the map had before the first selection across a change of train", () => {
    const t = setup();
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.go({ ...TRAIN, lon: 9 });
    t.camera.release();
    expect(t.map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ pitch: 0 }));
  });

  it("does not drop the pitch limit when another selection tilted the map again meanwhile", () => {
    const t = setup();
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.release();
    t.camera.go({ ...TRAIN, lon: 9 });
    t.setMaxPitch.mockClear();
    t.moveEnd(0);
    expect(t.setMaxPitch).not.toHaveBeenCalled();
    expect(t.waiting()).toBe(0);
  });

  it("cuts the pitch back under reduced motion", () => {
    const t = setup({ reduced: true });
    t.camera.go(TRAIN);
    t.state.pitch = SELECT_PITCH;
    t.camera.release();
    expect(t.map.easeTo).not.toHaveBeenCalled();
    expect(t.map.jumpTo).toHaveBeenLastCalledWith({ pitch: 0, bearing: 0 });
  });
});

describe("SelectionCamera.release and the view before the selection", () => {
  const BACK = {
    center: [10, 51],
    zoom: 5.6,
    pitch: 0,
    bearing: 0,
    padding: BEFORE_PADDING,
    duration: 900,
    essential: true,
  };

  it("returns an untouched map to the view it had before the selection, in one move", () => {
    const t = setup({ travels: true });
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.state.zoom = 17;
    (t.map.easeTo as ReturnType<typeof vi.fn>).mockClear();
    t.camera.release();
    expect(t.map.easeTo).toHaveBeenCalledTimes(1);
    expect(t.map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining(BACK));
    expect(t.state.maxPitch).toBe(TILT_MAX_PITCH);
    t.moveEnd(0);
    expect(t.setMaxPitch).toHaveBeenLastCalledWith(0);
  });

  it("returns there with the tilt switched off too", () => {
    const t = setup({ travels: true, tilt: false });
    t.camera.go(TRAIN);
    t.camera.release();
    expect(t.map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining(BACK));
  });

  it("keeps the view of before the first selection across a change of train", () => {
    const t = setup({ travels: true });
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.go({ ...TRAIN, lon: 9 });
    t.camera.release();
    expect(t.map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining(BACK));
  });

  it("leaves a map the reader moved where it is, flat, and only stands back from street level", () => {
    const t = setup({ travels: true });
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.moved();
    t.state.zoom = 18.4;
    t.camera.release();
    const out = (t.map.easeTo as ReturnType<typeof vi.fn>).mock.lastCall?.[0];
    expect(out).toMatchObject({ zoom: 15, pitch: 0, bearing: 0, duration: 900 });
    expect(out).not.toHaveProperty("center");
  });

  it("only lays a moved map flat when it is not closer than the zoom it is left at", () => {
    const t = setup({ travels: true });
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.moved();
    t.state.zoom = 13;
    t.camera.release();
    const out = (t.map.easeTo as ReturnType<typeof vi.fn>).mock.lastCall?.[0];
    expect(out).toMatchObject({ pitch: 0, bearing: 0, duration: 600 });
    expect(out).not.toHaveProperty("zoom");
  });

  it("does not take a moved map further out than it stood before the selection", () => {
    const t = setup({ travels: true, zoom: 16.5 });
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.moved();
    t.state.zoom = 19;
    t.camera.release();
    expect(t.map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ zoom: 16.5 }));
  });

  it("forgets a move by hand with the selection it was made in", () => {
    const t = setup({ travels: true });
    t.camera.moved();
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.release();
    expect(t.map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining(BACK));
    t.moveEnd(0);
    t.camera.go(TRAIN);
    t.camera.moved();
    t.camera.release();
    t.state.lng = 9.2;
    t.camera.go(TRAIN);
    t.camera.release();
    expect(t.map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [9.2, 50.11], zoom: 11.5, duration: 900 }),
    );
  });

  it("returns to the same view when a train is selected while the map is on its way back", () => {
    const t = setup({ travels: true });
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.release();
    t.state.lng = 9.4;
    t.state.zoom = 9;
    t.camera.go({ ...TRAIN, lon: 9 });
    t.camera.release();
    expect(t.map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining(BACK));
  });

  it("cuts back under reduced motion", () => {
    const t = setup({ travels: true, reduced: true });
    t.camera.go(TRAIN);
    t.state.pitch = SELECT_PITCH;
    t.camera.release();
    expect(t.map.easeTo).not.toHaveBeenCalled();
    expect(t.map.jumpTo).toHaveBeenLastCalledWith({
      center: [10, 51],
      zoom: 5.6,
      padding: BEFORE_PADDING,
      pitch: 0,
      bearing: 0,
    });
  });

  it("moves nothing when a line gets the camera back", () => {
    const t = setup({ travels: true, pitch: 62 });
    t.owner.take("line");
    t.pitchLimit.hold("line", 68);
    t.camera.go(TRAIN);
    t.moveEnd(TILT_MAX_PITCH);
    (t.map.easeTo as ReturnType<typeof vi.fn>).mockClear();
    t.camera.release();
    expect(t.map.easeTo).not.toHaveBeenCalled();
    expect(t.map.jumpTo).not.toHaveBeenCalled();
  });
});

describe("SelectionCamera and a line that took the camera", () => {
  it("does not lay the map flat on the way out of a train opened from a line, before the line flies again", () => {
    const t = setup({ pitch: 62 });
    t.owner.take("line");
    t.pitchLimit.hold("line", 68);
    t.camera.go(TRAIN);
    t.moveEnd(TILT_MAX_PITCH);
    (t.map.easeTo as ReturnType<typeof vi.fn>).mockClear();
    t.camera.release();
    expect(t.map.easeTo).not.toHaveBeenCalled();
    expect(t.map.jumpTo).not.toHaveBeenCalled();
    expect(t.owner.owner).toBe("line");
    expect(t.state.maxPitch).toBe(68);
  });

  it("leaves the camera of a line alone when the selection ends after the line flew", () => {
    const t = setup();
    t.pitchLimit.hold("line", 68);
    t.camera.go(TRAIN);
    t.moveEnd(TILT_MAX_PITCH);
    t.owner.take("line");
    (t.map.easeTo as ReturnType<typeof vi.fn>).mockClear();
    t.camera.release();
    expect(t.map.easeTo).not.toHaveBeenCalled();
    expect(t.map.jumpTo).not.toHaveBeenCalled();
    expect(t.owner.owner).toBe("line");
    t.moveEnd(62);
    expect(t.state.maxPitch).toBe(68);
    expect(t.camera.holdsTilt).toBe(false);
  });

  it("does not lay the map flat when the line flies while the tilt back is under way", () => {
    const t = setup();
    t.pitchLimit.hold("line", 68);
    t.camera.go(TRAIN);
    t.moveEnd(TILT_MAX_PITCH);
    t.camera.release();
    t.owner.take("line");
    t.moveEnd(40);
    t.state.moving = true;
    t.moveEnd(62);
    expect(t.state.maxPitch).toBe(68);
    expect(t.setMaxPitch).not.toHaveBeenCalledWith(0);
  });

  it("does not flatten a line's camera when the tilt is switched off, and keeps a selection's own", () => {
    const line = setup();
    line.camera.go(TRAIN);
    line.moveEnd(SELECT_PITCH);
    line.owner.take("line");
    (line.map.easeTo as ReturnType<typeof vi.fn>).mockClear();
    line.camera.flatten();
    expect(line.map.easeTo).not.toHaveBeenCalled();
    const own = setup();
    own.camera.go(TRAIN);
    own.moveEnd(SELECT_PITCH);
    own.camera.flatten();
    expect(own.map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ pitch: 0 }));
    expect(own.owner.owner).toBe("selection");
  });
});

describe("SelectionCamera interruptions", () => {
  it("drops the pitch limit whatever the pitch when an interrupted tilt-back ends", () => {
    const t = setup();
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.release();
    t.moveEnd(30);
    expect(t.setMaxPitch).toHaveBeenLastCalledWith(0);
  });

  it("does not keep a tilt the switch was turned off for when a selection follows an interrupted tilt-back", () => {
    const t = setup();
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.switches.tilt = false;
    t.camera.flatten();
    t.state.pitch = 25;
    t.camera.go(TRAIN);
    expect(t.map.flyTo).toHaveBeenLastCalledWith(expect.objectContaining({ pitch: 0 }));
    t.moveEnd(0);
    expect(t.setMaxPitch).toHaveBeenLastCalledWith(0);
  });

  it("returns Terrain 3D to the pitch of the relief, not to the pitch saved before it was on", () => {
    const t = setup({ terrain: true, pitch: 0 });
    t.camera.go(TRAIN);
    t.moveEnd(SELECT_PITCH);
    t.camera.release();
    expect(t.map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ pitch: TERRAIN_PITCH }),
    );
  });

  it("keeps the relief pitch with the tilt off", () => {
    const t = setup({ terrain: true, pitch: 50, tilt: false });
    t.camera.go(TRAIN);
    expect(t.map.flyTo).toHaveBeenCalledWith(expect.objectContaining({ pitch: TERRAIN_PITCH }));
  });

  it("says whether a selection holds the tilt", () => {
    const t = setup();
    expect(t.camera.holdsTilt).toBe(false);
    t.camera.go(TRAIN);
    expect(t.camera.holdsTilt).toBe(true);
    t.camera.release();
    expect(t.camera.holdsTilt).toBe(false);
  });

  it("keeps the camera north up", () => {
    const t = setup();
    t.camera.go(TRAIN);
    expect(t.map.flyTo).toHaveBeenCalledWith(expect.objectContaining({ bearing: 0 }));
  });

  it("skips the fade of a cut when the camera is already there", () => {
    const t = setup({ reduced: true, zoom: SELECT_MIN_ZOOM, pitch: SELECT_PITCH });
    t.camera.go({ lon: 10, lat: 51, bearing: 90 });
    expect(t.fade).not.toHaveBeenCalled();
    const far = setup({ reduced: true, zoom: SELECT_MIN_ZOOM, pitch: SELECT_PITCH });
    far.camera.go({ lon: 10.2, lat: 51, bearing: 90 });
    expect(far.fade).toHaveBeenCalledTimes(1);
  });
});

describe("SelectionCamera follow and route helpers", () => {
  it("gives Follow its own pitch and lifts the limit", () => {
    const t = setup();
    expect(t.camera.holdFollowPitch()).toBe(FOLLOW_PITCH);
    expect(t.setMaxPitch).toHaveBeenCalledWith(TILT_MAX_PITCH);
  });

  it("gives Follow nothing when the tilt is off, unless the view asks for it whatever the switch says", () => {
    const t = setup({ tilt: false });
    expect(t.camera.holdFollowPitch()).toBeUndefined();
    expect(t.camera.holdsTilt).toBe(false);
    expect(t.camera.holdFollowPitch(true)).toBe(FOLLOW_PITCH);
    expect(t.camera.holdsTilt).toBe(true);
  });

  it("flattens the map for Route unless the relief is tilted", () => {
    expect(setup().camera.routePitch()).toBe(0);
    expect(setup({ terrain: true }).camera.routePitch()).toBeUndefined();
  });
});

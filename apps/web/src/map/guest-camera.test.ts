import { describe, expect, it, vi } from "vitest";
import { CameraLimit, CameraOwnership } from "./camera-owner.ts";
import { FollowController } from "./follow-controller.ts";
import { GUEST_MAX_PITCH, type GuestCamera, GuestFlights } from "./guest-camera.ts";

const LINE: GuestCamera = {
  center: [11.5, 48.1],
  zoom: 9.4,
  bearing: -72,
  pitch: 62,
  offset: [178, -40],
};
const CARD = { top: 24, bottom: 104, left: 424, right: 68 };
const NONE = { top: 0, bottom: 0, left: 0, right: 0 };
const BOUNDS: [[number, number], [number, number]] = [
  [8, 48],
  [13, 52],
];

interface Move {
  readonly kind: "easeTo" | "fitBounds";
  readonly options: Record<string, unknown>;
}

/** A map that keeps what MapLibre keeps: the pose, the padding of the last move, its limits, and one move at a time. */
function world(over: { terrain?: boolean; reduced?: boolean } = {}) {
  const state = {
    pitch: over.terrain ? 50 : 0,
    bearing: 0,
    zoom: 6,
    padding: NONE,
    maxPitch: over.terrain ? 60 : 0,
    maxZoom: 17,
    moving: false,
  };
  const moves: Move[] = [];
  let pending: Record<string, unknown> | undefined;
  let handlers: (() => void)[] = [];
  const fire = () => {
    const due = handlers;
    handlers = [];
    for (const handler of due) handler();
  };
  const arrive = () => {
    const to = pending ?? {};
    pending = undefined;
    state.moving = false;
    if (typeof to.pitch === "number") state.pitch = Math.min(to.pitch, state.maxPitch);
    if (typeof to.bearing === "number") state.bearing = to.bearing;
    if (typeof to.zoom === "number") state.zoom = Math.min(to.zoom, state.maxZoom);
    if (to.padding) state.padding = to.padding as typeof NONE;
    fire();
  };
  const start = (kind: Move["kind"], options: Record<string, unknown>) => {
    if (state.moving) {
      pending = undefined;
      state.moving = false;
      fire();
    }
    moves.push({ kind, options });
    pending = options;
    state.moving = true;
    if (options.duration === 0) arrive();
  };
  const onceMoveEnd = (callback: () => void) => {
    handlers.push(callback);
    return () => {
      handlers = handlers.filter((entry) => entry !== callback);
    };
  };
  const deferred: (() => void)[] = [];
  const limit = (axis: "pitch" | "zoom", rest: () => number) =>
    new CameraLimit({
      rest,
      value: () => state[axis],
      apply: (value) => {
        if (axis === "pitch") {
          state.maxPitch = value;
          state.pitch = Math.min(state.pitch, value);
        } else {
          state.maxZoom = value;
          state.zoom = Math.min(state.zoom, value);
        }
      },
      isMoving: () => state.moving,
      onceMoveEnd,
      defer: (callback) => deferred.push(callback),
    });
  const owner = new CameraOwnership();
  const pitchLimit = limit("pitch", () => (over.terrain ? 60 : 0));
  const zoomLimit = limit("zoom", () => 17);
  const onFollowEnd = vi.fn();
  const follow = new FollowController({
    map: {
      jumpTo: (options) => {
        const jump = options as { zoom: number; bearing: number; pitch: number };
        state.zoom = jump.zoom;
        state.bearing = jump.bearing;
        state.pitch = jump.pitch;
        state.padding = (options as { padding: typeof NONE }).padding;
      },
      easeTo: (options) => start("easeTo", options),
      setPadding: vi.fn(),
      cameraForBounds: () => undefined,
      isMoving: () => state.moving,
      pose: () => ({
        lng: 11,
        lat: 48,
        zoom: state.zoom,
        bearing: state.bearing,
        pitch: state.pitch,
        padding: state.padding,
      }),
    },
    padding: () => CARD,
    followPitch: () => 60,
    maxZoom: 17,
    liftZoomLimit: (lifted) => {
      if (lifted) zoomLimit.hold("follow", 18.5);
      else zoomLimit.drop("follow");
    },
    flightMs: (ms) => (over.reduced ? 0 : ms),
    endGesture: vi.fn(),
    onFollowEnd,
    now: () => clock.now,
  });
  const clock = { now: 1000 };
  const begin = vi.fn();
  const guests = new GuestFlights({
    map: {
      getBearing: () => state.bearing,
      getPitch: () => state.pitch,
      easeTo: (options) => start("easeTo", options),
      fitBounds: (_bounds, options) => start("fitBounds", options),
    },
    owner,
    pitchLimit,
    terrain3d: () => over.terrain ?? false,
    terrainPitch: 50,
    flightMs: (ms) => (over.reduced ? 0 : ms),
    begin,
    handOver: () => follow.handOver(),
  });
  return {
    state,
    moves,
    owner,
    pitchLimit,
    zoomLimit,
    follow,
    onFollowEnd,
    guests,
    begin,
    start,
    waiting: () => handlers.length,
    /** The move under way reaches its end, and what waited for the code around it runs. */
    arrive() {
      arrive();
      for (const callback of deferred.splice(0)) callback();
    },
    settle() {
      for (const callback of deferred.splice(0)) callback();
    },
    followFrames(count: number, selected = true) {
      for (let i = 0; i < count; i += 1) {
        clock.now += 1000 / 60;
        follow.frame(
          selected ? { lon: 11, lat: 48, vertex: 1, legKey: "1/1", bearing: 90 } : null,
          undefined,
          false,
        );
      }
    },
  };
}

describe("GuestFlights.fly", () => {
  it("takes the camera, lifts the pitch limit and eases to the line with no padding left on the map", () => {
    const t = world();
    t.state.padding = CARD;
    t.guests.fly(LINE);
    expect(t.begin).toHaveBeenCalledTimes(1);
    expect(t.owner.owner).toBe("line");
    expect(t.state.maxPitch).toBe(GUEST_MAX_PITCH);
    expect(t.moves.at(-1)?.options).toMatchObject({
      center: [11.5, 48.1],
      zoom: 9.4,
      bearing: -72,
      pitch: 62,
      offset: [178, -40],
      padding: NONE,
      duration: 1400,
    });
    t.arrive();
    expect(t.state.padding).toEqual(NONE);
    expect(t.state.pitch).toBe(62);
  });

  it("turns north and lies flat when the line closes, and only then lets the limit fall", () => {
    const t = world();
    t.guests.fly(LINE);
    t.arrive();
    t.guests.fly(null);
    expect(t.owner.owner).toBe("free");
    expect(t.moves.at(-1)?.options).toMatchObject({ bearing: 0, pitch: 0, duration: 600 });
    expect(t.state.maxPitch).toBe(GUEST_MAX_PITCH);
    t.arrive();
    expect(t.state.maxPitch).toBe(0);
    expect(t.waiting()).toBe(0);
  });

  it("goes back to the tilt of the relief", () => {
    const t = world({ terrain: true });
    t.guests.fly(LINE);
    t.arrive();
    t.guests.fly(null);
    expect(t.moves.at(-1)?.options).toMatchObject({ bearing: 0, pitch: 50 });
    t.arrive();
    expect(t.state.maxPitch).toBe(60);
  });

  it("leaves no handler behind when the way back is a cut, so the next line stays tilted", () => {
    const t = world({ reduced: true });
    t.guests.fly(LINE);
    t.guests.fly(null);
    expect(t.waiting()).toBe(0);
    expect(t.state.maxPitch).toBe(0);
    t.guests.fly(LINE);
    t.settle();
    expect(t.state.pitch).toBe(62);
    expect(t.state.maxPitch).toBe(GUEST_MAX_PITCH);
  });

  it("does not move a camera that a selection has when the line closes", () => {
    const t = world();
    t.guests.fly(LINE);
    t.arrive();
    t.owner.take("selection");
    t.pitchLimit.hold("selection", 60);
    t.state.pitch = 55;
    const moves = t.moves.length;
    t.guests.fly(null);
    expect(t.moves).toHaveLength(moves);
    expect(t.owner.owner).toBe("selection");
    expect(t.state.maxPitch).toBe(60);
  });
});

describe("a line that comes back after a train", () => {
  function trainOverLine(t: ReturnType<typeof world>) {
    t.guests.fly(LINE);
    t.arrive();
    t.owner.take("selection");
    t.pitchLimit.hold("selection", 60);
    t.start("easeTo", { pitch: 55, bearing: 0, padding: CARD, duration: 900 });
    t.arrive();
  }
  /** What `SelectionCamera.release` does to the map when the camera is still its own. */
  function release(t: ReturnType<typeof world>) {
    if (t.owner.leave("selection", "follow")) {
      t.start("easeTo", { pitch: 0, bearing: 0, duration: 600 });
    }
    t.pitchLimit.drop("selection");
  }

  it("stands tilted when the selection let go first and the line flew into its way back", () => {
    const t = world();
    trainOverLine(t);
    release(t);
    t.guests.fly(LINE);
    t.settle();
    t.arrive();
    expect(t.state.pitch).toBe(62);
    expect(t.state.bearing).toBe(-72);
    expect(t.state.maxPitch).toBe(GUEST_MAX_PITCH);
    expect(t.state.padding).toEqual(NONE);
  });

  it("stands tilted when the line flew first and the selection let go after it", () => {
    const t = world();
    trainOverLine(t);
    t.guests.fly(LINE);
    release(t);
    t.settle();
    t.arrive();
    expect(t.moves.at(-1)?.options).toMatchObject({ bearing: -72, pitch: 62 });
    expect(t.state.pitch).toBe(62);
    expect(t.state.maxPitch).toBe(GUEST_MAX_PITCH);
  });

  it("is not turned north by a Follow that ended with the selection, and the zoom limit falls after the flight", () => {
    const t = world();
    trainOverLine(t);
    t.owner.take("follow");
    t.follow.setFollowing(true, null);
    t.followFrames(60 * 8);
    expect(t.state.zoom).toBeGreaterThan(17);
    expect(t.state.maxZoom).toBe(18.5);
    t.follow.reset();
    release(t);
    t.guests.fly(LINE);
    t.settle();
    expect(t.state.maxZoom).toBe(18.5);
    t.followFrames(30, false);
    t.arrive();
    t.followFrames(30, false);
    expect(t.moves.at(-1)?.options).toMatchObject({ bearing: -72, pitch: 62 });
    expect(t.state.bearing).toBe(-72);
    expect(t.state.zoom).toBe(9.4);
    expect(t.state.maxZoom).toBe(17);
  });

  it("ends a Follow that is still on when the line flies", () => {
    const t = world();
    trainOverLine(t);
    t.follow.setFollowing(true, null);
    t.followFrames(60 * 8);
    t.guests.fly(LINE);
    expect(t.follow.isFollowing).toBe(false);
    expect(t.onFollowEnd).toHaveBeenCalledTimes(1);
    t.followFrames(30);
    t.arrive();
    expect(t.state.bearing).toBe(-72);
    expect(t.state.maxZoom).toBe(17);
  });
});

describe("GuestFlights.fit", () => {
  const FIT = {
    padding: { top: 56, bottom: 120, left: 868, right: 100 },
    maxZoom: 12,
    durationMs: 900,
  };

  it("fits inside its own padding whatever padding a train left on the map, north up and flat", () => {
    const t = world();
    t.state.padding = CARD;
    t.guests.fit(BOUNDS, FIT);
    expect(t.owner.owner).toBe("journey");
    const fit = t.moves.at(-1);
    expect(fit?.kind).toBe("fitBounds");
    expect(fit?.options).toEqual({
      padding: FIT.padding,
      absolutePadding: true,
      maxZoom: 12,
      bearing: 0,
      pitch: 0,
      duration: 900,
    });
  });

  it("keeps the tilt of the relief", () => {
    const t = world({ terrain: true });
    t.guests.fit(BOUNDS, FIT);
    expect(t.moves.at(-1)?.options).not.toHaveProperty("pitch");
  });

  it("ends Follow and its way back north", () => {
    const t = world();
    t.follow.setFollowing(true, null);
    t.followFrames(60 * 8);
    t.follow.reset();
    t.guests.fit(BOUNDS, FIT);
    const moves = t.moves.length;
    t.followFrames(30, false);
    t.arrive();
    t.followFrames(30, false);
    expect(t.moves).toHaveLength(moves);
    expect(t.state.maxZoom).toBe(17);
  });

  it("gives the camera up without a move when the journey goes, unless another owner has it", () => {
    const t = world();
    t.guests.fit(BOUNDS, FIT);
    t.arrive();
    const moves = t.moves.length;
    t.guests.leaveFit();
    expect(t.owner.owner).toBe("free");
    t.owner.take("selection");
    t.guests.leaveFit();
    expect(t.owner.owner).toBe("selection");
    expect(t.moves).toHaveLength(moves);
  });
});

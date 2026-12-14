import { describe, expect, it } from "vitest";
import { type ChasePose, ChaseRig, type ChaseTarget, Spring, shortestTurn } from "./chase-rig.ts";

const PADDING = { top: 24, bottom: 104, left: 424, right: 68 };
const FRAME = 1 / 60;

function target(over: Partial<ChaseTarget> = {}): ChaseTarget {
  return { lng: 9.7, lat: 52.4, zoom: 16, bearing: 0, pitch: 60, padding: PADDING, ...over };
}

function pose(over: Partial<ChasePose> = {}): ChasePose {
  return { lng: 9.7, lat: 52.4, zoom: 11.5, bearing: 0, pitch: 55, padding: PADDING, ...over };
}

function between(value: number, a: number, b: number): boolean {
  return value >= Math.min(a, b) && value <= Math.max(a, b);
}

type Padding = ChaseTarget["padding"];

/** What of a frame lies outside the way from the seeded padding and zoom to the wanted ones. */
function outsideTheWay(
  now: ChasePose,
  from: Padding,
  to: Padding,
  zoom: { from: number; to: number },
): string[] {
  const sides = ["top", "bottom", "left", "right"] as const;
  const found = sides
    .filter((side) => !between(now.padding[side], from[side], to[side]))
    .map((side) => `${side} ${now.padding[side]} outside ${from[side]} to ${to[side]}`);
  if (!between(now.zoom, zoom.from, zoom.to)) {
    found.push(`zoom ${now.zoom} outside ${zoom.from} to ${zoom.to}`);
  }
  return found;
}

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

describe("Spring", () => {
  it("reaches its target without passing it, from rest", () => {
    const spring = new Spring(0);
    let highest = 0;
    for (let i = 0; i < 600; i += 1) {
      highest = Math.max(highest, spring.step(10, 4, FRAME));
    }
    expect(highest).toBeLessThanOrEqual(10);
    expect(spring.value).toBeCloseTo(10, 4);
  });

  it("starts gently: the first frame covers far less than an even pace would", () => {
    const spring = new Spring(0);
    const first = spring.step(10, 4, FRAME);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(10 * FRAME * 0.5);
  });

  it("ends in the same place whatever the frame rate", () => {
    const fine = new Spring(2);
    const coarse = new Spring(2);
    for (let i = 0; i < 120; i += 1) fine.step(7, 3, 1 / 120);
    for (let i = 0; i < 30; i += 1) coarse.step(7, 3, 1 / 30);
    expect(coarse.value).toBeCloseTo(fine.value, 6);
  });

  it("stays put when it rests at its target", () => {
    const spring = new Spring(5);
    expect(spring.step(5, 4, FRAME)).toBe(5);
  });

  it("takes no speed from a step of no time, where the sum of its target and its distance rounds off its place", () => {
    const before = 22.0123;
    const target = 84.77;
    expect(target + (before - target)).not.toBe(before);
    const spring = new Spring(before);
    expect(spring.step(target, 5, 0, 600)).toBe(before);
    expect(spring.velocity).toBe(0);
    let lowest = before;
    for (let i = 0; i < 60; i += 1) lowest = Math.min(lowest, spring.step(target, 5, FRAME, 600));
    expect(lowest).toBe(before);
  });

  it("neither moves nor speeds up in a step of no time", () => {
    for (const dt of [0, -0.02]) {
      const spring = new Spring(3);
      spring.velocity = 2;
      expect(spring.step(9, 4, dt, 600)).toBe(3);
      expect(spring.velocity).toBe(2);
    }
  });
});

describe("shortestTurn", () => {
  it("turns the short way round", () => {
    expect(shortestTurn(350, 10)).toBe(20);
    expect(shortestTurn(10, 350)).toBe(-20);
    expect(shortestTurn(-170, 170)).toBe(-20);
    expect(shortestTurn(725, 5)).toBe(0);
  });
});

describe("ChaseRig", () => {
  it("starts where the camera stands, so engaging moves nothing in the first frame", () => {
    const rig = new ChaseRig();
    const from = pose({ lng: 9.71, lat: 52.41, bearing: 0, zoom: 11.5 });
    rig.seed(from, target({ bearing: 90 }));
    const first = rig.step(target({ bearing: 90 }), FRAME);
    expect(Math.abs(first.lng - from.lng)).toBeLessThan(1e-4);
    expect(Math.abs(first.zoom - from.zoom)).toBeLessThan(0.02);
    expect(Math.abs(first.bearing - from.bearing)).toBeLessThan(0.1);
    expect(Math.abs(first.pitch - from.pitch)).toBeLessThan(0.05);
  });

  it("settles on the train, at the wanted zoom, pitch and heading", () => {
    const rig = new ChaseRig();
    rig.seed(pose({ lng: 9.75, lat: 52.38 }), target({ bearing: 120 }));
    let last = pose();
    for (let i = 0; i < 60 * 14; i += 1) last = rig.step(target({ bearing: 120 }), FRAME);
    expect(last.lng).toBeCloseTo(9.7, 6);
    expect(last.lat).toBeCloseTo(52.4, 6);
    expect(last.zoom).toBeCloseTo(16, 3);
    expect(last.pitch).toBeCloseTo(60, 3);
    expect(last.bearing).toBeCloseTo(120, 2);
  });

  it("keeps a settled camera exactly on a moving train: no lag behind it", () => {
    const rig = new ChaseRig();
    rig.seed(pose({ zoom: 16, pitch: 60 }), target());
    let lng = 9.7;
    for (let i = 0; i < 600; i += 1) {
      lng += 0.00002;
      const now = rig.step(target({ lng }), FRAME);
      expect(now.lng).toBeCloseTo(lng, 9);
    }
  });

  it("turns through north the short way when the heading crosses it", () => {
    const rig = new ChaseRig();
    rig.seed(pose({ bearing: 170, zoom: 16, pitch: 60 }), target({ bearing: 170 }));
    let previous = 170;
    for (let i = 0; i < 60 * 8; i += 1) {
      const now = rig.step(target({ bearing: -170 }), FRAME);
      const turned = shortestTurn(previous, now.bearing);
      expect(turned).toBeGreaterThanOrEqual(-1e-9);
      expect(now.bearing).toBeGreaterThan(-180.0001);
      expect(now.bearing).toBeLessThanOrEqual(180);
      previous = now.bearing;
    }
    expect(shortestTurn(previous, -170)).toBeCloseTo(0, 1);
  });

  it("never steps the bearing by more than a fraction of a degree a frame when the heading flips", () => {
    const rig = new ChaseRig();
    rig.seed(pose({ bearing: 10, zoom: 16, pitch: 60 }), target({ bearing: 10 }));
    let previous = 10;
    let largest = 0;
    for (let i = 0; i < 60 * 10; i += 1) {
      const now = rig.step(target({ bearing: 190 }), FRAME);
      largest = Math.max(largest, Math.abs(shortestTurn(previous, now.bearing)));
      previous = now.bearing;
    }
    expect(largest).toBeLessThan(1.6);
    expect(Math.abs(shortestTurn(previous, 190))).toBeLessThan(0.5);
  });

  it("moves the padding with the camera instead of stepping it", () => {
    const rig = new ChaseRig();
    rig.seed(pose({ zoom: 16, pitch: 60 }), target());
    const taller = { ...PADDING, bottom: 420 };
    const first = rig.step(target({ padding: taller }), FRAME);
    expect(first.padding.bottom - PADDING.bottom).toBeLessThan(8);
    let last = first;
    for (let i = 0; i < 60 * 4; i += 1) last = rig.step(target({ padding: taller }), FRAME);
    expect(last.padding.bottom).toBeCloseTo(420, 1);
  });

  it("engages without a kick: the frame it is seeded in takes no time and leaves every spring at rest (seeded runs)", () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const next = random(seed);
      const span = () => Math.round(next() * 600_000) / 1000;
      const from = { top: span(), bottom: span(), left: span(), right: span() };
      const to = { top: span(), bottom: span(), left: span(), right: span() };
      const zoom = { from: 4 + next() * 12, to: 4 + next() * 12 };
      const rig = new ChaseRig();
      rig.seed(pose({ zoom: zoom.from, padding: from }), target());
      const wanted = target({ zoom: zoom.to, padding: to });
      const first = rig.step(wanted, 0);
      expect(first.padding).toEqual(from);
      expect(first.zoom).toBe(zoom.from);
      const outside: string[] = [];
      for (let i = 0; i < 60 * 3 && outside.length < 20; i += 1) {
        outside.push(
          ...outsideTheWay(rig.step(wanted, FRAME), from, to, zoom).map((f) => `frame ${i}, ${f}`),
        );
      }
      expect(outside, `seed ${seed}`).toEqual([]);
    }
  });

  it("cuts to the target at once when asked to (reduced motion)", () => {
    const rig = new ChaseRig();
    rig.seed(pose({ lng: 9.9 }), target());
    const cut = rig.step(target({ bearing: 45 }), FRAME, true);
    expect(cut).toMatchObject({ lng: 9.7, lat: 52.4, zoom: 16, bearing: 45, pitch: 60 });
  });

  it("has no jump between two frames, whatever the train and the wanted view do (seeded runs)", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const next = random(seed);
      const rig = new ChaseRig();
      let wanted = target({ bearing: next() * 360 - 180, zoom: 14 + next() * 3 });
      let now = pose({
        lng: 9.7 + (next() - 0.5) * 0.2,
        lat: 52.4 + (next() - 0.5) * 0.2,
        zoom: 9 + next() * 6,
        bearing: 0,
        pitch: next() * 55,
      });
      rig.seed(now, wanted);
      let steps = 0;
      for (let i = 0; i < 900; i += 1) {
        const dt = FRAME * (0.5 + next() * 2.5);
        wanted = wander(wanted, next, dt / FRAME);
        const after = rig.step(wanted, dt);
        if (isStep(now, after, dt / FRAME)) steps += 1;
        now = after;
      }
      expect(steps, `seed ${seed}`).toBe(0);
    }
  });
});

const METRES_PER_DEGREE = 111_195;

function metresApart(a: { lng: number; lat: number }, b: { lng: number; lat: number }): number {
  const east = (b.lng - a.lng) * Math.cos((52.4 * Math.PI) / 180);
  return Math.hypot(east, b.lat - a.lat) * METRES_PER_DEGREE;
}

/** A rig settled on a train that runs north at `metresPerFrame`; `run` moves the train on and returns the camera. */
function running(metresPerFrame: number) {
  const rig = new ChaseRig();
  let lat = 52.4;
  rig.seed(pose({ zoom: 16, pitch: 60 }), target());
  const run = (jumpM = 0, dt = FRAME, gapS = dt) => {
    lat += ((metresPerFrame * dt) / FRAME + jumpM) / METRES_PER_DEGREE;
    return { camera: rig.step(target({ lat }), dt, false, gapS), train: target({ lat }) };
  };
  for (let i = 0; i < 120; i += 1) run();
  return run;
}

describe("ChaseRig when the train jumps", () => {
  it("glides to a train that jumped 170 m at a terminus instead of cutting to it", () => {
    const run = running(0.5);
    const before = run();
    const jumped = run(170);
    expect(metresApart(before.camera, jumped.camera)).toBeLessThan(1);
    expect(metresApart(jumped.camera, jumped.train)).toBeGreaterThan(169);
    let last = jumped;
    let largest = 0;
    for (let i = 0; i < 60 * 5; i += 1) {
      const next = run();
      largest = Math.max(largest, metresApart(last.camera, next.camera));
      last = next;
    }
    expect(largest).toBeLessThan(2.5);
    expect(metresApart(last.camera, last.train)).toBeLessThan(1);
  });

  it("stays locked on a train that jumps further than 600 m", () => {
    const run = running(0.5);
    const jumped = run(900);
    expect(metresApart(jumped.camera, jumped.train)).toBeLessThan(0.01);
  });

  it("stays locked on the train when the frame came late", () => {
    const run = running(0.5);
    const late = run(170, 0.1, 0.4);
    expect(metresApart(late.camera, late.train)).toBeLessThan(0.01);
  });

  it("does not take the long steps of a fast playback for jumps, whatever the frame time", () => {
    const run = running(55);
    for (let i = 0; i < 120; i += 1) {
      const now = run(0, FRAME * (0.5 + (i % 5) * 0.6));
      expect(metresApart(now.camera, now.train)).toBeLessThan(0.01);
    }
  });

  it("does not take the first step after it was seeded for a jump", () => {
    const rig = new ChaseRig();
    rig.seed(pose({ zoom: 16, pitch: 60 }), target());
    const ahead = target({ lat: 52.4 + 100 / METRES_PER_DEGREE });
    expect(metresApart(rig.step(ahead, FRAME), ahead)).toBeLessThan(0.01);
  });

  it("takes up a shift of the point it centres, so a new anchor shows as a glide", () => {
    const rig = new ChaseRig();
    rig.seed(pose({ zoom: 16, pitch: 60 }), target());
    for (let i = 0; i < 60; i += 1) rig.step(target(), FRAME);
    const shifted = target({ lat: 52.4 + 20 / METRES_PER_DEGREE });
    rig.absorb({ lng: 0, lat: shifted.lat - 52.4 });
    const first = rig.step(shifted, FRAME);
    expect(metresApart(first, target())).toBeLessThan(0.3);
    let last = first;
    for (let i = 0; i < 60 * 6; i += 1) last = rig.step(shifted, FRAME);
    expect(metresApart(last, shifted)).toBeLessThan(0.05);
  });
});

describe("ChaseRig turned by hand", () => {
  function settled(view: Partial<ChaseTarget> = {}) {
    const rig = new ChaseRig();
    rig.seed(pose({ zoom: 16, pitch: 50, ...view }), target({ pitch: 50, ...view }));
    return rig;
  }

  it("goes with the hand far faster than the view turns on its own, and never past what was asked", () => {
    const own = settled();
    const hand = settled();
    let usual = pose();
    let quick = pose();
    let most = 0;
    for (let i = 0; i < 24; i += 1) {
      usual = own.step(target({ bearing: 20, pitch: 50 }), FRAME);
      quick = hand.step(target({ pitch: 50, hand: { turn: 20, tilt: -10 } }), FRAME);
      most = Math.max(most, quick.bearing);
    }
    expect(usual.bearing).toBeLessThan(2);
    expect(quick.bearing).toBeGreaterThan(19);
    expect(most).toBeLessThanOrEqual(20);
    expect(quick.pitch).toBeLessThan(41);
    expect(quick.pitch).toBeGreaterThanOrEqual(40);
    expect(quick).not.toHaveProperty("hand");
  });

  it("adds the hand's turn to a heading that turns under it", () => {
    const rig = settled();
    let last = pose();
    for (let i = 0; i < 60 * 14; i += 1) {
      last = rig.step(target({ bearing: 90, pitch: 50, hand: { turn: 30, tilt: 0 } }), FRAME);
    }
    expect(last.bearing).toBeCloseTo(120, 2);
  });

  it("says how far the turn asked for runs ahead of the camera", () => {
    const rig = settled();
    expect(rig.turnLead).toBe(0);
    rig.step(target({ pitch: 50, hand: { turn: 40, tilt: 0 } }), FRAME);
    expect(rig.turnLead).toBeGreaterThan(38);
    expect(rig.turnLead).toBeLessThan(40);
  });

  it("keeps the camera still when the hand's share becomes part of the view", () => {
    const rig = settled();
    let last = pose();
    for (let i = 0; i < 60; i += 1) {
      last = rig.step(target({ pitch: 50, hand: { turn: 40, tilt: -8 } }), FRAME);
    }
    rig.settleHand();
    const next = rig.step(target({ bearing: 0, pitch: 50 }), FRAME);
    expect(Math.abs(shortestTurn(last.bearing, next.bearing))).toBeLessThan(0.1);
    expect(Math.abs(next.pitch - last.pitch)).toBeLessThan(0.1);
    for (let i = 0; i < 60 * 14; i += 1) last = rig.step(target({ bearing: 0, pitch: 50 }), FRAME);
    expect(last.bearing).toBeCloseTo(0, 2);
    expect(last.pitch).toBeCloseTo(50, 2);
  });

  it("takes the camera up with the hand's share in it, so nothing swings when it engages again", () => {
    const rig = new ChaseRig();
    const turned = target({ bearing: 90, pitch: 50, hand: { turn: 30, tilt: -5 } });
    rig.seed(pose({ zoom: 16, bearing: 120, pitch: 45 }), turned);
    const first = rig.step(turned, FRAME);
    expect(first.bearing).toBeCloseTo(120, 6);
    expect(first.pitch).toBeCloseTo(45, 6);
  });

  it("cuts to the view with the hand's share under reduced motion", () => {
    const rig = settled();
    const cut = rig.step(
      target({ bearing: 10, pitch: 50, hand: { turn: 5, tilt: -5 } }),
      FRAME,
      true,
    );
    expect(cut.bearing).toBe(15);
    expect(cut.pitch).toBe(45);
  });
});

describe("ChaseRig closing on the train", () => {
  it("closes on the train more slowly when the target asks for it", () => {
    const usual = new ChaseRig();
    const gentle = new ChaseRig();
    const from = pose({ lat: 52.401, zoom: 16, pitch: 60 });
    usual.seed(from, target());
    gentle.seed(from, target());
    let a = from;
    let b = from;
    for (let i = 0; i < 30; i += 1) {
      a = usual.step(target(), FRAME);
      b = gentle.step(target({ centreRate: 1.5 }), FRAME);
    }
    expect(b.lat - 52.4).toBeGreaterThan((a.lat - 52.4) * 2);
  });
});

/** The next thing a run asks for: the train moves on, its heading wanders and sometimes flips, zoom and padding change now and then. */
function wander(wanted: ChaseTarget, next: () => number, frames: number): ChaseTarget {
  const flip = next() < 0.004 ? 180 : 0;
  return target({
    lng: wanted.lng + 0.00003 * frames,
    lat: wanted.lat + 0.00001 * frames,
    bearing: wanted.bearing + (next() - 0.5) * 2 + flip,
    zoom: next() < 0.01 ? 12 + next() * 5 : wanted.zoom,
    padding: next() < 0.005 ? { ...PADDING, bottom: 104 + next() * 300 } : wanted.padding,
  });
}

/** Whether the camera moved further between two frames than its limits allow for the time between them. */
function isStep(before: ChasePose, after: ChasePose, frames: number): boolean {
  return (
    Math.abs(shortestTurn(before.bearing, after.bearing)) >= 2.2 * frames ||
    Math.abs(after.zoom - before.zoom) >= 0.12 * frames ||
    Math.abs(after.pitch - before.pitch) >= 1.5 * frames ||
    Math.abs(after.padding.bottom - before.padding.bottom) >= 12 * frames ||
    !Number.isFinite(after.lng) ||
    !Number.isFinite(after.lat)
  );
}

import { describe, expect, it } from "vitest";
import { OrbitDrag } from "./follow-gestures.ts";
import { MapTurn, type TurnedMap } from "./map-turn.ts";

function harness(start: { bearing?: number; pitch?: number; maxPitch?: number } = {}) {
  const state = {
    bearing: start.bearing ?? 0,
    pitch: start.pitch ?? 0,
    maxPitch: start.maxPitch ?? 0,
    stopped: 0,
    eases: [] as { bearing: number; duration: number }[],
    ended: 0,
  };
  const map: TurnedMap = {
    getBearing: () => state.bearing,
    getPitch: () => state.pitch,
    getMaxPitch: () => state.maxPitch,
    jumpTo: (camera) => {
      if (camera.bearing !== undefined) state.bearing = camera.bearing;
      if (camera.pitch !== undefined) state.pitch = camera.pitch;
    },
    easeTo: (camera) => state.eases.push(camera),
    stop: () => {
      state.stopped += 1;
    },
  };
  let reduced = false;
  const turn = new MapTurn({
    map,
    reducedMotion: () => reduced,
    ended: () => {
      state.ended += 1;
    },
  });
  const drag = new OrbitDrag(turn);
  return {
    state,
    drag,
    reduce: () => {
      reduced = true;
    },
  };
}

describe("MapTurn", () => {
  it("turns the map with a sideways drag: to the right the near side goes right, as the bearing grows", () => {
    const t = harness();
    t.drag.arm({ x: 100, y: 100, t: 0 });
    t.drag.move({ x: 140, y: 100, t: 400 });
    expect(t.state.stopped).toBe(1);
    expect(t.state.bearing).toBeCloseTo(20, 5);
    t.drag.move({ x: 100, y: 100, t: 800 });
    expect(t.state.bearing).toBeCloseTo(0, 5);
  });

  it("turns a flat map without tilting it, where the map has no pitch to give", () => {
    const t = harness({ maxPitch: 0 });
    t.drag.arm({ x: 100, y: 100, t: 0 });
    t.drag.move({ x: 160, y: 20, t: 500 });
    expect(t.state.pitch).toBe(0);
    expect(t.state.bearing).toBeCloseTo(30, 5);
  });

  it("tilts with an upward drag within the map's pitch limit, and back down to flat", () => {
    const t = harness({ pitch: 50, maxPitch: 60 });
    t.drag.arm({ x: 100, y: 300, t: 0 });
    t.drag.move({ x: 100, y: 200, t: 500 });
    expect(t.state.pitch).toBe(60);
    t.drag.move({ x: 100, y: 600, t: 1000 });
    expect(t.state.pitch).toBe(0);
  });

  it("does nothing for a press that is let go where it was, so the click it makes still selects", () => {
    const t = harness({ bearing: 12 });
    t.drag.arm({ x: 100, y: 100, t: 0 });
    const { moved } = t.drag.release({ x: 101, y: 101, t: 80 });
    expect(moved).toBe(false);
    expect(t.state.bearing).toBe(12);
    expect(t.state.eases).toEqual([]);
    expect(t.state.ended).toBe(0);
    expect(t.state.stopped).toBe(0);
  });

  it("glides on after a fast release, at most 45 degrees", () => {
    const t = harness();
    t.drag.arm({ x: 0, y: 0, t: 0 });
    t.drag.move({ x: 20, y: 0, t: 1000 });
    t.drag.move({ x: 60, y: 0, t: 1040 });
    t.drag.release({ x: 100, y: 0, t: 1080 });
    expect(t.state.eases).toHaveLength(1);
    const glide = t.state.eases[0] as { bearing: number; duration: number };
    expect(glide.bearing - t.state.bearing).toBeGreaterThan(0);
    expect(glide.bearing - t.state.bearing).toBeLessThanOrEqual(45);
    expect(glide.duration).toBeGreaterThan(0);
    expect(t.state.ended).toBe(1);
  });

  it("does not glide under reduced motion", () => {
    const t = harness();
    t.reduce();
    t.drag.arm({ x: 0, y: 0, t: 0 });
    t.drag.move({ x: 60, y: 0, t: 1040 });
    t.drag.release({ x: 100, y: 0, t: 1080 });
    expect(t.state.eases).toEqual([]);
    expect(t.state.bearing).toBeCloseTo(50, 5);
  });

  it("comes to rest north up when a slow turn ends within a few degrees of north", () => {
    const t = harness({ bearing: 30 });
    t.drag.arm({ x: 0, y: 0, t: 0 });
    t.drag.move({ x: -50, y: 0, t: 2000 });
    t.drag.release({ x: -50, y: 0, t: 3000 });
    expect(t.state.bearing).toBeCloseTo(5, 5);
    expect(t.state.eases).toHaveLength(1);
    expect((t.state.eases[0] as { bearing: number }).bearing).toBe(0);
  });

  it("leaves a slow turn that ends away from north where it is", () => {
    const t = harness({ bearing: 30 });
    t.drag.arm({ x: 0, y: 0, t: 0 });
    t.drag.move({ x: 40, y: 0, t: 2000 });
    t.drag.release({ x: 40, y: 0, t: 3000 });
    expect(t.state.bearing).toBeCloseTo(50, 5);
    expect(t.state.eases).toEqual([]);
    expect(t.state.ended).toBe(1);
  });
});

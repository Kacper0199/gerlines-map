import { describe, expect, it, vi } from "vitest";
import {
  isOrbitPress,
  mapTurnTakes,
  OrbitDrag,
  orbitTakes,
  shiftWheelTurn,
} from "./follow-gestures.ts";

function sink() {
  return { turnBy: vi.fn(), tiltBy: vi.fn(), turnRelease: vi.fn(), begin: vi.fn(() => true) };
}

describe("isOrbitPress", () => {
  it("takes a right press and a left press with Command or Ctrl, and nothing else", () => {
    expect(isOrbitPress({ button: 2, ctrlKey: false, metaKey: false })).toBe(true);
    expect(isOrbitPress({ button: 0, ctrlKey: true, metaKey: false })).toBe(true);
    expect(isOrbitPress({ button: 0, ctrlKey: false, metaKey: true })).toBe(true);
    expect(isOrbitPress({ button: 0, ctrlKey: false, metaKey: false })).toBe(false);
    expect(isOrbitPress({ button: 1, ctrlKey: true, metaKey: true })).toBe(false);
  });
});

describe("orbitTakes", () => {
  const COMMAND = { button: 0, ctrlKey: false, metaKey: true };
  const PLAIN = { button: 0, ctrlKey: false, metaKey: false };
  const idle = { following: false, reducedMotion: false, selectedInView: false };

  it("turns the view while Follow is on, and starts it for a selected train in view", () => {
    expect(orbitTakes(COMMAND, { ...idle, following: true })).toBe(true);
    expect(orbitTakes(COMMAND, { ...idle, selectedInView: true })).toBe(true);
  });

  it("leaves the press to the map without a train to turn around, so Command drag pans as before", () => {
    expect(orbitTakes(COMMAND, idle)).toBe(false);
  });

  it("never takes a plain press: a drag pans and ends Follow", () => {
    expect(orbitTakes(PLAIN, { ...idle, following: true, selectedInView: true })).toBe(false);
  });

  it("takes nothing under reduced motion, where Follow stays north up", () => {
    expect(
      orbitTakes(COMMAND, { following: true, reducedMotion: true, selectedInView: true }),
    ).toBe(false);
  });
});

describe("mapTurnTakes", () => {
  const press = (button: number, ctrlKey: boolean, metaKey: boolean) => ({
    button,
    ctrlKey,
    metaKey,
  });

  it("turns a free map with Command or Ctrl and the main button, flat or tilted, with no train selected", () => {
    expect(mapTurnTakes(press(0, false, true), { following: false })).toBe(true);
    expect(mapTurnTakes(press(0, true, false), { following: false })).toBe(true);
  });

  it("leaves a plain press, the right button and a press under Follow to the map, the menu and the orbit", () => {
    expect(mapTurnTakes(press(0, false, false), { following: false })).toBe(false);
    expect(mapTurnTakes(press(2, false, false), { following: false })).toBe(false);
    expect(mapTurnTakes(press(1, true, false), { following: false })).toBe(false);
    expect(mapTurnTakes(press(0, false, true), { following: true })).toBe(false);
  });
});

describe("OrbitDrag", () => {
  it("turns half a degree a pixel to the right and tilts 0.3 degrees a pixel upwards", () => {
    const to = sink();
    const drag = new OrbitDrag(to);
    drag.press({ x: 100, y: 100, t: 0 });
    drag.move({ x: 140, y: 80, t: 16 });
    expect(to.turnBy).toHaveBeenLastCalledWith(20, true);
    expect(to.tiltBy).toHaveBeenLastCalledWith(6);
    drag.move({ x: 130, y: 90, t: 32 });
    expect(to.turnBy).toHaveBeenLastCalledWith(-5, true);
    expect(to.tiltBy).toHaveBeenLastCalledWith(-3);
  });

  it("does nothing before a press and after the release", () => {
    const to = sink();
    const drag = new OrbitDrag(to);
    drag.move({ x: 10, y: 10, t: 0 });
    expect(drag.active).toBe(false);
    drag.press({ x: 0, y: 0, t: 0 });
    expect(drag.active).toBe(true);
    drag.release({ x: 0, y: 0, t: 10 });
    drag.move({ x: 50, y: 0, t: 20 });
    expect(to.turnBy).not.toHaveBeenCalled();
    expect(drag.active).toBe(false);
  });

  it("hands the speed of the last 80 ms to the glide when the pointer is let go in motion", () => {
    const to = sink();
    const drag = new OrbitDrag(to);
    drag.press({ x: 0, y: 0, t: 0 });
    for (let i = 1; i <= 10; i += 1) drag.move({ x: i * 16, y: 0, t: i * 16 });
    const ended = drag.release({ x: 160, y: 0, t: 160 });
    expect(ended.moved).toBe(true);
    expect(to.turnRelease).toHaveBeenCalledTimes(1);
    expect(to.turnRelease.mock.calls[0]?.[0]).toBeCloseTo(500, 0);
  });

  it("gives no glide when the pointer rested before it was let go", () => {
    const to = sink();
    const drag = new OrbitDrag(to);
    drag.press({ x: 0, y: 0, t: 0 });
    drag.move({ x: 200, y: 0, t: 50 });
    drag.release({ x: 200, y: 0, t: 400 });
    expect(to.turnRelease).toHaveBeenLastCalledWith(0);
  });

  it("says whether the pointer travelled far enough for the click after it to be swallowed", () => {
    const still = new OrbitDrag(sink());
    still.press({ x: 10, y: 10, t: 0 });
    still.move({ x: 12, y: 11, t: 10 });
    expect(still.release({ x: 12, y: 11, t: 20 }).moved).toBe(false);
    const far = new OrbitDrag(sink());
    far.press({ x: 10, y: 10, t: 0 });
    far.move({ x: 14, y: 10, t: 10 });
    far.move({ x: 10, y: 10, t: 20 });
    expect(far.release({ x: 10, y: 10, t: 30 }).moved).toBe(true);
  });

  it("waits for an armed press to travel 4 px before it begins, then turns from where the press was", () => {
    const to = sink();
    const drag = new OrbitDrag(to);
    drag.arm({ x: 100, y: 100, t: 0 });
    expect(drag.waiting).toBe(true);
    expect(drag.active).toBe(false);
    drag.move({ x: 102, y: 101, t: 10 });
    expect(to.begin).not.toHaveBeenCalled();
    expect(to.turnBy).not.toHaveBeenCalled();
    drag.move({ x: 110, y: 100, t: 20 });
    expect(to.begin).toHaveBeenCalledTimes(1);
    expect(to.begin.mock.invocationCallOrder[0]).toBeLessThan(
      to.turnBy.mock.invocationCallOrder[0] as number,
    );
    expect(to.turnBy).toHaveBeenLastCalledWith(5, true);
    expect(drag.waiting).toBe(false);
    expect(drag.active).toBe(true);
    drag.move({ x: 120, y: 100, t: 30 });
    expect(to.begin).toHaveBeenCalledTimes(1);
    expect(drag.release({ x: 120, y: 100, t: 40 }).moved).toBe(true);
  });

  it("calls the drag off when what it needs cannot start", () => {
    const to = { ...sink(), begin: vi.fn(() => false) };
    const drag = new OrbitDrag(to);
    drag.arm({ x: 100, y: 100, t: 0 });
    drag.move({ x: 120, y: 100, t: 10 });
    drag.move({ x: 140, y: 100, t: 20 });
    expect(to.begin).toHaveBeenCalledTimes(1);
    expect(to.turnBy).not.toHaveBeenCalled();
    expect(drag.waiting).toBe(false);
    expect(drag.active).toBe(false);
  });

  it("makes nothing of an armed press that is let go where it was: no Follow, no glide, no swallowed click", () => {
    const to = sink();
    const drag = new OrbitDrag(to);
    drag.arm({ x: 100, y: 100, t: 0 });
    drag.move({ x: 101, y: 100, t: 10 });
    expect(drag.release({ x: 101, y: 100, t: 20 }).moved).toBe(false);
    expect(to.begin).not.toHaveBeenCalled();
    expect(to.turnBy).not.toHaveBeenCalled();
    expect(to.turnRelease).not.toHaveBeenCalled();
    expect(drag.waiting).toBe(false);
  });

  it("drops a gesture that is cancelled without a glide", () => {
    const to = sink();
    const drag = new OrbitDrag(to);
    drag.press({ x: 0, y: 0, t: 0 });
    drag.move({ x: 100, y: 0, t: 16 });
    drag.cancel();
    expect(drag.active).toBe(false);
    expect(to.turnRelease).not.toHaveBeenCalled();
  });
});

describe("shiftWheelTurn", () => {
  it("turns a quarter of a degree a pixel of either wheel axis, at most 12 degrees an event", () => {
    expect(shiftWheelTurn({ deltaX: 40, deltaY: 0, deltaMode: 0 })).toBe(10);
    expect(shiftWheelTurn({ deltaX: 0, deltaY: -20, deltaMode: 0 })).toBe(-5);
    expect(shiftWheelTurn({ deltaX: 400, deltaY: 0, deltaMode: 0 })).toBe(12);
    expect(shiftWheelTurn({ deltaX: 0, deltaY: -400, deltaMode: 0 })).toBe(-12);
    expect(shiftWheelTurn({ deltaX: 0, deltaY: 0, deltaMode: 0 })).toBe(0);
  });

  it("counts a wheel that reports lines or pages, as Firefox does, like the pixels it stands for", () => {
    expect(shiftWheelTurn({ deltaX: 0, deltaY: 1, deltaMode: 1 })).toBe(10);
    expect(shiftWheelTurn({ deltaX: 0, deltaY: -0.5, deltaMode: 1 })).toBe(-5);
    expect(shiftWheelTurn({ deltaX: 3, deltaY: 0, deltaMode: 1 })).toBe(12);
    expect(shiftWheelTurn({ deltaX: 0, deltaY: -1, deltaMode: 2 })).toBe(-12);
  });
});

import { describe, expect, it, vi } from "vitest";
import { TwoFingerSteer } from "./follow-touch.ts";

function sink() {
  const turns: number[] = [];
  const tilts: number[] = [];
  const zooms: number[] = [];
  return {
    turns,
    tilts,
    zooms,
    turnBy: vi.fn((degrees: number, fast: boolean) => {
      expect(fast).toBe(true);
      turns.push(degrees);
    }),
    tiltBy: vi.fn((degrees: number) => {
      tilts.push(degrees);
    }),
    zoomBy: vi.fn((delta: number) => {
      zooms.push(delta);
    }),
  };
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** Two fingers `apart` px from each other around (200, 300), on a line turned `degrees` clockwise from level. */
function pair(apart: number, degrees = 0, lift = 0) {
  const angle = (degrees * Math.PI) / 180;
  const dx = (Math.cos(angle) * apart) / 2;
  const dy = (Math.sin(angle) * apart) / 2;
  return [
    { x: 200 - dx, y: 300 - dy - lift },
    { x: 200 + dx, y: 300 + dy - lift },
  ] as const;
}

describe("TwoFingerSteer", () => {
  it("does nothing for fingers that only rest or tremble", () => {
    const to = sink();
    const steer = new TwoFingerSteer(to);
    steer.begin(...pair(160));
    steer.move(...pair(163, 2, 3));
    steer.move(...pair(158, -3, -2));
    expect(to.turnBy).not.toHaveBeenCalled();
    expect(to.tiltBy).not.toHaveBeenCalled();
    expect(to.zoomBy).not.toHaveBeenCalled();
  });

  it("turns the scene with the fingers once they have twisted 6 degrees, and from there on", () => {
    const to = sink();
    const steer = new TwoFingerSteer(to);
    steer.begin(...pair(160));
    steer.move(...pair(160, 4));
    expect(to.turnBy).not.toHaveBeenCalled();
    steer.move(...pair(160, 8));
    steer.move(...pair(160, 20));
    steer.move(...pair(160, 30));
    expect(sum(to.turns)).toBeCloseTo(-22, 6);
    steer.move(...pair(160, 25));
    expect(sum(to.turns)).toBeCloseTo(-17, 6);
    expect(to.tiltBy).not.toHaveBeenCalled();
  });

  it("zooms by the ratio the fingers spread, around the train, once they have moved apart", () => {
    const to = sink();
    const steer = new TwoFingerSteer(to);
    steer.begin(...pair(100));
    steer.move(...pair(104));
    expect(to.zoomBy).not.toHaveBeenCalled();
    for (const apart of [120, 150, 180, 200]) steer.move(...pair(apart));
    expect(sum(to.zooms)).toBeCloseTo(Math.log2(200 / 120), 6);
    steer.move(...pair(100));
    expect(sum(to.zooms)).toBeCloseTo(Math.log2(100 / 120), 6);
    expect(to.tiltBy).not.toHaveBeenCalled();
    expect(to.turnBy).not.toHaveBeenCalled();
  });

  it("tilts 0.3 degrees a pixel when both fingers move up or down together, and then does nothing else", () => {
    const to = sink();
    const steer = new TwoFingerSteer(to);
    steer.begin(...pair(160));
    steer.move(...pair(161, 0, 6));
    expect(to.tiltBy).not.toHaveBeenCalled();
    steer.move(...pair(161, 1, 10));
    steer.move(...pair(162, 1, 30));
    expect(sum(to.tilts)).toBeCloseTo(0.3 * 24, 6);
    steer.move(...pair(220, 25, 10));
    expect(sum(to.tilts)).toBeCloseTo(0.3 * 4, 6);
    expect(to.zoomBy).not.toHaveBeenCalled();
    expect(to.turnBy).not.toHaveBeenCalled();
  });

  it("zooms and turns together when the fingers spread and twist", () => {
    const to = sink();
    const steer = new TwoFingerSteer(to);
    steer.begin(...pair(100));
    steer.move(...pair(140, 10));
    steer.move(...pair(200, 30));
    expect(sum(to.zooms)).toBeCloseTo(Math.log2(200 / 140), 6);
    expect(sum(to.turns)).toBeCloseTo(-20, 6);
    expect(to.tiltBy).not.toHaveBeenCalled();
  });

  it("does not take a pinch for a tilt when the fingers move apart along the screen", () => {
    const to = sink();
    const steer = new TwoFingerSteer(to);
    steer.begin({ x: 200, y: 300 }, { x: 200, y: 400 });
    steer.move({ x: 200, y: 280 }, { x: 200, y: 420 });
    steer.move({ x: 200, y: 260 }, { x: 200, y: 440 });
    expect(to.tiltBy).not.toHaveBeenCalled();
    expect(sum(to.zooms)).toBeGreaterThan(0.3);
  });

  it("starts afresh with each gesture and takes nothing between them", () => {
    const to = sink();
    const steer = new TwoFingerSteer(to);
    steer.move(...pair(300, 40));
    expect(steer.active).toBe(false);
    steer.begin(...pair(160));
    expect(steer.active).toBe(true);
    steer.move(...pair(160, 30));
    steer.end();
    expect(steer.active).toBe(false);
    const turned = sum(to.turns);
    steer.move(...pair(160, 60));
    expect(sum(to.turns)).toBe(turned);
    steer.begin(...pair(160, 60));
    steer.move(...pair(160, 63));
    expect(sum(to.turns)).toBe(turned);
  });
});

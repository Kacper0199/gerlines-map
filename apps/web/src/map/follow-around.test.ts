import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { shortestTurn } from "./chase-rig.ts";
import { AroundCircle } from "./follow-around.ts";
import { aroundSpeed } from "./follow-framing.ts";

/** One turn at 3 degrees a second weighted by half the cosine: 360 / (3 * sqrt(1 - 0.25)) seconds. */
const TURN_S = 360 / (3 * Math.sqrt(0.75));

function circled(seconds: number, fps: number, headingKnown = true): number {
  const circle = new AroundCircle();
  circle.begin(10);
  const frames = Math.round(seconds * fps);
  for (let i = 0; i < frames; i += 1) circle.step(1 / fps, headingKnown ? 40 : undefined, 0, false);
  return circle.bearing - 10;
}

describe("aroundSpeed", () => {
  it("is 4.5 degrees a second behind the train, 1.5 in front of it and 3 beside it", () => {
    expect(aroundSpeed(0)).toBeCloseTo(4.5, 9);
    expect(aroundSpeed(180)).toBeCloseTo(1.5, 9);
    expect(aroundSpeed(90)).toBeCloseTo(3, 9);
    expect(aroundSpeed(-90)).toBeCloseTo(3, 9);
  });
});

describe("AroundCircle", () => {
  it("goes once round the train in about 139 s", () => {
    expect(circled(TURN_S, 60)).toBeCloseTo(360, 0);
  });

  it("ends in the same place at 15 and at 60 frames a second", () => {
    expect(Math.abs(circled(TURN_S, 15) - circled(TURN_S, 60))).toBeLessThan(0.5);
    expect(Math.abs(circled(50, 4) - circled(50, 240))).toBeLessThan(0.5);
  });

  it("spends two thirds of a turn in the half in front of the train", () => {
    const circle = new AroundCircle();
    circle.begin(0);
    let front = 0;
    const frames = Math.round(TURN_S * 60);
    for (let i = 0; i < frames; i += 1) {
      circle.step(1 / 60, 0, 0, false);
      if (Math.abs(shortestTurn(0, circle.bearing)) > 90) front += 1;
    }
    expect(front / frames).toBeGreaterThan(0.6);
    expect(front / frames).toBeLessThan(0.7);
  });

  it("never turns faster than 4.5 degrees a second or slower than 1.5, whatever the train and the frame time", () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0.004, max: 0.1, noNaN: true }), {
          minLength: 20,
          maxLength: 200,
        }),
        fc.double({ min: -180, max: 180, noNaN: true }),
        fc.double({ min: -40, max: 40, noNaN: true }),
        (frames, heading, headingRate) => {
          const circle = new AroundCircle();
          circle.begin(0);
          let runs = heading;
          for (const dt of frames) {
            const before = circle.bearing;
            runs += headingRate * dt;
            circle.step(dt, runs, 0, false);
            const turned = circle.bearing - before;
            expect(turned).toBeLessThanOrEqual(4.5 * dt + 1e-9);
            expect(turned).toBeGreaterThanOrEqual(1.5 * dt - 1e-9);
          }
        },
      ),
      { seed: 88, numRuns: 200 },
    );
  });

  it("turns evenly at 3 degrees a second around a train whose heading is not known", () => {
    expect(circled(10, 60, false)).toBeCloseTo(30, 6);
  });

  it("stands while a hand is on the view and goes on in the hand's direction after", () => {
    const circle = new AroundCircle();
    circle.begin(0);
    circle.steer(-12);
    circle.step(1, 0, 0, true);
    expect(circle.bearing).toBe(0);
    circle.step(1, 0, 0, false);
    expect(circle.bearing).toBeLessThan(-1.5);
    circle.turn(15);
    const turned = circle.bearing;
    circle.step(1, 0, 0, false);
    expect(circle.bearing).toBeGreaterThan(turned + 1.5);
  });

  it("breathes within 4 degrees of pitch and 0.12 of zoom, and starts level", () => {
    const circle = new AroundCircle();
    circle.begin(0);
    expect(circle.pitchSwing).toBe(0);
    expect(circle.zoomSwing).toBe(0);
    let pitch = 0;
    let zoom = 0;
    for (let i = 0; i < 60 * 120; i += 1) {
      circle.step(1 / 60, 0, 0, i % 7 === 0);
      pitch = Math.max(pitch, Math.abs(circle.pitchSwing));
      zoom = Math.max(zoom, Math.abs(circle.zoomSwing));
    }
    expect(pitch).toBeGreaterThan(3.9);
    expect(pitch).toBeLessThanOrEqual(4);
    expect(zoom).toBeGreaterThan(0.119);
    expect(zoom).toBeLessThanOrEqual(0.12);
  });

  it("moves at most 0.45 degrees in a frame however late it comes, the caller capping the time", () => {
    const circle = new AroundCircle();
    circle.begin(0);
    circle.step(0.1, 0, 0, false);
    expect(circle.bearing).toBeLessThanOrEqual(0.45 + 1e-9);
  });
});

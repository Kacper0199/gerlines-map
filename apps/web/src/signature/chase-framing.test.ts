import { describe, expect, it } from "vitest";
import { FOLLOW_PITCH } from "../map/camera-constants.ts";
import { chaseFraming } from "./camera-plan.ts";

const DESKTOP = { top: 24, bottom: 104, left: 424, right: 68 };

function trainFromTop(padding: { top: number; bottom: number }, height: number): number {
  return padding.top + (height - padding.top - padding.bottom) / 2;
}

describe("chaseFraming", () => {
  it("puts the framed point a little below the middle of the free area, with the track ahead above it", () => {
    const framed = chaseFraming(DESKTOP, FOLLOW_PITCH, 900);
    const free = 900 - DESKTOP.top - DESKTOP.bottom;
    const share = (trainFromTop(framed, 900) - DESKTOP.top) / free;
    expect(share).toBeGreaterThan(0.52);
    expect(share).toBeLessThan(0.6);
    expect(framed.bottom).toBe(DESKTOP.bottom);
    expect(framed.left).toBe(DESKTOP.left);
  });

  it("never puts the train under what covers the bottom of the map", () => {
    for (const height of [640, 780, 844, 900, 1194, 1440]) {
      for (const bottom of [104, 296, 420, 520]) {
        const padding = { top: 132, bottom, left: 12, right: 12 };
        if (height - padding.top - bottom <= 0) continue;
        const framed = chaseFraming(padding, FOLLOW_PITCH, height);
        expect(trainFromTop(framed, height)).toBeLessThanOrEqual(height - bottom);
        expect(framed.top).toBeGreaterThanOrEqual(padding.top);
      }
    }
  });

  it("leaves at least 30 % of the screen height free where there is that much", () => {
    const phone = { top: 132, bottom: 296, left: 12, right: 12 };
    const framed = chaseFraming(phone, FOLLOW_PITCH, 844);
    expect(844 - framed.top - framed.bottom).toBeGreaterThanOrEqual(844 * 0.3 - 1e-9);
  });

  it("keeps the train in the middle of a flat view", () => {
    expect(chaseFraming(DESKTOP, 0, 900)).toEqual(DESKTOP);
  });
});

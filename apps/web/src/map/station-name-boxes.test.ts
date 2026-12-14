import { describe, expect, it } from "vitest";
import { mainNamePx, stationNameBoxes } from "./station-name-boxes.ts";

const measure = (text: string, px: number) => text.length * 0.6 * px;

describe("stationNameBoxes", () => {
  it("covers the ring and the name to its right", () => {
    const [box] = stationNameBoxes([{ x: 500, y: 300, name: "Köln Hbf" }], 13.5, measure);
    const px = mainNamePx(13.5);
    expect(px).toBe(14);
    expect(box?.left).toBeLessThan(500 - 8);
    expect(box?.right).toBeGreaterThan(500 + 0.75 * px + 8 * 0.6 * px);
    expect(box?.top).toBeLessThan(300 - px / 2);
    expect(box?.bottom).toBeGreaterThan(300 + px / 2);
  });

  it("grows to two lines when the name wraps", () => {
    const [one] = stationNameBoxes([{ x: 0, y: 0, name: "Köln Hbf" }], 13.5, measure);
    const [two] = stationNameBoxes([{ x: 0, y: 0, name: "Frankfurt (Main) Hbf" }], 13.5, measure);
    expect((two?.bottom ?? 0) - (two?.top ?? 0)).toBeGreaterThan(
      (one?.bottom ?? 0) - (one?.top ?? 0),
    );
  });
});

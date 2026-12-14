import { createShape } from "@gerlines/geo";
import { describe, expect, it } from "vitest";
import { DECK_MIN_ZOOM } from "../map/terrain/deck-windows.ts";
import {
  crossesBox,
  DETAIL_PIXELS,
  detailBox,
  detailZoom,
  GLIDE_PIXELS,
  glideLimit,
  HOLD_MAX_MS,
  OffRailHold,
  REVEAL_MS,
  viewJumped,
} from "./shape-detail.ts";

const BOX = { minX: 1_000, minY: 2_000, maxX: 3_000, maxY: 3_000 };
const line = (points: readonly (readonly [number, number])[]) =>
  createShape({ x: points.map(([x]) => x), y: points.map(([, y]) => y) });

describe("detailZoom", () => {
  it("is the zoom at which the tolerance covers a pixel and a half", () => {
    const zoom = detailZoom(5, 51, false);
    expect(zoom).toBeCloseTo(13.85, 2);
    const groundPerPixel = ((40_075_016.686 / 512) * Math.cos((51 * Math.PI) / 180)) / 2 ** zoom;
    expect(5 / groundPerPixel).toBeCloseTo(DETAIL_PIXELS, 9);
  });

  it("comes one zoom level earlier for twice the tolerance and later towards the equator", () => {
    expect(detailZoom(10, 51, false)).toBeCloseTo(detailZoom(5, 51, false) - 1, 9);
    expect(detailZoom(5, 47, false)).toBeGreaterThan(detailZoom(5, 55, false));
  });

  it("starts where the line on the relief does, when the relief is on and that is earlier", () => {
    expect(detailZoom(5, 51, true)).toBe(DECK_MIN_ZOOM);
    expect(detailZoom(80, 51, true)).toBe(detailZoom(80, 51, false));
  });
});

describe("glideLimit", () => {
  it("is two pixels of ground: more than the tolerance where full shapes start, centimetres up close", () => {
    expect(GLIDE_PIXELS).toBe(2);
    expect(glideLimit(detailZoom(5, 51, false), 51)).toBeCloseTo((5 * 2) / 1.5, 6);
    expect(glideLimit(17.6, 51)).toBeCloseTo(0.4958, 3);
    expect(glideLimit(20, 51)).toBeCloseTo(0.0939, 3);
    expect(glideLimit(5.4, 51)).toBeGreaterThan(2_000);
  });
});

describe("detailBox", () => {
  it("widens the view by half its larger side on each side", () => {
    const view = { minX: 0, minY: 0, maxX: 8_000, maxY: 5_000 };
    expect(detailBox(view)).toEqual({ minX: -4_000, minY: -4_000, maxX: 12_000, maxY: 9_000 });
  });

  it("widens a close view by at least 1,600 m of the map plane", () => {
    const view = { minX: 0, minY: 0, maxX: 400, maxY: 250 };
    expect(detailBox(view)).toEqual({ minX: -1_600, minY: -1_600, maxX: 2_000, maxY: 1_850 });
  });
});

describe("crossesBox", () => {
  it("sees a vertex inside the box", () => {
    expect(
      crossesBox(
        line([
          [0, 0],
          [2_000, 2_500],
          [9_000, 9_000],
        ]),
        BOX,
      ),
    ).toBe(true);
  });

  it("sees a long segment that crosses the box with both ends outside", () => {
    expect(
      crossesBox(
        line([
          [-50_000, 2_400],
          [60_000, 2_600],
        ]),
        BOX,
      ),
    ).toBe(true);
    expect(
      crossesBox(
        line([
          [2_000, -9_000],
          [2_000, 9_000],
        ]),
        BOX,
      ),
    ).toBe(true);
    expect(
      crossesBox(
        line([
          [900, 2_500],
          [1_100, 3_100],
          [1_300, 9_000],
        ]),
        BOX,
      ),
    ).toBe(true);
  });

  it("does not take a track that passes a corner of the box or runs beside it", () => {
    expect(
      crossesBox(
        line([
          [0, 2_500],
          [900, 2_500],
          [900, 9_000],
        ]),
        BOX,
      ),
    ).toBe(false);
    expect(
      crossesBox(
        line([
          [0, 1_500],
          [1_400, 0],
        ]),
        BOX,
      ),
    ).toBe(false);
    expect(
      crossesBox(
        line([
          [3_100, 3_500],
          [3_600, 2_900],
          [9_000, 2_500],
        ]),
        BOX,
      ),
    ).toBe(false);
    expect(
      crossesBox(
        line([
          [-50_000, 3_001],
          [60_000, 3_001],
        ]),
        BOX,
      ),
    ).toBe(false);
  });
});

describe("viewJumped", () => {
  const looked = { zoom: 17, box: BOX };

  it("looks at once the first time, after a zoom change of more than half a level, and after a jump", () => {
    expect(viewJumped(undefined, looked)).toBe(true);
    expect(viewJumped(looked, { ...looked, zoom: 17.4 })).toBe(false);
    expect(viewJumped(looked, { ...looked, zoom: 17.6 })).toBe(true);
    expect(viewJumped(looked, { ...looked, zoom: 16.4 })).toBe(true);
    const nudged = { minX: 1_500, minY: 2_200, maxX: 3_500, maxY: 3_200 };
    expect(viewJumped(looked, { zoom: 17, box: nudged })).toBe(false);
    const away = { minX: 9_000, minY: 2_000, maxX: 11_000, maxY: 3_000 };
    expect(viewJumped(looked, { zoom: 17, box: away })).toBe(true);
  });
});

describe("OffRailHold", () => {
  const coming = { inView: true, offRail: true, awaitingShape: false, fading: false };
  const exact = { inView: true, offRail: false, awaitingShape: false, fading: false };

  it("keeps a train that comes into the view off its rail out of sight until its full shape is there", () => {
    const hold = new OffRailHold();
    expect(hold.step(1, 0, coming)).toBe(0);
    expect(hold.step(1, 400, coming)).toBe(0);
    expect(hold.held).toBe(1);
    expect(hold.step(1, 500, { ...exact, awaitingShape: true })).toBe(0);
    expect(hold.step(1, 900, { ...exact, fading: true })).toBe(1);
    expect(hold.held).toBe(0);
  });

  it("fades a train in when it shows without the fleet's own fade", () => {
    const hold = new OffRailHold();
    hold.step(1, 0, coming);
    expect(hold.step(1, 300, exact)).toBe(0);
    expect(hold.step(1, 300 + REVEAL_MS / 2, exact)).toBeCloseTo(0.5, 6);
    expect(hold.step(1, 300 + REVEAL_MS, exact)).toBe(1);
  });

  it("shows a train whose full shape does not come after HOLD_MAX_MS, but not while the fleet fades it out", () => {
    const hold = new OffRailHold();
    hold.step(1, 0, coming);
    expect(hold.step(1, HOLD_MAX_MS - 1, coming)).toBe(0);
    expect(hold.step(1, HOLD_MAX_MS, coming)).toBe(0);
    expect(hold.step(1, HOLD_MAX_MS + REVEAL_MS, coming)).toBe(1);
    const fading = new OffRailHold();
    fading.step(2, 0, coming);
    expect(fading.step(2, HOLD_MAX_MS + 10, { ...coming, awaitingShape: true })).toBe(0);
  });

  it("fades out a train on screen the view comes close to, cuts it in a frame the view jumped", () => {
    const hold = new OffRailHold();
    expect(hold.step(1, 0, exact)).toBe(1);
    expect(hold.step(1, 16, coming)).toBe(1);
    expect(hold.step(1, 16 + REVEAL_MS / 2, coming)).toBeCloseTo(0.5, 6);
    expect(hold.step(1, 16 + REVEAL_MS, coming)).toBe(0);
    expect(hold.step(1, 400, { ...exact, fading: true })).toBe(1);
    const cut = new OffRailHold();
    cut.step(2, 0, exact);
    expect(cut.step(2, 16, coming, true)).toBe(0);
  });

  it("fades a train back in from where its fade out stood when its full shape comes early", () => {
    const hold = new OffRailHold();
    hold.step(1, 0, exact);
    hold.step(1, 16, coming);
    expect(hold.step(1, 16 + REVEAL_MS / 4, exact)).toBeCloseTo(0.75, 6);
    expect(hold.step(1, 16 + REVEAL_MS / 2, exact)).toBeCloseTo(1, 6);
  });

  it("does not hold again a train shown after its hold ran out while it stays off its rail", () => {
    const hold = new OffRailHold();
    expect(hold.step(1, 0, coming)).toBe(0);
    hold.step(1, HOLD_MAX_MS, coming);
    expect(hold.step(1, HOLD_MAX_MS + REVEAL_MS, coming)).toBe(1);
    expect(hold.step(1, HOLD_MAX_MS + REVEAL_MS + 16, coming)).toBe(1);
    expect(
      hold.step(1, HOLD_MAX_MS + REVEAL_MS + 32, { ...coming, inView: false, offRail: false }),
    ).toBe(1);
    expect(hold.step(1, HOLD_MAX_MS + REVEAL_MS + 48, coming)).toBe(0);
    hold.forget(1);
    expect(hold.held).toBe(0);
  });
});

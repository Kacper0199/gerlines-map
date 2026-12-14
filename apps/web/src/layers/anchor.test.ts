import { describe, expect, it } from "vitest";
import { ANCHOR_GAP, anchorInView, anchorPlace } from "./anchor.ts";

const CARD = { width: 340, height: 300 };
const DESKTOP = { width: 1440, height: 900 };

describe("anchorPlace", () => {
  it("stands to the right of the point with its tail at the point's height", () => {
    const place = anchorPlace({ x: 600, y: 400 }, CARD, DESKTOP);
    expect(place).toEqual({ side: "right", left: 600 + ANCHOR_GAP, top: 360, tail: 40 });
  });

  it("moves to the left where the right side has no room", () => {
    const place = anchorPlace({ x: 1300, y: 400 }, CARD, DESKTOP);
    expect(place.side).toBe("left");
    expect(place.left + CARD.width).toBe(1300 - ANCHOR_GAP);
  });

  it("stays inside the window near the bottom edge and slides its tail down to the point", () => {
    const place = anchorPlace({ x: 600, y: 860 }, CARD, DESKTOP);
    expect(place.top).toBe(900 - 300 - 12);
    expect(place.top + place.tail).toBe(860);
  });

  it("keeps the tail clear of the rounded corners when the point is beyond them", () => {
    const top = anchorPlace({ x: 600, y: 4 }, CARD, DESKTOP);
    expect(top.top).toBe(12);
    expect(top.tail).toBe(28);
    const bottom = anchorPlace({ x: 600, y: 898 }, CARD, DESKTOP);
    expect(bottom.tail).toBe(300 - 28);
  });

  it("stands below or above the point in a window too narrow for either side", () => {
    const narrow = { width: 700, height: 900 };
    const below = anchorPlace({ x: 350, y: 200 }, CARD, narrow);
    expect(below).toEqual({ side: "below", left: 180, top: 200 + ANCHOR_GAP, tail: 170 });
    const above = anchorPlace({ x: 350, y: 700 }, CARD, narrow);
    expect(above.side).toBe("above");
    expect(above.top + CARD.height).toBe(700 - ANCHOR_GAP);
  });

  it("keeps the side it stands on while that side still fits, and leaves it only when it does not", () => {
    const stays = anchorPlace({ x: 600, y: 400 }, CARD, DESKTOP, "left");
    expect(stays.side).toBe("left");
    const leaves = anchorPlace({ x: 300, y: 400 }, CARD, DESKTOP, "left");
    expect(leaves.side).toBe("right");
  });

  it("never jumps between sides while the point drifts across the middle of the window", () => {
    let side = anchorPlace({ x: 400, y: 400 }, CARD, DESKTOP).side;
    const seen = new Set([side]);
    for (let x = 400; x <= 1000; x += 7) {
      side = anchorPlace({ x, y: 400 }, CARD, DESKTOP, side).side;
      seen.add(side);
    }
    expect([...seen]).toEqual(["right"]);
  });

  it("holds the card inside a window where no side fits", () => {
    const tiny = { width: 420, height: 320 };
    const place = anchorPlace({ x: 100, y: 160 }, CARD, tiny);
    expect(place.side).toBe("right");
    expect(place.left).toBeGreaterThanOrEqual(12);
    expect(place.left + CARD.width).toBeLessThanOrEqual(420 - 12);
  });
});

describe("anchorPlace inside what the shell leaves free", () => {
  const KEPT = { left: 424, top: 0, right: 68, bottom: 104 };

  it("keeps the whole card above the time dock for a point near the bottom, the tail as low as it goes", () => {
    const place = anchorPlace({ x: 700, y: 820 }, CARD, DESKTOP, undefined, KEPT);
    expect(place.side).toBe("right");
    expect(place.top + CARD.height).toBe(900 - 104 - 12);
    expect(place.tail).toBe(300 - 28);
  });

  it("stands above a point when neither side has room beside the panel and the buttons", () => {
    const narrow = { width: 1000, height: 900 };
    const place = anchorPlace({ x: 700, y: 700 }, CARD, narrow, undefined, KEPT);
    expect(place.side).toBe("above");
    expect(place.top + CARD.height).toBe(700 - ANCHOR_GAP);
    expect(place.left).toBeGreaterThanOrEqual(424 + 12);
    expect(place.left + CARD.width).toBeLessThanOrEqual(1000 - 68 - 12);
  });

  it("does not stand left of a point when that would put it over the side panel", () => {
    const place = anchorPlace({ x: 700, y: 400 }, CARD, DESKTOP, "left", KEPT);
    expect(place.side).toBe("right");
    expect(place.left).toBe(700 + ANCHOR_GAP);
  });

  it("is the plain placement without anything kept", () => {
    expect(anchorPlace({ x: 600, y: 400 }, CARD, DESKTOP, undefined, undefined)).toEqual(
      anchorPlace({ x: 600, y: 400 }, CARD, DESKTOP),
    );
  });
});

describe("anchorInView", () => {
  it("is true on the window and its edges and false beyond them", () => {
    expect(anchorInView({ x: 0, y: 0 }, DESKTOP)).toBe(true);
    expect(anchorInView({ x: 1440, y: 900 }, DESKTOP)).toBe(true);
    expect(anchorInView({ x: -1, y: 400 }, DESKTOP)).toBe(false);
    expect(anchorInView({ x: 600, y: 901 }, DESKTOP)).toBe(false);
  });
});

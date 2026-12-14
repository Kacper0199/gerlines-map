import { describe, expect, it } from "vitest";
import { HoverCursor, LEAVE_HOLD_MS, REPICK_MS } from "./hover-cursor.ts";

const AT = { x: 400, y: 300 };

/** Counts how often the cursor a reader sees changes while a scene plays. */
function changes(play: (hover: HoverCursor, see: () => void) => void): number {
  const hover = new HoverCursor();
  let last = hover.cursor;
  let count = 0;
  play(hover, () => {
    if (hover.cursor !== last) count += 1;
    last = hover.cursor;
  });
  return count;
}

describe("HoverCursor", () => {
  it("shows the hand at once over a target and the map's own cursor elsewhere", () => {
    const hover = new HoverCursor();
    expect(hover.cursor).toBe("");
    hover.picked(AT, true, 0);
    expect(hover.cursor).toBe("pointer");
  });

  it("does not change while the pointer jiggles a pixel on the edge of a train for three seconds", () => {
    const count = changes((hover, see) => {
      hover.picked(AT, true, 0);
      see();
      for (let now = 16; now < 3000; now += 16) {
        const onEdge = Math.floor(now / 16) % 2 === 0;
        hover.picked({ x: AT.x + (onEdge ? 0 : 1), y: AT.y }, onEdge, now);
        see();
      }
    });
    expect(count).toBe(1);
  });

  it("changes exactly twice when a train passes under a resting pointer", () => {
    const count = changes((hover, see) => {
      hover.picked(AT, false, 0);
      see();
      for (let now = REPICK_MS; now <= 6000; now += REPICK_MS) {
        hover.drew();
        if (hover.due(now)) hover.picked(AT, now >= 2000 && now < 3500, now);
        see();
      }
    });
    expect(count).toBe(2);
  });

  it("lets go of the hand a moment after the pointer left the target, not at once", () => {
    const hover = new HoverCursor();
    hover.picked(AT, true, 1000);
    hover.picked(AT, false, 1000 + LEAVE_HOLD_MS - 1);
    expect(hover.cursor).toBe("pointer");
    hover.picked(AT, false, 1000 + LEAVE_HOLD_MS);
    expect(hover.cursor).toBe("");
  });

  it("asks for another look when the hold runs out and nothing was drawn or moved since", () => {
    const hover = new HoverCursor();
    hover.picked(AT, true, 1000);
    hover.picked(AT, false, 1010);
    expect(hover.cursor).toBe("pointer");
    expect(hover.due(1010 + REPICK_MS - 1)).toBe(false);
    expect(hover.due(1000 + LEAVE_HOLD_MS + REPICK_MS)).toBe(true);
    hover.picked(AT, false, 1000 + LEAVE_HOLD_MS + REPICK_MS);
    expect(hover.cursor).toBe("");
    expect(hover.due(5000)).toBe(false);
  });

  it("stays on the hand when the pointer goes from a train to the station beside it", () => {
    const count = changes((hover, see) => {
      for (let now = 0; now < 1000; now += 16) {
        hover.picked({ x: AT.x + now / 16, y: AT.y }, true, now);
        see();
      }
    });
    expect(count).toBe(1);
  });

  it("looks again under a resting pointer only after the map drew, and at most ten times a second", () => {
    const hover = new HoverCursor();
    hover.picked(AT, false, 0);
    expect(hover.due(1000)).toBe(false);
    hover.drew();
    expect(hover.due(REPICK_MS - 1)).toBe(false);
    expect(hover.due(REPICK_MS)).toBe(true);
    hover.picked(AT, false, REPICK_MS);
    expect(hover.due(2 * REPICK_MS)).toBe(false);
  });

  it("forgets the pointer when it leaves the map", () => {
    const hover = new HoverCursor();
    hover.picked(AT, true, 0);
    hover.left();
    expect(hover.cursor).toBe("");
    expect(hover.place).toBeNull();
    hover.drew();
    expect(hover.due(1000)).toBe(false);
  });
});

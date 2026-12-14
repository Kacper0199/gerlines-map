import { describe, expect, it } from "vitest";
import {
  detentHeights,
  lowerForTabOut,
  nextOnPress,
  raiseForFocus,
  releaseVelocity,
  rubberBand,
  settle,
  stepDetent,
} from "./detents.ts";

const HEIGHTS = detentHeights(844, 152, 68);

describe("detentHeights", () => {
  it("gives the peek asked for, a little over half the screen and the screen less the search pill", () => {
    expect(HEIGHTS).toEqual({ peek: 152, half: 473, full: 776 });
  });

  it("never lets the peek pass the half or the half pass the full height on a short screen", () => {
    const short = detentHeights(360, 272, 68);
    expect(short.full).toBe(292);
    expect(short.half).toBe(292);
    expect(short.peek).toBe(272);
    expect(detentHeights(300, 272, 68).peek).toBe(232);
  });
});

describe("settle", () => {
  it("settles on the nearest detent when the finger rests before it lifts", () => {
    expect(settle(200, 0, HEIGHTS, "peek")).toBe("peek");
    expect(settle(400, 0, HEIGHTS, "peek")).toBe("half");
    expect(settle(700, 0, HEIGHTS, "half")).toBe("full");
  });

  it("moves one detent up on a flick upwards, even from a short drag", () => {
    expect(settle(190, -0.9, HEIGHTS, "peek")).toBe("half");
    expect(settle(500, -0.9, HEIGHTS, "half")).toBe("full");
    expect(settle(776, -0.9, HEIGHTS, "full")).toBe("full");
  });

  it("moves one detent down on a flick downwards", () => {
    expect(settle(760, 0.9, HEIGHTS, "full")).toBe("half");
    expect(settle(450, 0.9, HEIGHTS, "half")).toBe("peek");
    expect(settle(152, 0.9, HEIGHTS, "peek")).toBe("peek");
  });

  it("carries a fast throw past the middle detent", () => {
    expect(settle(300, -3, HEIGHTS, "peek")).toBe("full");
    expect(settle(650, 3, HEIGHTS, "full")).toBe("peek");
  });

  it("keeps a slow drag that came back where it started", () => {
    expect(settle(470, 0.1, HEIGHTS, "half")).toBe("half");
  });
});

describe("rubberBand", () => {
  it("follows the finger between the detents and resists beyond them", () => {
    expect(rubberBand(400, HEIGHTS)).toBe(400);
    expect(rubberBand(876, HEIGHTS)).toBe(806);
    expect(rubberBand(52, HEIGHTS)).toBe(122);
  });
});

describe("the handle", () => {
  it("steps peek, half, full and back to peek on a press", () => {
    expect(nextOnPress("peek")).toBe("half");
    expect(nextOnPress("half")).toBe("full");
    expect(nextOnPress("full")).toBe("peek");
  });

  it("steps one detent with the arrow keys and stops at the ends", () => {
    expect(stepDetent("peek", true)).toBe("half");
    expect(stepDetent("full", true)).toBe("full");
    expect(stepDetent("half", false)).toBe("peek");
    expect(stepDetent("peek", false)).toBe("peek");
  });
});

describe("releaseVelocity", () => {
  it("is the speed over the last 100 ms, positive downwards", () => {
    expect(
      releaseVelocity([
        { y: 0, time: 0 },
        { y: 300, time: 400 },
        { y: 320, time: 450 },
        { y: 380, time: 500 },
      ]),
    ).toBeCloseTo(0.8);
  });

  it("is zero for a single sample or no time passed", () => {
    expect(releaseVelocity([])).toBe(0);
    expect(releaseVelocity([{ y: 5, time: 10 }])).toBe(0);
  });

  it("is zero for a finger that stopped before it lifted", () => {
    const moves = Array.from({ length: 31 }, (_, i) => ({ y: 120 + 12 * i, time: 20 * i }));
    expect(releaseVelocity(moves, { y: 480, time: 820 })).toBe(0);
    expect(settle(364, releaseVelocity(moves, { y: 480, time: 820 }), HEIGHTS, "full")).toBe(
      "half",
    );
  });

  it("counts the lift itself when the finger moves until it lifts", () => {
    expect(
      releaseVelocity(
        [
          { y: 0, time: 0 },
          { y: 40, time: 50 },
        ],
        { y: 100, time: 100 },
      ),
    ).toBeCloseTo(1);
  });
});

describe("the reach on the phone", () => {
  it.each([664, 844, 932])("leaves the map 40 %% of a screen of %i px", (height) => {
    const { half } = detentHeights(height, 272, 68, 0.5);
    expect((height - half) / height).toBeGreaterThanOrEqual(0.4);
  });
});

describe("raiseForFocus", () => {
  it("raises a sheet at its peek to the half and never a sheet at the half to the full height", () => {
    expect(raiseForFocus("peek")).toBe("half");
    expect(raiseForFocus("half")).toBe("half");
    expect(raiseForFocus("full")).toBe("full");
  });
});

describe("lowerForTabOut", () => {
  it("lowers a sheet at the full height to the half and leaves a lower sheet where it is", () => {
    expect(lowerForTabOut("full")).toBe("half");
    expect(lowerForTabOut("half")).toBe("half");
    expect(lowerForTabOut("peek")).toBe("peek");
  });
});

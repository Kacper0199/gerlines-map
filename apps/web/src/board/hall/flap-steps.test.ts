import { describe, expect, it } from "vitest";
import { FLAPS_MAX, flapSteps, positionsOf } from "./flap-steps.ts";

describe("split flaps", () => {
  it("fall forward through the digits between and end on the new one", () => {
    expect(flapSteps("3", "5")).toEqual(["4", "5"]);
    expect(flapSteps("5", "5")).toEqual([]);
  });

  it("never take more than a few steps, over the end of the drum too", () => {
    const back = flapSteps("5", "3");
    expect(back).toHaveLength(FLAPS_MAX);
    expect(back.at(-1)).toBe("3");
    expect(flapSteps("-", " ").at(-1)).toBe(" ");
  });

  it("take one step to a character that is not on the drum", () => {
    expect(flapSteps("1", "Ä")).toEqual(["Ä"]);
  });

  it("set a text into its positions", () => {
    expect(positionsOf("10", 3, "right")).toEqual([" ", "1", "0"]);
    expect(positionsOf("7", 3, "left")).toEqual(["7", " ", " "]);
    expect(positionsOf("11 B-C", 3, "left")).toEqual(["1", "1", " "]);
  });
});

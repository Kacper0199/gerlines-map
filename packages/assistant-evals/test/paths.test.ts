import { describe, expect, it } from "vitest";
import { fieldOf } from "../src/paths.ts";

describe("fieldOf", () => {
  it("takes the part after the last dot", () => {
    expect(fieldOf("stats:0.rows.3.delay")).toBe("delay");
    expect(fieldOf("board:1.punctuality")).toBe("punctuality");
  });

  it("gives the whole path when it has no dot", () => {
    expect(fieldOf("delay")).toBe("delay");
    expect(fieldOf("")).toBe("");
  });

  it("gives an empty field for a path ending in a dot", () => {
    expect(fieldOf("stats:0.")).toBe("");
  });
});

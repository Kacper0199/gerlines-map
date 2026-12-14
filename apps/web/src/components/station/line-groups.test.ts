import { describe, expect, it } from "vitest";
import { lineGroupsOf } from "./line-groups.ts";

describe("lineGroupsOf", () => {
  it("groups the lines of a station by kind, fastest first, keeping their order", () => {
    const groups = lineGroupsOf([
      "ICE 1",
      "ICE 18",
      "ECE 20",
      "FLX10",
      "IC 57",
      "RE1",
      "RE8X",
      "IRE 3",
      "RB81",
      "S1",
      "S 11",
      "U3",
      "TGV 9555",
      "NJ 420",
    ]);
    expect(groups).toEqual([
      { kind: "hsr", lines: ["ICE 1", "ICE 18", "TGV 9555"] },
      { kind: "ld", lines: ["ECE 20", "FLX10", "IC 57", "NJ 420"] },
      { kind: "rfast", lines: ["RE1", "RE8X", "IRE 3"] },
      { kind: "reg", lines: ["RB81"] },
      { kind: "sbahn", lines: ["S1", "S 11"] },
      { kind: "other", lines: ["U3"] },
    ]);
  });

  it("leaves out kinds without a line", () => {
    expect(lineGroupsOf(["S5", "S7"])).toEqual([{ kind: "sbahn", lines: ["S5", "S7"] }]);
    expect(lineGroupsOf([])).toEqual([]);
  });
});

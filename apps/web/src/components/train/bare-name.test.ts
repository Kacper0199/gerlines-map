import { describe, expect, it } from "vitest";
import { apiTrainTitle } from "./bare-name.ts";

const labels = {
  line: (line: string) => `Line ${line}`,
  trainNumber: (number: string) => `Train ${number}`,
};

describe("apiTrainTitle", () => {
  it("never leaves a bare number alone", () => {
    expect(apiTrainTitle({ title: "14", line: "14" }, labels)).toBe("Line 14");
    expect(apiTrainTitle({ title: "9580", line: "84" }, labels)).toBe("Train 9580");
    expect(apiTrainTitle({ title: "ICE 1070", line: "4" }, labels)).toBe("ICE 1070");
  });
});

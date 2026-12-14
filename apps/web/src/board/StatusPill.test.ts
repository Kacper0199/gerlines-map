import { describe, expect, it } from "vitest";
import { boardRow } from "./fixtures.ts";
import { expectedTone } from "./StatusPill.tsx";

describe("the tones of a board row", () => {
  it("colours the expected time by its delay class", () => {
    expect(expectedTone(boardRow({ delay: 2 }))).toBe("text-delay-ok-text");
    expect(expectedTone(boardRow({ delay: 4 }))).toBe("text-delay-minor-text");
    expect(expectedTone(boardRow({ delay: 9 }))).toBe("text-delay-major-text");
    expect(expectedTone(boardRow({ delay: -2 }))).toBe("text-delay-ok-text");
    expect(expectedTone(boardRow({ delay: 20 }))).toBe("text-delay-major-text");
    expect(expectedTone(boardRow({ delay: 20 }))).not.toContain("bg-");
  });
});

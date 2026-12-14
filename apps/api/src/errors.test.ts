import { describe, expect, it } from "vitest";
import { errorName } from "./errors.ts";

describe("errorName", () => {
  it("names the error class and leaves its message out", () => {
    expect(errorName(new TypeError("secret detail"))).toBe("TypeError");
  });

  it("uses a custom error's own name", () => {
    const error = new Error("x");
    error.name = "TimeoutError";
    expect(errorName(error)).toBe("TimeoutError");
  });

  it("writes anything else thrown as text", () => {
    expect(errorName("boom")).toBe("boom");
    expect(errorName(42)).toBe("42");
    expect(errorName(undefined)).toBe("undefined");
    expect(errorName(null)).toBe("null");
  });
});

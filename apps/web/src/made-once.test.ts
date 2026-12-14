import { describe, expect, it, vi } from "vitest";
import { madeOnce } from "./made-once.ts";

describe("madeOnce", () => {
  it("makes the value on first use only, and returns the same one after", () => {
    const make = vi.fn(() => ({ id: 1 }));
    const value = madeOnce(make);
    expect(make).not.toHaveBeenCalled();
    const first = value();
    expect(value()).toBe(first);
    expect(make).toHaveBeenCalledTimes(1);
  });
});

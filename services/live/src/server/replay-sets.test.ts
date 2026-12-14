import { expect, it, vi } from "vitest";
import { ReplaySets } from "./replay-sets.ts";

it("names no sets and goes on when the keyframe cannot be read", async () => {
  const write = vi.fn();
  const runner = vi.fn();
  const sets = new ReplaySets({
    root: "/nowhere",
    frames: { read: async () => Buffer.from([1, 2, 3]) },
    heads: [[1000, 10, 10, 10, 1]],
    now: () => 1000,
    runner,
    write,
  });
  await sets.step();
  expect(sets.current()).toBeNull();
  expect(runner).not.toHaveBeenCalled();
  expect(write).toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));
});

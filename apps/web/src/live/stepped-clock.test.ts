import { describe, expect, it } from "vitest";
import { type SteppedClockReply, steppedClock } from "./stepped-clock.ts";

function rig(start = 1_000) {
  let wall = start;
  const replies: SteppedClockReply[] = [];
  const clock = steppedClock(
    () => wall,
    (reply) => replies.push(reply),
  );
  return {
    clock,
    replies,
    pass(ms: number) {
      wall += ms;
    },
  };
}

describe("steppedClock", () => {
  it("reads the wall until a step pins it", () => {
    const { clock, pass } = rig();
    expect(clock.now()).toBe(1_000);
    pass(40);
    expect(clock.now()).toBe(1_040);
  });

  it("pins the clock where the wall stood and moves it on by each step alone", () => {
    const { clock, pass, replies } = rig();
    expect(clock.handle({ type: "stepped-clock", id: 1, advance: 0 })).toBe(true);
    pass(500);
    expect(clock.now()).toBe(1_000);
    clock.handle({ type: "stepped-clock", id: 2, advance: 20 });
    clock.handle({ type: "stepped-clock", id: 3, advance: 20 });
    pass(500);
    expect(clock.now()).toBe(1_040);
    expect(replies.map((reply) => reply.id)).toEqual([1, 2, 3]);
  });

  it("runs with the wall again once released", () => {
    const { clock, pass } = rig();
    clock.handle({ type: "stepped-clock", id: 1, advance: 30 });
    pass(200);
    clock.handle({ type: "stepped-clock", id: 2, advance: null });
    expect(clock.now()).toBe(1_200);
  });

  it("leaves every other message to the worker", () => {
    const { clock, replies } = rig();
    expect(clock.handle({ type: "tick", now: 5 })).toBe(false);
    expect(clock.handle(null)).toBe(false);
    expect(replies).toEqual([]);
  });
});

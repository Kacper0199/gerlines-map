import { describe, expect, it } from "vitest";
import { createWorldClock, playbackPace } from "./clock.ts";

const T0 = Date.parse("2026-11-13T15:00:00Z");

function harness() {
  let wall = 1000;
  const clock = createWorldClock(() => wall);
  return {
    clock,
    wait(ms: number) {
      wall += ms;
    },
  };
}

describe("createWorldClock", () => {
  it("has no time until the map has one", () => {
    const { clock } = harness();
    expect(clock.read()).toBeNull();
    clock.observe(undefined);
    expect(clock.read()).toBeNull();
  });

  it("runs on between two data times at the pace of a live map", () => {
    const { clock, wait } = harness();
    clock.observe(T0);
    wait(4000);
    expect(clock.read()).toBe(T0 + 4000);
  });

  it("takes the pace of a playback from the last two data times", () => {
    const { clock, wait } = harness();
    clock.observe(T0);
    wait(1000);
    clock.observe(T0 + 60_000);
    wait(500);
    expect(clock.read()).toBe(T0 + 60_000 + 30_000);
  });

  it("never runs backwards when the next data time is behind what it showed", () => {
    const { clock, wait } = harness();
    clock.observe(T0);
    wait(16_000);
    const shown = clock.read();
    clock.observe(T0 + 15_000);
    expect(clock.read()).toBe(shown);
    wait(3000);
    expect(clock.read()).toBeGreaterThan(shown ?? 0);
  });

  it("stops running on when the map sends no new data time", () => {
    const { clock, wait } = harness();
    clock.observe(T0);
    wait(10 * 60_000);
    expect(clock.read()).toBe(T0 + 30_000);
  });

  it("stands still while the playback is paused, however fast it ran", () => {
    const { clock, wait } = harness();
    clock.observe(T0, 60);
    wait(1000);
    clock.observe(T0 + 60_000, 60);
    wait(500);
    expect(clock.read()).toBe(T0 + 90_000);
    clock.observe(T0 + 60_000, 0);
    wait(30_000);
    expect(clock.read()).toBe(T0 + 90_000);
    wait(10 * 60_000);
    expect(clock.read()).toBe(T0 + 90_000);
  });

  it("goes on from where it stood when the playback plays again", () => {
    const { clock, wait } = harness();
    clock.observe(T0, 60);
    wait(500);
    clock.observe(T0, 0);
    wait(45_000);
    clock.observe(T0, 60);
    wait(1000);
    expect(clock.read()).toBe(T0 + 30_000 + 60_000);
  });

  it("runs at the speed a playback names, from the first data time on", () => {
    const { clock, wait } = harness();
    clock.observe(T0, 30);
    wait(1000);
    expect(clock.read()).toBe(T0 + 30_000);
    clock.observe(T0 + 30_000, 5);
    wait(1000);
    expect(clock.read()).toBe(T0 + 35_000);
  });

  it("does not run while a playback loads or seeks", () => {
    expect(playbackPace(null)).toBeUndefined();
    expect(playbackPace({ phase: "playing", speed: 60 })).toBe(60);
    for (const phase of ["paused", "seeking", "opening", "ended", "error"]) {
      expect(playbackPace({ phase, speed: 60 })).toBe(0);
    }
  });

  it("follows a jump of the reader at once, back as well as forward", () => {
    const { clock, wait } = harness();
    clock.observe(T0);
    wait(2000);
    clock.read();
    clock.observe(T0 - 3_600_000);
    expect(clock.read()).toBe(T0 - 3_600_000);
    wait(1000);
    clock.observe(T0 + 7_200_000);
    expect(clock.read()).toBe(T0 + 7_200_000);
  });
});

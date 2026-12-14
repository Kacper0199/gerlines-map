import { afterEach, describe, expect, it, vi } from "vitest";
import { gated, readGate, StatsBusyError, WAITING_PER_SLOT } from "./reads.ts";

describe("readGate", () => {
  it("counts each read by the queries it runs at once", () => {
    const gate = readGate(6);
    expect(gate.tryEnter(4)).toBe(true);
    expect(gate.tryEnter(3)).toBe(false);
    expect(gate.tryEnter(2)).toBe(true);
    expect(gate.inFlight()).toBe(6);
    gate.leave(4);
    expect(gate.inFlight()).toBe(2);
    expect(gate.tryEnter(3)).toBe(true);
  });

  it("lets a read heavier than the gate run alone", () => {
    const gate = readGate(2);
    expect(gate.tryEnter(5)).toBe(true);
    expect(gate.inFlight()).toBe(2);
    expect(gate.tryEnter()).toBe(false);
    gate.leave(5);
    expect(gate.inFlight()).toBe(0);
  });

  it("gives the queries of a read back when it fails or the gate is full", async () => {
    const gate = readGate(6);
    await expect(gated(gate, () => Promise.reject(new Error("timeout")), 6)).rejects.toThrow(
      "timeout",
    );
    expect(gate.inFlight()).toBe(0);
    gate.tryEnter(4);
    await expect(gated(gate, async () => 1, 3)).rejects.toBeInstanceOf(StatsBusyError);
    expect(gate.inFlight()).toBe(4);
    expect(await gated(gate, async () => 1, 2)).toBe(1);
    expect(gate.inFlight()).toBe(4);
  });
});

describe("readGate with a wait", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("lets a read wait for room instead of refusing it", async () => {
    vi.useFakeTimers();
    const gate = readGate(6, { waitMs: 4_000 });
    expect(gate.tryEnter(6)).toBe(true);
    const second = gated(gate, async () => "second", 3);
    expect(gate.waiting()).toBe(1);
    await vi.advanceTimersByTimeAsync(50);
    gate.leave(6);
    await expect(second).resolves.toBe("second");
    expect(gate.inFlight()).toBe(0);
    expect(gate.waiting()).toBe(0);
  });

  it("refuses with StatsBusyError when the wait runs out", async () => {
    vi.useFakeTimers();
    const gate = readGate(2, { waitMs: 1_000 });
    gate.tryEnter(2);
    const late = gated(gate, async () => 1);
    const settled = expect(late).rejects.toBeInstanceOf(StatsBusyError);
    await vi.advanceTimersByTimeAsync(1_000);
    await settled;
    expect(gate.waiting()).toBe(0);
    expect(gate.inFlight()).toBe(2);
  });

  it("admits the line first come first served and keeps tryEnter behind it", async () => {
    vi.useFakeTimers();
    const gate = readGate(6, { waitMs: 4_000 });
    gate.tryEnter(6);
    const order: string[] = [];
    const big = gate.enter(6).then((admitted) => order.push(`big ${admitted}`));
    const small = gate.enter(1).then((admitted) => order.push(`small ${admitted}`));
    expect(gate.tryEnter(1)).toBe(false);
    gate.leave(6);
    await big;
    expect(order).toEqual(["big true"]);
    expect(gate.inFlight()).toBe(6);
    gate.leave(6);
    await small;
    expect(order).toEqual(["big true", "small true"]);
    expect(gate.inFlight()).toBe(1);
  });

  it("lets the reads behind a timed out read in when it leaves the line", async () => {
    vi.useFakeTimers();
    const gate = readGate(6, { waitMs: 1_000 });
    gate.tryEnter(4);
    const big = gate.enter(6);
    await vi.advanceTimersByTimeAsync(500);
    const small = gate.enter(2);
    expect(gate.waiting()).toBe(2);
    await vi.advanceTimersByTimeAsync(500);
    await expect(big).resolves.toBe(false);
    await expect(small).resolves.toBe(true);
    expect(gate.inFlight()).toBe(6);
  });
});

describe("the limits of the waiting line", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses at once when four times the gate already waits", async () => {
    vi.useFakeTimers();
    const gate = readGate(2, { waitMs: 4_000 });
    gate.tryEnter(2);
    const waiting = Array.from({ length: WAITING_PER_SLOT * 2 }, (_, index) =>
      gate.enter(1, { client: `client ${index}` }),
    );
    expect(gate.waiting()).toBe(8);
    await expect(gate.enter(1, { client: "late" })).resolves.toBe(false);
    gate.leave(2);
    await expect(Promise.all(waiting.slice(0, 2))).resolves.toEqual([true, true]);
  });

  it("lets one client wait with at most two reads", async () => {
    vi.useFakeTimers();
    const gate = readGate(1, { waitMs: 4_000 });
    gate.tryEnter(1);
    void gate.enter(1, { client: "a" });
    void gate.enter(1, { client: "a" });
    await expect(gate.enter(1, { client: "a" })).resolves.toBe(false);
    const other = gate.enter(1, { client: "b" });
    expect(gate.waiting()).toBe(3);
    await vi.advanceTimersByTimeAsync(4_000);
    await expect(other).resolves.toBe(false);
    expect(gate.waiting()).toBe(0);
  });

  it("takes a read out of the line when its request is given up", async () => {
    vi.useFakeTimers();
    const gate = readGate(1, { waitMs: 4_000 });
    gate.tryEnter(1);
    const controller = new AbortController();
    const given = gate.enter(1, { client: "a", signal: controller.signal });
    const after = gate.enter(1, { client: "b" });
    controller.abort();
    await expect(given).resolves.toBe(false);
    expect(gate.waiting()).toBe(1);
    gate.leave(1);
    await expect(after).resolves.toBe(true);
    const aborted = new AbortController();
    aborted.abort();
    await expect(gate.enter(1, { signal: aborted.signal })).resolves.toBe(false);
  });

  it("calls each listener once when room frees up", () => {
    const gate = readGate(1);
    gate.tryEnter(1);
    const called = vi.fn();
    gate.whenFree(called);
    gate.whenFree(called);
    expect(called).not.toHaveBeenCalled();
    gate.leave(1);
    expect(called).toHaveBeenCalledTimes(2);
    gate.tryEnter(1);
    gate.leave(1);
    expect(called).toHaveBeenCalledTimes(2);
  });
});

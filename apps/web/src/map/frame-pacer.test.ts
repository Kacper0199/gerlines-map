import { describe, expect, it } from "vitest";
import type { WorkerRequest } from "../motion/protocol.ts";
import type { WorkerLike } from "../motion/worker-client.ts";
import {
  AWAKE_MS,
  FramePacer,
  mapBusy,
  mayPace,
  SLOW_AFTER_REFUSED,
  SLOW_FRAME_MS,
  wakingWorker,
} from "./frame-pacer.ts";

function refuse(pacer: FramePacer, times: number): void {
  for (let index = 0; index < times; index++) pacer.answered(false);
}

describe("FramePacer", () => {
  it("asks for a frame on every animation frame while frames get drawn", () => {
    const pacer = new FramePacer();
    expect(pacer.due(0, false)).toBe(true);
    pacer.answered(true);
    expect(pacer.due(16, false)).toBe(true);
  });

  it("slows down once the map has refused enough frames in a row", () => {
    const pacer = new FramePacer();
    refuse(pacer, SLOW_AFTER_REFUSED - 1);
    expect(pacer.due(0, false)).toBe(true);
    pacer.answered(false);
    expect(pacer.due(16, false)).toBe(false);
    expect(pacer.due(SLOW_FRAME_MS - 1, false)).toBe(false);
    expect(pacer.due(SLOW_FRAME_MS, false)).toBe(true);
  });

  it("stays slow after a single drawn frame and goes back to every frame after two in a row", () => {
    const pacer = new FramePacer();
    refuse(pacer, SLOW_AFTER_REFUSED);
    pacer.due(0, false);
    pacer.answered(true);
    expect(pacer.due(16, false)).toBe(false);
    pacer.answered(false);
    pacer.answered(true);
    expect(pacer.due(32, false)).toBe(false);
    pacer.answered(true);
    expect(pacer.due(48, false)).toBe(true);
  });

  it("asks on every animation frame while the map is busy, and the refusals start again from zero", () => {
    const pacer = new FramePacer();
    refuse(pacer, SLOW_AFTER_REFUSED);
    pacer.due(0, false);
    expect(pacer.due(16, true)).toBe(true);
    refuse(pacer, SLOW_AFTER_REFUSED - 1);
    expect(pacer.due(32, false)).toBe(true);
  });

  it("counts the slow interval from the last frame it asked for", () => {
    const pacer = new FramePacer();
    refuse(pacer, SLOW_AFTER_REFUSED);
    expect(pacer.due(1000, false)).toBe(true);
    expect(pacer.due(1000 + SLOW_FRAME_MS / 2, false)).toBe(false);
    expect(pacer.due(1000 + SLOW_FRAME_MS, false)).toBe(true);
  });

  it("asks on every animation frame for a while after it was woken", () => {
    const pacer = new FramePacer();
    refuse(pacer, SLOW_AFTER_REFUSED);
    pacer.due(0, false);
    pacer.wake(10);
    expect(pacer.due(20, false)).toBe(true);
    expect(pacer.due(10 + AWAKE_MS - 1, false)).toBe(true);
    refuse(pacer, SLOW_AFTER_REFUSED);
    expect(pacer.due(10 + AWAKE_MS, false)).toBe(false);
    expect(pacer.due(9 + AWAKE_MS + SLOW_FRAME_MS, false)).toBe(true);
  });
});

describe("mayPace", () => {
  it("lets a flat view below zoom 10 slow down, where the fastest train moves under 2 pixels a second", () => {
    expect(mayPace(5.4, 0)).toBe(true);
    expect(mayPace(9.99, 0)).toBe(true);
    expect(mayPace(10, 0)).toBe(false);
    expect(mayPace(6, 30)).toBe(false);
  });
});

describe("mapBusy", () => {
  const still = {
    repaintAlways: false,
    selected: false,
    cars: false,
    moving: false,
    zoom: 5.4,
    pitch: 0,
  };

  it("is idle in a still, flat national view with nothing selected", () => {
    expect(mapBusy(still)).toBe(false);
  });

  it("is busy with every frame drawn, a selection, cars, a moving camera, a close or a tilted view", () => {
    for (const patch of [
      { repaintAlways: true },
      { selected: true },
      { cars: true },
      { moving: true },
      { zoom: 10 },
      { pitch: 20 },
    ]) {
      expect(mapBusy({ ...still, ...patch })).toBe(true);
    }
  });
});

describe("wakingWorker", () => {
  it("wakes on every instruction that changes what the worker draws, not on ticks and questions", () => {
    const posted: WorkerRequest[] = [];
    const inner: WorkerLike = {
      postMessage: (message) => posted.push(message),
      addEventListener: () => undefined,
      terminate: () => undefined,
    };
    let woken = 0;
    const worker = wakingWorker(inner, () => woken++);
    worker.postMessage({ type: "tick", now: 1 });
    worker.postMessage({ type: "diagnostics" });
    worker.postMessage({ type: "continuity", action: "report" });
    worker.postMessage({ type: "visibility", hidden: false });
    expect(woken).toBe(0);
    worker.postMessage({ type: "colour-mode", mode: "delay" });
    worker.postMessage({ type: "select", id: "a" });
    expect(woken).toBe(2);
    expect(posted.map((message) => message.type)).toEqual([
      "tick",
      "diagnostics",
      "continuity",
      "visibility",
      "colour-mode",
      "select",
    ]);
  });
});

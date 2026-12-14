import { describe, expect, it } from "vitest";
import { CameraLimit, CameraOwnership } from "./camera-owner.ts";

describe("CameraOwnership", () => {
  it("gives the camera back to the line a train took it from, which places it again", () => {
    const camera = new CameraOwnership();
    camera.take("line");
    camera.take("selection");
    camera.take("follow");
    camera.take("selection");
    expect(camera.leave("selection", "follow")).toBe(false);
    expect(camera.owner).toBe("line");
    expect(camera.leave("line")).toBe(true);
    expect(camera.owner).toBe("free");
  });

  it("forgets a line that closes under a train card, so the train's camera goes to rest in the end", () => {
    const camera = new CameraOwnership();
    camera.take("journey");
    camera.take("selection");
    expect(camera.leave("journey")).toBe(false);
    expect(camera.owner).toBe("selection");
    expect(camera.leave("selection", "follow")).toBe(true);
    expect(camera.owner).toBe("free");
  });

  it("does not hand the camera back to a view that another view replaced", () => {
    const camera = new CameraOwnership();
    camera.take("line");
    camera.take("selection");
    camera.take("journey");
    camera.take("selection");
    expect(camera.leave("selection")).toBe(false);
    expect(camera.owner).toBe("journey");
  });

  it("starts free and names the owner that took the camera", () => {
    const camera = new CameraOwnership();
    expect(camera.owner).toBe("free");
    camera.take("selection");
    expect(camera.owner).toBe("selection");
    expect(camera.guest).toBe(false);
    camera.take("line");
    expect(camera.guest).toBe(true);
    camera.take("journey");
    expect(camera.guest).toBe(true);
  });

  it("lets only the owner give the camera back", () => {
    const camera = new CameraOwnership();
    camera.take("selection");
    camera.take("line");
    expect(camera.leave("selection", "follow")).toBe(false);
    expect(camera.owner).toBe("line");
    expect(camera.leave("line")).toBe(true);
    expect(camera.owner).toBe("free");
  });
});

function limitHarness(
  start: { rest?: number; value?: number; settles?: boolean; instant?: boolean } = {},
) {
  const state = {
    rest: start.rest ?? 0,
    value: start.value ?? 0,
    moving: false,
    applied: [] as number[],
    settled: [] as number[],
  };
  let handlers: (() => void)[] = [];
  const deferred: (() => void)[] = [];
  const limit = new CameraLimit({
    rest: () => state.rest,
    value: () => state.value,
    apply: (value) => state.applied.push(value),
    isMoving: () => state.moving,
    onceMoveEnd: (callback) => {
      handlers.push(callback);
      return () => {
        handlers = handlers.filter((entry) => entry !== callback);
      };
    },
    defer: (callback) => deferred.push(callback),
    ...(start.settles
      ? {
          settle: (limit: number) => {
            state.settled.push(limit);
            if (start.instant) state.value = limit;
            else state.moving = true;
          },
        }
      : {}),
  });
  return {
    limit,
    state,
    waiting: () => handlers.length,
    /** The move under way ends: the handlers run, then what they deferred, as after the caller returned. */
    moveEnd(then?: () => void) {
      const due = handlers;
      handlers = [];
      for (const handler of due) handler();
      then?.();
      for (const callback of deferred.splice(0)) callback();
    },
  };
}

describe("CameraLimit", () => {
  it("rises at once to the largest hold", () => {
    const t = limitHarness();
    t.limit.hold("selection", 60);
    t.limit.hold("line", 68);
    expect(t.state.applied).toEqual([60, 68]);
    expect(t.limit.held).toBe(true);
  });

  it("keeps the larger hold when the smaller one goes, and the other way round", () => {
    const t = limitHarness();
    t.limit.hold("selection", 60);
    t.limit.hold("line", 68);
    t.limit.drop("selection");
    expect(t.state.applied.at(-1)).toBe(68);
    t.limit.drop("line");
    expect(t.state.applied.at(-1)).toBe(0);
    expect(t.limit.held).toBe(false);
  });

  it("falls only after the move that brings the camera inside the lower limit", () => {
    const t = limitHarness();
    t.limit.hold("selection", 60);
    t.state.value = 55;
    t.state.moving = true;
    t.limit.drop("selection");
    expect(t.state.applied).toEqual([60]);
    expect(t.waiting()).toBe(1);
    t.state.value = 0;
    t.state.moving = false;
    t.moveEnd();
    expect(t.state.applied).toEqual([60, 0]);
    expect(t.waiting()).toBe(0);
  });

  it("does not fall when a flight that took over ended the move and holds the limit", () => {
    const t = limitHarness();
    t.limit.hold("selection", 60);
    t.state.value = 55;
    t.state.moving = true;
    t.limit.drop("selection");
    t.state.moving = false;
    t.moveEnd(() => {
      t.limit.hold("line", 68);
      t.state.moving = true;
    });
    expect(t.state.applied).toEqual([60, 68]);
    t.state.value = 62;
    t.state.moving = false;
    t.moveEnd();
    expect(t.state.applied).toEqual([60, 68]);
  });

  it("waits for the next flight when the move was only cut short by it", () => {
    const t = limitHarness();
    t.limit.hold("selection", 60);
    t.state.value = 55;
    t.state.moving = true;
    t.limit.drop("selection");
    t.state.value = 30;
    t.state.moving = false;
    t.moveEnd(() => {
      t.state.moving = true;
    });
    expect(t.state.applied).toEqual([60]);
    expect(t.waiting()).toBe(1);
    t.state.value = 0;
    t.state.moving = false;
    t.moveEnd();
    expect(t.state.applied).toEqual([60, 0]);
  });

  it("puts a camera that stands still outside the lower limit inside it", () => {
    const t = limitHarness();
    t.limit.hold("selection", 60);
    t.state.value = 30;
    t.limit.drop("selection");
    expect(t.state.applied).toEqual([60, 0]);
  });

  it("takes its request for the move end back when the limit rises again", () => {
    const t = limitHarness();
    t.limit.hold("selection", 60);
    t.state.value = 55;
    t.state.moving = true;
    t.limit.drop("selection");
    expect(t.waiting()).toBe(1);
    t.limit.hold("selection", 60);
    expect(t.waiting()).toBe(0);
    expect(t.state.applied).toEqual([60]);
  });

  it("leaves no handler behind when a cut needs no move", () => {
    const t = limitHarness();
    t.limit.hold("line", 68);
    t.state.value = 0;
    t.limit.drop("line");
    expect(t.waiting()).toBe(0);
    expect(t.state.applied).toEqual([68, 0]);
  });

  it("follows the map's own limit when the relief goes on and off", () => {
    const t = limitHarness();
    t.state.rest = 60;
    t.limit.sync();
    expect(t.state.applied).toEqual([60]);
    t.state.value = 50;
    t.state.moving = true;
    t.state.rest = 0;
    t.limit.sync();
    expect(t.state.applied).toEqual([60]);
    t.state.value = 0;
    t.state.moving = false;
    t.moveEnd();
    expect(t.state.applied).toEqual([60, 0]);
  });

  it("applies nothing while the limit is what the map already has", () => {
    const t = limitHarness({ rest: 17, value: 12 });
    t.limit.sync();
    t.limit.drop("follow");
    expect(t.state.applied).toEqual([]);
  });

  it("eases a still camera back inside a lower limit before the limit falls, so the zoom does not snap", () => {
    const t = limitHarness({ rest: 20, value: 19.4, settles: true });
    t.state.rest = 17;
    t.limit.sync();
    expect(t.state.settled).toEqual([17]);
    expect(t.state.applied).toEqual([]);
    expect(t.waiting()).toBe(1);
    t.state.value = 17;
    t.state.moving = false;
    t.moveEnd();
    expect(t.state.applied).toEqual([17]);
    expect(t.state.settled).toEqual([17]);
  });

  it("falls at once when the way back takes no time, as under reduced motion", () => {
    const t = limitHarness({ rest: 20, value: 19.4, settles: true, instant: true });
    t.state.rest = 17;
    t.limit.sync();
    expect(t.state.settled).toEqual([17]);
    expect(t.state.applied).toEqual([17]);
    expect(t.waiting()).toBe(0);
  });

  it("does not ease a camera that is inside the lower limit, nor one still on its way", () => {
    const t = limitHarness({ rest: 20, value: 16, settles: true });
    t.state.rest = 17;
    t.limit.sync();
    expect(t.state.settled).toEqual([]);
    expect(t.state.applied).toEqual([17]);
    t.state.rest = 20;
    t.limit.sync();
    t.state.value = 19;
    t.state.moving = true;
    t.state.rest = 17;
    t.limit.sync();
    expect(t.state.settled).toEqual([]);
    expect(t.waiting()).toBe(1);
  });
});

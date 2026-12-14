import { describe, expect, it } from "vitest";
import { type SteppedClockMessage, steppedClock } from "../live/stepped-clock.ts";
import { SteppedFrames, type SteppedLoop } from "./stepped-frames.ts";

type Listener = (event: MessageEvent) => void;

/**
 * A worker on a pinned clock that answers each tick with the train where it is at that instant, 20 m a second east,
 * and the stepped clock's replies after it; its messages reach the page a task later, in the order sent.
 */
function rig() {
  const listeners = new Set<Listener>();
  const deliver = (data: unknown) =>
    setTimeout(() => {
      for (const listener of listeners) listener({ data } as MessageEvent);
    });
  let wall = 50_000;
  const clock = steppedClock(() => wall, deliver);
  const asked: number[] = [];
  let shown: number | null = null;
  const events: string[] = [];
  const worker = {
    postMessage(message: SteppedClockMessage | { type: "tick" }) {
      if (clock.handle(message)) return;
      deliver({ type: "frame", at: clock.now() });
    },
    addEventListener: (_: "message", listener: Listener) => listeners.add(listener),
    removeEventListener: (_: "message", listener: Listener) => listeners.delete(listener),
  };
  listeners.add((event) => {
    if (event.data.type === "frame") asked.push(event.data.at);
  });
  const loop: SteppedLoop = {
    map: {
      getCenter: () => ({ lng: shown ?? 0, lat: 0 }) as ReturnType<SteppedLoop["map"]["getCenter"]>,
      getCenterElevation: () => 0,
      getCenterClampedToGround: () => true,
      getZoom: () => 16,
      getBearing: () => 0,
      getPitch: () => 0,
    },
    worker,
    hold: () => events.push("hold"),
    release: () => events.push("release"),
    frame: () => {
      const at = asked.shift();
      if (at !== undefined) shown = (at - 50_000) / 1000;
      worker.postMessage({ type: "tick" });
    },
    selected: () => (shown === null ? null : { lon: shown * 20, lat: 0 }),
  };
  return {
    loop,
    events,
    passWall(ms: number) {
      wall += ms;
    },
  };
}

describe("SteppedFrames", () => {
  it("holds the loop once and steps the worker's clock by the frame time, whatever the wall does", async () => {
    const { loop, events, passWall } = rig();
    let display = 1_000;
    const waited: number[] = [];
    const stepped = new SteppedFrames(
      loop,
      () => display,
      async (ms) => {
        waited.push(ms);
        display += ms;
      },
    );
    passWall(7_000);
    const first = await stepped.frames(4, 50);
    passWall(3_000);
    const second = await stepped.frames(3, 50);
    expect(events).toEqual(["hold"]);
    const rows = [...first, ...second];
    expect(rows.map((row) => row.time)).toEqual([1050, 1100, 1150, 1200, 1250, 1300, 1350]);
    expect(waited, "no step runs ahead of the display").toEqual([50, 50, 50, 50, 50, 50, 50]);
    const trains = rows.slice(1).map((row) => row.train?.lon as number);
    const steps = trains.slice(1).map((lon, index) => lon - (trains[index] as number));
    expect(steps).toEqual([1, 1, 1, 1, 1]);
  });

  it("gives the clock back to the wall and the loop back to the display", async () => {
    const { loop, events } = rig();
    const stepped = new SteppedFrames(loop, () => 1e9);
    await stepped.frames(1, 16);
    await stepped.release();
    await stepped.release();
    expect(events).toEqual(["hold", "release"]);
    expect(stepped.holding).toBe(false);
  });

  it("refuses a second run of frames, or a release, while one is stepping, and steps again after it", async () => {
    const stepped = new SteppedFrames(rig().loop, () => 1e9);
    const first = stepped.frames(3, 16);
    await expect(stepped.frames(2, 16)).rejects.toThrow(/already being stepped/);
    await expect(stepped.release()).rejects.toThrow(/being stepped/);
    expect(await first).toHaveLength(3);
    expect(await stepped.frames(2, 16)).toHaveLength(2);
    await stepped.release();
    expect(stepped.holding).toBe(false);
  });

  it("refuses frame counts and times that are not steps", async () => {
    const stepped = new SteppedFrames(rig().loop, () => 1e9);
    await expect(stepped.frames(0, 16)).rejects.toThrow(RangeError);
    await expect(stepped.frames(2.5, 16)).rejects.toThrow(RangeError);
    await expect(stepped.frames(3, 0)).rejects.toThrow(RangeError);
    await expect(stepped.frames(3, Number.NaN)).rejects.toThrow(RangeError);
  });
});

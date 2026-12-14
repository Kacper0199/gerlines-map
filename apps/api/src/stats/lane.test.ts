import { describe, expect, it } from "vitest";
import { LaneHeld, ReadLane, SourcesLaneFullError, SourcesNotWaitedError } from "./lane.ts";

const waiting = (ms: number) => ({ remainingMs: () => ms });
const gone = { remainingMs: () => 0 };

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("the sources read lane", () => {
  it("runs at most its size of reads at once, the others in turn", async () => {
    const lane = new ReadLane({ size: 1 });
    const first = deferred<string>();
    const started: string[] = [];
    const a = lane.read(() => {
      started.push("a");
      return first.promise;
    }, waiting(1_000));
    const b = lane.read(async () => {
      started.push("b");
      return "b";
    }, waiting(1_000));
    expect(started).toEqual(["a"]);
    expect(lane.running).toBe(1);
    expect(lane.queued).toBe(1);
    first.resolve("a");
    expect(await a.result).toBe("a");
    expect(await b.result).toBe("b");
    expect(started).toEqual(["a", "b"]);
  });

  it("gives a read the longest time an answer still waits for it as its timeout", async () => {
    const lane = new ReadLane({ size: 1, finishMs: 0 });
    const block = deferred<void>();
    lane.read(() => block.promise, waiting(1_000));
    const timeouts: number[] = [];
    const read = lane.read(async (timeoutMs) => {
      timeouts.push(timeoutMs);
    }, waiting(300));
    read.join(waiting(800.6));
    block.resolve();
    await read.result;
    expect(timeouts).toEqual([800]);
  });

  it("lets a read finish past its answer's deadline while no other answer waits for the lane", async () => {
    const lane = new ReadLane({ size: 1, finishMs: 1_500 });
    const block = deferred<void>();
    lane.read(() => block.promise, waiting(1_000));
    const timeouts: number[] = [];
    const own = waiting(500);
    const first = lane.read(async (timeoutMs) => {
      timeouts.push(timeoutMs);
    }, own);
    const second = lane.read(async (timeoutMs) => {
      timeouts.push(timeoutMs);
    }, own);
    block.resolve();
    await Promise.all([first.result, second.result]);
    expect(timeouts).toEqual([2_000, 2_000]);
  });

  it("keeps the deadline as the timeout of a read while another answer waits behind it", async () => {
    const lane = new ReadLane({ size: 1, finishMs: 1_500 });
    const block = deferred<void>();
    lane.read(() => block.promise, waiting(1_000));
    const timeouts: number[] = [];
    const mine = lane.read(async (timeoutMs) => {
      timeouts.push(timeoutMs);
    }, waiting(500));
    const theirs = lane.read(async (timeoutMs) => {
      timeouts.push(timeoutMs);
    }, waiting(800));
    block.resolve();
    await Promise.all([mine.result, theirs.result]);
    expect(timeouts).toEqual([500, 2_300]);
  });

  it("never starts a read whose answers have all stopped waiting by its turn", async () => {
    const lane = new ReadLane({ size: 1 });
    const block = deferred<void>();
    lane.read(() => block.promise, waiting(1_000));
    let ran = false;
    let remaining = 500;
    const read = lane.read(
      async () => {
        ran = true;
      },
      { remainingMs: () => remaining },
    );
    remaining = 0;
    block.resolve();
    await expect(read.result).rejects.toBeInstanceOf(SourcesNotWaitedError);
    expect(ran).toBe(false);
    expect(lane.running).toBe(0);
  });

  it("starts no read with less than its least time left", async () => {
    const lane = new ReadLane({ size: 1, minimumMs: 20 });
    await expect(lane.read(async () => "never", waiting(19)).result).rejects.toBeInstanceOf(
      SourcesNotWaitedError,
    );
    expect(await lane.read(async () => "read", waiting(20)).result).toBe("read");
  });

  it("keeps a queued read for an answer that joined it while the first stopped waiting", async () => {
    const lane = new ReadLane({ size: 1 });
    const block = deferred<void>();
    lane.read(() => block.promise, waiting(1_000));
    const read = lane.read(async () => "read", gone);
    read.join(waiting(400));
    block.resolve();
    expect(await read.result).toBe("read");
  });

  it("refuses a read past its queue rather than holding it", async () => {
    const lane = new ReadLane({ size: 1, queueMax: 1 });
    const block = deferred<void>();
    lane.read(() => block.promise, waiting(1_000));
    lane.read(async () => undefined, waiting(1_000));
    await expect(lane.read(async () => undefined, waiting(1_000)).result).rejects.toBeInstanceOf(
      SourcesLaneFullError,
    );
    block.resolve();
  });

  it("frees the place of a failing read for the next one", async () => {
    const lane = new ReadLane({ size: 1 });
    const failing = lane.read(async () => {
      throw new Error("statement timeout");
    }, waiting(1_000));
    const next = lane.read(async () => "next", waiting(1_000));
    await expect(failing.result).rejects.toThrow("statement timeout");
    expect(await next.result).toBe("next");
  });
});

describe("a value read through the lane and held", () => {
  it("reads once for answers that ask while it is read, and holds it for its time", async () => {
    let at = 0;
    let reads = 0;
    const held = new LaneHeld(
      new ReadLane(),
      async () => {
        reads += 1;
        return `value ${reads}`;
      },
      1_000,
      () => at,
    );
    const [a, b] = await Promise.all([held.get(waiting(500)), held.get(waiting(500))]);
    expect([a, b, reads]).toEqual(["value 1", "value 1", 1]);
    at = 999;
    expect(await held.get(waiting(500))).toBe("value 1");
    at = 1_000;
    expect(await held.get(waiting(500))).toBe("value 2");
  });

  it("reads again for another key, and does not hold a failed read", async () => {
    let reads = 0;
    const held = new LaneHeld(
      new ReadLane(),
      async (_timeoutMs, key) => {
        reads += 1;
        if (reads === 2) throw new Error("away");
        return key;
      },
      60_000,
      () => 0,
    );
    expect(await held.get(waiting(500), "2026-11-05")).toBe("2026-11-05");
    await expect(held.get(waiting(500), "2026-11-06")).rejects.toThrow("away");
    expect(await held.get(waiting(500), "2026-11-06")).toBe("2026-11-06");
    expect(reads).toBe(3);
  });
});

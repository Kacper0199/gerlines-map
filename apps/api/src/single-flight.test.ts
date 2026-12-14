import { describe, expect, it } from "vitest";
import { singleFlight } from "./single-flight.ts";

describe("singleFlight", () => {
  it("runs one read for identical keys in flight and shares its answer", async () => {
    const shared = singleFlight();
    let reads = 0;
    let finish: (value: string) => void = () => {};
    const read = () => {
      reads += 1;
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    };
    const first = shared.run("board|a", read);
    const second = shared.run("board|a", read);
    expect(shared.size()).toBe(1);
    finish("answer");
    await expect(first).resolves.toBe("answer");
    await expect(second).resolves.toBe("answer");
    expect(reads).toBe(1);
    expect(shared.size()).toBe(0);
  });

  it("reads again once the earlier read settled, and keeps other keys apart", async () => {
    const shared = singleFlight();
    let reads = 0;
    const read = async () => ++reads;
    expect(await shared.run("a", read)).toBe(1);
    expect(await shared.run("a", read)).toBe(2);
    const [b, c] = await Promise.all([shared.run("b", read), shared.run("c", read)]);
    expect(new Set([b, c]).size).toBe(2);
  });

  it("passes a failure to every waiter and forgets it", async () => {
    const shared = singleFlight();
    const failing = () => Promise.reject(new Error("busy"));
    const both = [shared.run("a", failing), shared.run("a", failing)];
    await expect(both[0]).rejects.toThrow("busy");
    await expect(both[1]).rejects.toThrow("busy");
    expect(shared.size()).toBe(0);
    await expect(shared.run("a", async () => "again")).resolves.toBe("again");
  });
});

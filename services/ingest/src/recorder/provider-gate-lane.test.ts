import { describe, expect, it } from "vitest";
import { VirtualClock } from "../testing/virtual-clock.ts";
import { ProviderGate, providerHost } from "./provider-gate.ts";
import { Semaphore } from "./semaphore.ts";

const START = Date.parse("2026-11-13T00:00:00Z");
const limits = {
  "opendata.dwd.de": { capacity: 2, refillEveryMs: 20_000 },
  "opendata.dwd.de/sweep": { capacity: 1, refillEveryMs: 1_000 },
  "warnung.bund.de": { capacity: 2, refillEveryMs: 20_000 },
  "db-timetables": { capacity: 1, refillEveryMs: 1_500, serial: true },
  "fast.example": { capacity: 10, refillEveryMs: 1 },
};

describe("gate lanes and host pauses", () => {
  it("names the host of a provider key", () => {
    expect(providerHost("opendata.dwd.de/sweep")).toBe("opendata.dwd.de");
    expect(providerHost("db-timetables")).toBe("db-timetables");
  });

  it("admits one request of a lane at a time, across providers, and leaves other slots free", async () => {
    const clock = new VirtualClock(START);
    const inFlight = new Semaphore(3);
    const gate = new ProviderGate({ clock, limits, inFlight });
    const signal = new AbortController().signal;
    let busy = 0;
    let most = 0;
    const slow = async () => {
      busy += 1;
      most = Math.max(most, busy);
      await clock.sleep(30_000);
      busy -= 1;
    };
    const lane = [
      gate.run("opendata.dwd.de/sweep", signal, slow, "hazards"),
      gate.run("opendata.dwd.de", signal, slow, "hazards"),
      gate.run("warnung.bund.de", signal, slow, "hazards"),
    ];
    let feedAdmittedAt = 0;
    const feed = gate.run("gtfs.example", signal, async () => {
      feedAdmittedAt = clock.now();
    });
    await clock.runUntil(START + 120_000);
    await Promise.all([...lane, feed]);
    expect(most).toBe(1);
    expect(feedAdmittedAt).toBe(START);
  });

  it("pauses every key of a host after a 429 on one of them, and no other host", async () => {
    const clock = new VirtualClock(START);
    const gate = new ProviderGate({ clock, limits, inFlight: new Semaphore(3) });
    const signal = new AbortController().signal;
    gate.pause("opendata.dwd.de/sweep", 60_000);
    const admitted: Record<string, number> = {};
    const at = (key: string) => async () => {
      admitted[key] = clock.now();
    };
    const runs = [
      "opendata.dwd.de",
      "opendata.dwd.de/sweep",
      "warnung.bund.de",
      "db-timetables",
    ].map((key) => gate.run(key, signal, at(key)));
    await clock.runUntil(START + 120_000);
    await Promise.all(runs);
    expect(admitted).toEqual({
      "opendata.dwd.de": START + 60_000,
      "opendata.dwd.de/sweep": START + 60_000,
      "warnung.bund.de": START,
      "db-timetables": START,
    });
  });

  it("holds the lane only while a request is in flight: a paused provider leaves the others free", async () => {
    const clock = new VirtualClock(START);
    const gate = new ProviderGate({ clock, limits, inFlight: new Semaphore(3) });
    const signal = new AbortController().signal;
    gate.pause("opendata.dwd.de", 15 * 60_000);
    const started: Record<string, number> = {};
    const fetch = (key: string) => async () => {
      started[key] = clock.now();
      await clock.sleep(300);
    };
    const runs = [
      gate.run("opendata.dwd.de", signal, fetch("dwd"), "hazards"),
      gate.run("opendata.dwd.de/sweep", signal, fetch("dwd sweep"), "hazards", "sweep"),
      gate.run("warnung.bund.de", signal, fetch("nina"), "hazards"),
    ];
    await clock.runUntil(START + 20 * 60_000);
    await Promise.all(runs);
    expect(started.nina).toBe(START);
    expect(started.dwd).toBe(START + 15 * 60_000);
    expect(started["dwd sweep"]).toBeGreaterThanOrEqual(START + 15 * 60_000);
  });

  it("gives the lane back when a pause begins while a request waits for it, and queues again", async () => {
    const clock = new VirtualClock(START);
    const gate = new ProviderGate({ clock, limits, inFlight: new Semaphore(3) });
    const signal = new AbortController().signal;
    const order: string[] = [];
    const fetch = (key: string, ms: number) => async () => {
      order.push(`${key}@${(clock.now() - START) / 1000}`);
      await clock.sleep(ms);
    };
    const first = gate.run("warnung.bund.de", signal, fetch("nina", 10_000), "hazards");
    const waiting = gate.run("opendata.dwd.de", signal, fetch("dwd", 300), "hazards");
    void clock.sleep(5_000).then(() => gate.pause("opendata.dwd.de", 60_000));
    const later = clock
      .sleep(6_000)
      .then(() => gate.run("api.lhp.example", signal, fetch("lhp", 300), "hazards"));
    await clock.runUntil(START + 120_000);
    await Promise.all([first, waiting, later]);
    expect(order).toEqual(["nina@0", "lhp@10", "dwd@65"]);
  });

  it("serves polled requests ahead of sweep requests, first come first served inside each class", async () => {
    const clock = new VirtualClock(START);
    const gate = new ProviderGate({ clock, limits, inFlight: new Semaphore(3) });
    const signal = new AbortController().signal;
    const order: string[] = [];
    const fetch = (key: string) => async () => {
      order.push(key);
      await clock.sleep(1_000);
    };
    const runs = [
      gate.run("fast.example", signal, fetch("poll 1"), "hazards"),
      gate.run("fast.example", signal, fetch("sweep 1"), "hazards", "sweep"),
      gate.run("fast.example", signal, fetch("sweep 2"), "hazards", "sweep"),
      gate.run("fast.example", signal, fetch("poll 2"), "hazards"),
      gate.run("fast.example", signal, fetch("poll 3"), "hazards"),
    ];
    await clock.runUntil(START + 60_000);
    await Promise.all(runs);
    expect(order).toEqual(["poll 1", "poll 2", "poll 3", "sweep 1", "sweep 2"]);
  });

  it("lets a request that waits for the lane leave when the recorder stops", async () => {
    const clock = new VirtualClock(START);
    const gate = new ProviderGate({ clock, limits, inFlight: new Semaphore(3) });
    const stop = new AbortController();
    const holder = gate.run(
      "api.lhp.example",
      new AbortController().signal,
      () => clock.sleep(10_000),
      "hazards",
    );
    let ran = false;
    const waiter = gate.run(
      "api.lhp.example",
      stop.signal,
      async () => {
        ran = true;
      },
      "hazards",
    );
    void clock.sleep(1_000).then(() => stop.abort());
    await clock.runUntil(START + 30_000);
    expect(await waiter).toEqual({ ran: false });
    await holder;
    expect(ran).toBe(false);
  });
});

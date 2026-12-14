import { describe, expect, it } from "vitest";
import { LineCatalogues } from "../lines/catalogue.ts";
import { readGate } from "../stats/reads.ts";
import { BACKGROUND_WAITING_MAX, backgroundBuilds } from "./background.ts";
import type { DayTrips } from "./day-trips.ts";
import type { TimetableReader } from "./timetable.ts";

const DAY_MS = 86_400_000;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(max = 8) {
  const gate = readGate(max);
  const lines: string[] = [];
  const background = backgroundBuilds(gate, { error: (line) => void lines.push(line) });
  const started: string[] = [];
  const open: (() => void)[] = [];
  const build = (key: string) => () => {
    started.push(key);
    return new Promise<void>((resolve) => open.push(resolve));
  };
  return { gate, background, started, open, build, lines };
}

describe("backgroundBuilds", () => {
  it("runs one build at a time in a place of the gate and drops what does not fit the line", async () => {
    const { gate, background, started, open, build } = setup();
    for (let i = 0; i < 20; i += 1) background.run(`day ${i}`, build(`day ${i}`));
    expect(started).toEqual(["day 0"]);
    expect(gate.inFlight()).toBe(1);
    for (let i = 0; i < 20; i += 1) {
      open.shift()?.();
      await settle();
      expect(gate.inFlight()).toBeLessThanOrEqual(1);
    }
    expect(started).toHaveLength(1 + BACKGROUND_WAITING_MAX);
    expect(gate.inFlight()).toBe(0);
  });

  it("starts nothing while the requests fill the gate, and keeps the line for the next free place", () => {
    const { gate, background, started, build } = setup(1);
    gate.tryEnter();
    expect(background.run("day", build("day"))).toBe(true);
    expect(background.run("night", build("night"))).toBe(true);
    expect(started).toEqual([]);
    gate.leave();
    expect(started).toEqual(["day"]);
    expect(background.run("day", build("day"))).toBe(false);
    expect(started).toEqual(["day"]);
  });

  it("gives its place back and goes on after a build that failed", async () => {
    const { gate, background, started, lines, build } = setup();
    background.run("bad", () => Promise.reject(new Error("no database")));
    background.run("good", build("good"));
    await settle();
    expect(lines).toEqual(["bad failed: no database"]);
    expect(started).toEqual(["good"]);
    expect(gate.inFlight()).toBe(1);
  });
});

describe("LineCatalogues.prepare", () => {
  it("starts one day's build however many days are asked for", async () => {
    const { background, gate } = setup();
    const asked: string[] = [];
    const timetable = {
      version: (date: string) => {
        asked.push(date);
        return new Promise(() => undefined);
      },
    } as unknown as TimetableReader;
    const catalogues = new LineCatalogues(timetable, {} as DayTrips, background);
    for (let day = 0; day < 50; day += 1) catalogues.prepare(Date.UTC(2026, 0, 1) + day * DAY_MS);
    await settle();
    expect(asked).toEqual(["2026-01-01"]);
    expect(gate.inFlight()).toBe(1);
  });
});

import { describe, expect, it } from "vitest";
import { type Picture, readPace } from "../e2e/support/pace.ts";

const START = { lng: 8.552450185459872, lat: 50.04935471250578 };
const METRES_PER_DEGREE = 111_195;

/** Pictures of a train running east at `speed` m/s, one at each time (ms), showing it where `shown(time)` says. */
function run(times: readonly number[], speed: number, shown = (time: number) => time): Picture[] {
  const east = METRES_PER_DEGREE * Math.cos((START.lat * Math.PI) / 180);
  return times.map((time) => ({
    time,
    lng: START.lng + (speed * shown(time)) / 1000 / east,
    lat: START.lat,
    elevation: 0,
    clamped: true,
  }));
}

const every = (ms: number, count: number) => Array.from({ length: count }, (_, i) => 1000 + i * ms);

/** The pictures the CI runner drew of the followed train (2026-12-10): time, longitude, latitude. */
const CI_RUNNER: Picture[] = (
  [
    [19367.726, 8.552450185459872, 50.04935471250578],
    [19684.38, 8.552340095431186, 50.04933156232281],
    [19701.046, 8.552340095431186, 50.04933156232281],
    [20351.02, 8.552226831300898, 50.04930774466428],
    [20667.674, 8.552226831300898, 50.04930774466428],
    [20684.34, 8.551913011198623, 50.0492417531864],
    [21317.648, 8.551907647674916, 50.04924062532066],
    [21634.302, 8.551696737882045, 50.0491959792967],
    [21650.968, 8.55169106594094, 50.049194750483764],
    [22284.308, 8.55158683091375, 50.049172167632044],
    [22300.974, 8.551379775123465, 50.04912730826463],
    [22917.616, 8.55137944710423, 50.04912723720062],
    [23267.602, 8.551366768633295, 50.04912449037429],
    [23284.268, 8.551166001538604, 50.04908099343646],
    [23917.576, 8.551054202137522, 50.04905677166374],
    [24267.562, 8.550850913416996, 50.04901272833978],
    [24584.216, 8.550734495764972, 50.048987505966274],
    [24900.87, 8.550734495764972, 50.048987505966274],
  ] as const
).map(([time, lng, lat]) => ({ time, lng, lat, elevation: 0, clamped: true }));

describe("the pace of a followed train, picture by picture", () => {
  it("passes a train drawn at its place in every picture of a 60 Hz screen", () => {
    const reading = readPace(run(every(1000 / 60, 360), 23));
    expect(reading.judged).toBe(true);
    expect(reading.backwards).toEqual([]);
    expect(reading.speed).toBeCloseTo(23, 3);
    expect(reading.offBeat).toBeLessThan(reading.bound);
  });

  it("passes the headless shell's pictures every 83 ms, each up to one picture late", () => {
    const late = (time: number) => (Math.floor(time / 83) % 3 === 0 ? time - 83 : time);
    const reading = readPace(run(every(83, 72), 23, late));
    expect(reading.judged).toBe(true);
    expect(reading.offBeat).toBeLessThan(reading.bound);
  });

  it("fails a train that stands for four frames and then leaps on a 60 Hz screen", () => {
    const halting = (time: number) => Math.floor(time / (4 * (1000 / 60))) * 4 * (1000 / 60);
    const reading = readPace(run(every(1000 / 60, 360), 23, halting));
    expect(reading.judged).toBe(true);
    expect(reading.offBeat).toBeGreaterThan(reading.bound);
  });

  it("finds a train that stands for two frames once in seven seconds, which nine pictures in ten do not show", () => {
    const step = 1000 / 30;
    const standing = (time: number) =>
      time >= 1000 + 100 * step && time < 1000 + 102 * step ? 1000 + 99 * step : time;
    const reading = readPace(run(every(step, 210), 23, standing));
    expect(reading.offBeat).toBeLessThan(reading.bound);
    expect(reading.worst).toBeGreaterThan(reading.bound);
    expect(readPace(run(every(step, 210), 23)).worst).toBeLessThan(1);
  });

  it("names a picture that shows the train further back", () => {
    const rows = run(every(1000 / 60, 60), 23);
    rows[30] = { ...(rows[30] as Picture), lng: (rows[28] as Picture).lng };
    expect(readPace(rows).backwards.map((back) => back.picture)).toEqual([30]);
  });

  it("does not judge the pace from the CI runner's three pictures a second, and still reads its direction and speed", () => {
    const reading = readPace(CI_RUNNER);
    expect(reading.judged).toBe(false);
    expect(reading.why).toMatch(/every 325 ms, too few to judge the pace/);
    expect(reading.backwards).toEqual([]);
    expect(reading.speed).toBeGreaterThan(20);
    expect(reading.speed).toBeLessThan(26);
  });
});

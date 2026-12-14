// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import type { Journey, TransitLeg } from "@gerlines/schema/journeys";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURES } from "./fixtures.ts";
import { JourneyTimeline } from "./JourneyDetail.tsx";

const MINUTE_MS = 60_000;
const moved = (time: string, minutes: number) =>
  new Date(Date.parse(time) + minutes * MINUTE_MS).toISOString();

function late(leg: TransitLeg, minutes: number): TransitLeg {
  const departure = moved(leg.scheduledDeparture, minutes);
  const arrival = moved(leg.scheduledArrival, minutes);
  return {
    ...leg,
    realtime: true,
    departure,
    arrival,
    from: { ...leg.from, time: departure },
    to: { ...leg.to, time: arrival },
    live: {
      tripInstanceId: "0190f000-0000-7000-8000-000000000001",
      serviceDate: "2026-11-17",
      sourceId: "db-iris",
      knownAt: leg.scheduledDeparture,
      ageSeconds: 60,
      departureDelayS: minutes * 60,
      arrivalDelayS: minutes * 60,
    },
  };
}

const journey = FIXTURES.viaErfurt.journeys.find(
  ({ legs }) => legs.filter(({ kind }) => kind === "transit").length === 2,
) as Journey;

/** The journey with its trains changed one by one, in their order. */
function shown(...changes: ((leg: TransitLeg) => TransitLeg)[]) {
  let train = -1;
  const legs = journey.legs.map((leg) => {
    if (leg.kind !== "transit") return leg;
    train += 1;
    return changes[train]?.(leg) ?? leg;
  });
  render(<JourneyTimeline journey={{ ...journey, legs }} />);
  return document.querySelector("[data-slot=journey-change]") as HTMLElement;
}

beforeEach(() => changeLocale("en", { persist: false }));
afterEach(cleanup);

describe("a journey with realtime", () => {
  it("names realtime older than 30 minutes at the map's instant as older data", () => {
    const aged = (ageSeconds: number) => (leg: TransitLeg) => {
      const moved = late(leg, 5);
      return moved.live ? { ...moved, live: { ...moved.live, ageSeconds } } : moved;
    };
    shown(aged(1_800));
    expect(document.body.textContent).not.toContain("Older realtime data");
    cleanup();
    shown(aged(1_801));
    expect(document.body.textContent).toContain("Older realtime data from");
  });

  it("says the delay of a train and when it was reported", () => {
    shown((leg) => late(leg, 16));
    expect(document.body.textContent).toContain("+16");
    expect(document.body.textContent).toContain("Realtime data from");
  });

  it("says by how many minutes a change is missed", () => {
    const change = shown(
      (leg) => late(leg, 600),
      (leg) => late(leg, 5),
    );
    expect(change.dataset.state).toBe("missed");
    expect(change.textContent).toMatch(/Change missed, the train leaves .* before you arrive/);
  });

  it("names the planned time when only one of the trains reported", () => {
    const change = shown((leg) => late(leg, 600));
    expect(change.textContent).toContain("one of the two times is from the timetable");
  });

  it("calls a change with a cancelled train not possible", () => {
    const change = shown((leg) => ({ ...late(leg, 0), cancelled: true }));
    expect(change.textContent).toContain("Change not possible, a train is cancelled");
  });

  it("leaves a change without realtime as planned", () => {
    expect(shown().dataset.state).toBe("planned");
  });

  it("names a bus in place of a train", () => {
    shown((leg) => ({ ...leg, motisMode: "BUS", replacementBus: true }));
    expect(document.body.textContent).toContain("Rail replacement bus");
  });
});

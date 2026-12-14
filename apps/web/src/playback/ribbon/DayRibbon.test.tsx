// @vitest-environment happy-dom
import type { DayRibbon as Ribbon } from "@gerlines/schema/day-ribbon";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { initialState, useAppStore } from "../../state/store.ts";
import type { RenderedDay } from "../days.ts";
import { DayRibbon } from "./DayRibbon.tsx";

const START = Date.parse("2026-11-12T23:00:00Z") / 1000;
const DAY: RenderedDay = {
  key: "2026-11-13",
  start: START,
  end: START + 86_400,
  hours: [START, START + 3600],
};
const ribbon: Ribbon = {
  date: "2026-11-13",
  at: "2026-11-13T00:40:00.000Z",
  start: "2026-11-12T23:00:00.000Z",
  stepSeconds: 900,
  quarters: [
    { running: 10, measured: 0, late: 0 },
    { running: 2427, measured: 1730, late: 415 },
    ...new Array(94).fill(null),
  ],
  elapsed: 3,
  recorded: 3,
  marks: [],
  warningsRecorded: true,
  warningsCredit: "Quelle: Deutscher Wetterdienst",
};

afterEach(() => {
  cleanup();
  useAppStore.setState(initialState());
});

const figures = () => document.querySelector("[data-slot=ribbon-figures]")?.textContent ?? "";

function show(
  position: number | null,
  answer: Ribbon | null = ribbon,
  phase = "ready",
  hover: number | null = null,
) {
  render(
    <DayRibbon
      day={DAY}
      held={{ phase, answer } as never}
      position={position}
      hover={hover}
      onHover={() => {}}
      onPick={() => {}}
    />,
  );
}

describe("the readout over the bars", () => {
  it("starts the playhead's quarter hour with its time when the head of the dock shows another minute", () => {
    useAppStore.setState({
      status: { ...useAppStore.getState().status, dataTimeMs: (START + 40 * 60) * 1000 },
    });
    show(START + 20 * 60);
    expect(figures()).toContain("00:15");
  });

  it("gives the two numbers of the playhead's quarter hour without a time when the head shows that minute", () => {
    useAppStore.setState({
      status: { ...useAppStore.getState().status, dataTimeMs: (START + 15 * 60) * 1000 },
    });
    show(START + 20 * 60);
    expect(figures()).not.toContain("00:15");
    expect(figures()).toContain("Trains2,427");
    expect(figures()).toContain("Late24%");
    expect(figures()).not.toContain("between their first and last stop");
    expect(figures()).not.toContain("Peaks");
  });

  it("names the quarter hour under the pointer, which the thumb does not show", () => {
    show(null, ribbon, "ready", START + 20 * 60);
    expect(figures()).toContain("00:15");
    expect(figures()).toContain("Trains2,427");
  });

  it("says timetable only when no time of the quarter hour was recorded", () => {
    show(START + 60);
    expect(figures()).toContain("Timetable only");
  });
});

describe("the ribbon while it loads", () => {
  it("holds the shape of the bars and says it is loading", () => {
    show(null, null, "loading");
    expect(document.querySelector("[data-slot=ribbon-skeleton]")).not.toBeNull();
    expect(document.querySelectorAll("[data-slot=ribbon-skeleton] span")).toHaveLength(192);
    expect(document.querySelector("[role=status]")?.textContent).toBe(
      "Loading the figures of the day",
    );
  });
});

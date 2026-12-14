// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DayRuler } from "./DayRuler.tsx";
import type { RenderedDay } from "./days.ts";

const HOUR = 3600;
const START = Date.parse("2026-11-12T23:00:00Z") / 1000;
const DAY: RenderedDay = {
  key: "2026-11-13",
  start: START,
  end: START + 24 * HOUR,
  hours: Array.from({ length: 17 }, (_, hour) => START + hour * HOUR),
};
const clock = (seconds: number) => {
  const minutes = Math.floor((seconds - START) / 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
};

afterEach(cleanup);

function ruler(idle?: number, onPick: (instant: number) => void = () => {}) {
  render(
    <DayRuler
      day={DAY}
      position={null}
      label="Time of the day"
      clock={clock}
      gapLabel="Not ready"
      {...(idle === undefined ? {} : { idle })}
      onPick={onPick}
    />,
  );
  return screen.getByRole("slider", { name: "Time of the day" });
}

describe("DayRuler before a time is picked", () => {
  it("stands on the instant the map shows, not on the start of the day", () => {
    const slider = ruler(START + 16 * HOUR + 5 * 60);
    expect(slider.getAttribute("aria-valuetext")).toBe("16:05");
    expect((slider as HTMLInputElement).value).toBe(String(START + 16 * HOUR + 5 * 60));
  });

  it("stands on the live time in the hours not ready yet, with the fill ending at the last ready second", () => {
    const slider = ruler(START + 18 * HOUR + 6 * 60 + 30);
    expect(slider.getAttribute("aria-valuetext")).toBe("18:06");
    const thumb = document.querySelector<HTMLElement>("[data-slot=day-ruler-playhead]");
    expect(thumb?.style.left).toBe(`${(((18 + 6 / 60) / 24) * 100).toFixed(3)}%`);
    const fill = document.querySelector<HTMLElement>("[data-slot=day-ruler-fill]");
    expect(fill?.style.width).toBe("100.000%");
  });

  it("steps back into the ready hours from the live time", () => {
    const onPick = vi.fn();
    const slider = ruler(START + 18 * HOUR + 6 * 60, onPick);
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    fireEvent.keyUp(slider, { key: "ArrowLeft" });
    expect(onPick).toHaveBeenCalledOnce();
    const picked = onPick.mock.calls[0]?.[0] as number;
    expect(picked).toBeLessThan(START + 17 * HOUR);
    expect(picked).toBeGreaterThanOrEqual(START + 16 * HOUR);
  });

  it("does nothing on a forward key from the live time past the ready hours", () => {
    const onPick = vi.fn();
    const slider = ruler(START + 18 * HOUR + 6 * 60, onPick);
    for (const key of ["ArrowRight", "ArrowUp", "PageUp"]) {
      fireEvent.keyDown(slider, { key });
      fireEvent.keyUp(slider, { key });
    }
    expect(onPick).not.toHaveBeenCalled();
    expect(slider.getAttribute("aria-valuetext")).toBe("18:06");
  });

  it("stands on the live time inside the day but snaps an instant outside it onto the nearest playable second", () => {
    expect(ruler(START + 17 * HOUR + 30 * 60).getAttribute("aria-valuetext")).toBe("17:30");
    cleanup();
    expect(ruler(START + 25 * HOUR).getAttribute("aria-valuetext")).toBe("16:59");
  });

  it("stands on the last rendered second when the shown instant is not known", () => {
    expect(ruler().getAttribute("aria-valuetext")).toBe("16:59");
  });
});

describe("DayRuler thumb and keys", () => {
  it("shows the thumb before a pick, with the fill ending at it", () => {
    ruler(START + 8 * HOUR + 30 * 60);
    const thumb = document.querySelector<HTMLElement>("[data-slot=day-ruler-playhead]");
    expect(thumb?.style.left).toBe(`${((8.5 / 24) * 100).toFixed(3)}%`);
    const fill = document.querySelector<HTMLElement>("[data-slot=day-ruler-fill]");
    expect(fill?.style.width).toBe(`${((8.5 / 17) * 100).toFixed(3)}%`);
  });

  it("spans the whole track with the slider", () => {
    const slider = ruler(START + 8 * HOUR);
    expect(slider.className).toContain("inset-0");
    expect(slider.className).not.toContain("sr-only");
  });

  it("moves five minutes with Shift and an arrow and picks the time when the key is let go", () => {
    const onPick = vi.fn();
    const slider = ruler(START + 8 * HOUR, onPick);
    fireEvent.keyDown(slider, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(slider, { key: "ArrowRight", shiftKey: true, repeat: true });
    expect(slider.getAttribute("aria-valuetext")).toBe("08:10");
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    expect(onPick).toHaveBeenCalledExactlyOnceWith(START + 8 * HOUR + 600, false);
  });

  it("goes to the first and the last playable second with Home and End", () => {
    const onPick = vi.fn();
    const slider = ruler(START + 8 * HOUR, onPick);
    fireEvent.keyDown(slider, { key: "End" });
    fireEvent.keyUp(slider, { key: "End" });
    expect(onPick).toHaveBeenLastCalledWith(START + 17 * HOUR - 1, false);
    fireEvent.keyDown(slider, { key: "Home" });
    fireEvent.keyUp(slider, { key: "Home" });
    expect(onPick).toHaveBeenLastCalledWith(START, false);
  });
});
